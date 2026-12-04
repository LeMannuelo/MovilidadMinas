// Prueba de extremo a extremo: levanta el servidor real y conecta conductor, estudiante y tablero
// como lo harían las vistas. Usa DETENIDO_S = 3 para no esperar 20 s.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { leerCsv, numero } from '../scripts/leer-csv.js';

const raiz = path.resolve(import.meta.dirname, '..');
const DETENIDO_S = 3;
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

// Puntos de la ruta demo-robledo (data/rutas.json).
const PORTERIA = { lat: 6.2740646, lng: -75.5925541 };
const ENTRE_M8_Y_M5 = { lat: 6.2753632, lng: -75.5919533 }; // a ~90 m de ambos: fuera de las geocercas
const BIBLIOTECA = { lat: 6.2753006, lng: -75.5911345 };
const VOLADOR = { lat: 6.260651, lng: -75.579627 };

let servidor;
let base;
let dirLogs;
const sockets = [];

before(async () => {
  dirLogs = fs.mkdtempSync(path.join(os.tmpdir(), 'intercampus-prueba-'));
  servidor = spawn(process.execPath, ['server/index.js'], {
    cwd: raiz,
    env: { ...process.env, PORT: '0', LOG_DIR: dirLogs, DETENIDO_S: String(DETENIDO_S), INTERVALO_POSICION_S: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise((resolver, rechazar) => {
    let salida = '';
    const limite = setTimeout(() => rechazar(new Error(`El servidor no arrancó:\n${salida}`)), 15000);
    servidor.stdout.on('data', (trozo) => {
      salida += trozo;
      const m = salida.match(/escuchando en el puerto (\d+)/);
      if (m) {
        clearTimeout(limite);
        resolver(`http://localhost:${m[1]}`);
      }
    });
    servidor.stderr.on('data', (trozo) => { salida += trozo; });
    servidor.on('exit', (codigo) => rechazar(new Error(`El servidor terminó con código ${codigo}:\n${salida}`)));
  });
});

after(async () => {
  for (const s of sockets) s.close();
  if (servidor && servidor.exitCode === null) {
    const termino = new Promise((r) => servidor.once('exit', r));
    servidor.kill();
    await termino;
  }
  fs.rmSync(dirLogs, { recursive: true, force: true });
});

async function conectar({ relojAtrasadoMs = 0 } = {}) {
  const socket = io(base, { transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  socket.on('reloj', (_t0, responder) => responder(Date.now() - relojAtrasadoMs));
  // El servidor envía las novedades del día apenas se conecta: se escucha antes de conectar.
  socket.novedadesIniciales = new Promise((resolver) => socket.once('novedades', resolver));
  await new Promise((resolver, rechazar) => {
    socket.once('connect', resolver);
    socket.once('connect_error', rechazar);
  });
  return socket;
}

/** Espera el primer evento que cumpla la condición. */
function esperarEvento(socket, evento, condicion = () => true, ms = 6000) {
  return new Promise((resolver, rechazar) => {
    const limite = setTimeout(() => {
      socket.off(evento, manejador);
      rechazar(new Error(`No llegó "${evento}" esperado en ${ms} ms`));
    }, ms);
    function manejador(dato) {
      if (!condicion(dato)) return;
      clearTimeout(limite);
      socket.off(evento, manejador);
      resolver(dato);
    }
    socket.on(evento, manejador);
  });
}

const enviarPosicion = (socket, busId, rutaId, punto, relojAtrasadoMs = 0) => socket.emitWithAck('posicion', {
  busId, rutaId, ...punto, velocidad: null, precision: 5, tFix: Date.now() - relojAtrasadoMs, tEnvio: Date.now() - relojAtrasadoMs,
});
const busDe = (mensaje, busId) => mensaje.buses.find((b) => b.busId === busId);


test('flujo completo: posición, ocupación, detenido, novedad, salas por ruta y CSV', { timeout: 90000 }, async (t) => {
  let conductor;
  let estudiante;
  let tablero;

  await t.test('sirve las vistas, la API, las librerías y el QR', async () => {
    for (const ruta of ['/', '/conductor/', '/estudiante/', '/tablero/', '/comun/util.js', '/vendor/maplibre/maplibre-gl.mjs',
      '/vendor/maplibre/maplibre-gl-worker.mjs', '/vendor/poppins/poppins-latin-600-normal.woff2', '/vendor/iconos/bus-front.svg']) {
      const r = await fetch(base + ruta);
      assert.equal(r.status, 200, ruta);
    }
    const config = await (await fetch(`${base}/api/config`)).json();
    assert.equal(config.detenidoS, DETENIDO_S);
    const datos = await (await fetch(`${base}/api/datos`)).json();
    assert.deepEqual(datos.rutas.map((r) => r.numero), ['1', '2', '3', '4', '5', '6', 'D']);
    assert.ok(datos.horarios.rutas['volador-robledo'].length > 0);
    assert.ok('cierre-vial' in datos.tiposNovedad);
    const qr = await fetch(`${base}/api/qr.svg?texto=${encodeURIComponent('https://ejemplo.trycloudflare.com/estudiante/')}`);
    assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await qr.text(), /<svg/);
  });

  await t.test('el conductor inicia el recorrido y se estima el desfase de reloj', async () => {
    estudiante = await conectar();
    tablero = await conectar();
    assert.deepEqual(await estudiante.novedadesIniciales, []);
    assert.equal((await estudiante.emitWithAck('suscribir-ruta', { rutaId: 'demo-robledo' })).ok, true);
    assert.equal((await tablero.emitWithAck('suscribir-tablero', {})).ok, true);

    conductor = await conectar();
    const r = await conductor.emitWithAck('iniciar-recorrido', { busId: 'bus-01', rutaId: 'demo-robledo' });
    assert.equal(r.ok, true);
    assert.ok(Math.abs(r.reloj.desfase) < 100, `desfase local = ${r.reloj.desfase} ms`);
  });

  await t.test('la posición llega al estudiante y al tablero', async () => {
    const alEstudiante = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01')?.actual === 'minas-porteria-80');
    const alTablero = esperarEvento(tablero, 'flota', (m) => busDe(m, 'bus-01')?.lat === PORTERIA.lat);
    const respuesta = await enviarPosicion(conductor, 'bus-01', 'demo-robledo', PORTERIA);
    assert.equal(respuesta.ok, true);
    assert.equal(busDe(await alEstudiante, 'bus-01').estado, 'en-ruta');
    await alTablero;
  });

  await t.test('la ocupación se actualiza en el estudiante en menos de 2 s', async () => {
    let esperada = 0;
    for (const tipo of ['sube', 'sube', 'sube', 'baja']) {
      esperada += tipo === 'sube' ? 1 : -1;
      const inicio = Date.now();
      const actualizado = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01')?.ocupacion === esperada);
      const r = await conductor.emitWithAck('conteo', { busId: 'bus-01', rutaId: 'demo-robledo', tipo, tEnvio: Date.now() });
      assert.equal(r.ocupacion, esperada);
      await actualizado;
      assert.ok(Date.now() - inicio < 2000);
    }
  });

  await t.test('varios conductores a la vez, cada uno con su bus; un bus en uso no se puede tomar', async () => {
    const intruso = await conectar();
    const rechazo = await intruso.emitWithAck('iniciar-recorrido', { busId: 'bus-01', rutaId: 'demo-robledo' });
    assert.equal(rechazo.ok, false);
    assert.match(rechazo.error, /ya está en recorrido/);
    const enServicio = await (await fetch(`${base}/api/en-servicio`)).json();
    assert.ok(enServicio.some((b) => b.busId === 'bus-01' && b.conectado));

    const segundo = await conectar();
    assert.equal((await segundo.emitWithAck('iniciar-recorrido', { busId: 'bus-04', rutaId: 'demo-robledo' })).ok, true);
    const ambos = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01') && busDe(m, 'bus-04')?.lat === BIBLIOTECA.lat);
    await enviarPosicion(segundo, 'bus-04', 'demo-robledo', BIBLIOTECA);
    await ambos;
    await segundo.emitWithAck('finalizar-recorrido', { busId: 'bus-04' });
  });

  await t.test('cada estudiante recibe solo los buses de su ruta', async () => {
    const otro = await conectar();
    await otro.emitWithAck('iniciar-recorrido', { busId: 'bus-03', rutaId: 'volador-robledo' });
    const enTablero = esperarEvento(tablero, 'flota', (m) => busDe(m, 'bus-03')?.lat === VOLADOR.lat);
    let filtrado = true;
    const vigilar = (m) => { if (busDe(m, 'bus-03')) filtrado = false; };
    estudiante.on('flota', vigilar);
    await enviarPosicion(otro, 'bus-03', 'volador-robledo', VOLADOR);
    await enTablero;
    await pausa(300);
    estudiante.off('flota', vigilar);
    assert.equal(filtrado, true, 'el estudiante de demo-robledo recibió un bus de otra ruta');
  });

  await t.test(`quieto fuera de paradero más de ${DETENIDO_S} s aparece "detenido", sin alertas`, async () => {
    let alertas = 0;
    estudiante.on('alerta', () => alertas++);
    const detenido = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01')?.estado === 'detenido', 15000);
    let visto = false;
    detenido.then(() => { visto = true; });
    for (let i = 0; i < 10 && !visto; i++) {
      await enviarPosicion(conductor, 'bus-01', 'demo-robledo', ENTRE_M8_Y_M5);
      await pausa(1000);
    }
    await detenido;
    const enRuta = esperarEvento(tablero, 'flota', (m) => busDe(m, 'bus-01')?.estado === 'en-ruta');
    await enviarPosicion(conductor, 'bus-01', 'demo-robledo', BIBLIOTECA);
    await enRuta;
    assert.equal(alertas, 0);
  });

  await t.test('la novedad del conductor llega al estudiante y al tablero en menos de 2 s', async () => {
    const inicio = Date.now();
    const aEstudiante = esperarEvento(estudiante, 'novedad', (n) => n.busId === 'bus-01');
    const aTablero = esperarEvento(tablero, 'novedad', (n) => n.busId === 'bus-01');
    const enFlota = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01')?.novedad?.tipo === 'cierre-vial');
    const r = await conductor.emitWithAck('novedad', { busId: 'bus-01', rutaId: 'demo-robledo', tipo: 'cierre-vial', retraso: '5-15', tEnvio: Date.now() });
    assert.equal(r.ok, true);
    const [novedad] = await Promise.all([aEstudiante, aTablero, enFlota]);
    assert.ok(Date.now() - inicio < 2000);
    assert.equal(novedad.retraso, '5-15');
    assert.ok(Math.abs(novedad.lat - BIBLIOTECA.lat) < 1e-9, 'se adjunta la última posición del bus');
    const invalida = await conductor.emitWithAck('novedad', { busId: 'bus-01', tipo: 'inventada' });
    assert.equal(invalida.ok, false);
    // Quien se conecta después recibe las novedades del día.
    const tarde = await conectar();
    assert.equal((await tarde.novedadesIniciales)[0].id, novedad.id);
  });

  await t.test('"inconveniente superado" llega al estudiante y al tablero, y la novedad sale del bus', async () => {
    const inicio = Date.now();
    const aEstudiante = esperarEvento(estudiante, 'novedad-superada', (n) => n.busId === 'bus-01');
    const aTablero = esperarEvento(tablero, 'novedad-superada', (n) => n.busId === 'bus-01');
    const enFlota = esperarEvento(estudiante, 'flota', (m) => busDe(m, 'bus-01') && busDe(m, 'bus-01').novedad === null);
    const r = await conductor.emitWithAck('superar-novedad', { busId: 'bus-01', rutaId: 'demo-robledo', tEnvio: Date.now() });
    assert.deepEqual(r, { ok: true, superadas: 1 });
    const [superada] = await Promise.all([aEstudiante, aTablero, enFlota]);
    assert.ok(Date.now() - inicio < 2000);
    assert.equal(superada.tipo, 'cierre-vial');
    assert.ok(superada.superada >= superada.t);
    // Ya no queda nada por superar; quien se conecta después la recibe marcada.
    assert.equal((await conductor.emitWithAck('superar-novedad', { busId: 'bus-01', tEnvio: Date.now() })).ok, false);
    const tarde = await conectar();
    assert.equal((await tarde.novedadesIniciales)[0].superada, superada.superada);
  });

  await t.test('la latencia se corrige aunque el reloj del celular esté atrasado 5 s', async () => {
    const atrasado = await conectar({ relojAtrasadoMs: 5000 });
    const r = await atrasado.emitWithAck('iniciar-recorrido', { busId: 'bus-02', rutaId: 'demo-robledo' });
    assert.ok(Math.abs(r.reloj.desfase - 5000) < 200, `desfase estimado = ${r.reloj.desfase} ms`);
    for (let i = 0; i < 3; i++) await enviarPosicion(atrasado, 'bus-02', 'demo-robledo', PORTERIA, 5000);
  });

  await t.test('al finalizar, el conductor recibe el resumen y el bus sale de la flota', async () => {
    const sinBus = esperarEvento(estudiante, 'flota', (m) => !busDe(m, 'bus-01'));
    const r = await conductor.emitWithAck('finalizar-recorrido', { busId: 'bus-01' });
    assert.equal(r.ok, true);
    assert.equal(r.resumen.subieron, 3);
    assert.equal(r.resumen.bajaron, 1);
    assert.equal(r.resumen.ocupacionMaxima, 3);
    assert.deepEqual(r.resumen.novedades.map((n) => n.tipo), ['cierre-vial']);
    await sinBus;
  });

  await t.test('el CSV tiene los datos para medir los criterios de éxito', async () => {
    const archivos = fs.readdirSync(dirLogs).filter((a) => a.endsWith('.csv'));
    assert.equal(archivos.length, 1);
    const filas = leerCsv(path.join(dirLogs, archivos[0]));
    const de = (tipo, bus) => filas.filter((f) => f.tipo === tipo && (!bus || f.bus_id === bus));

    const posiciones = de('posicion', 'bus-01');
    assert.ok(posiciones.length >= 4);
    for (const f of posiciones) assert.ok(numero(f.latencia_ms) < 1000, `latencia ${f.latencia_ms}`);

    assert.equal(de('conteo', 'bus-01').length, 4);
    const [novedad] = de('novedad', 'bus-01');
    assert.equal(novedad.detalle, 'cierre-vial');
    assert.equal(novedad.retraso_estimado, '5-15');
    assert.ok(numero(novedad.latencia_ms) < 1000);
    const [superada] = de('novedad-superada', 'bus-01');
    assert.equal(superada.detalle, 'cierre-vial');
    assert.ok(numero(superada.latencia_ms) < 1000);
    assert.equal(filas.filter((f) => f.tipo === 'alerta').length, 0);
    assert.ok(de('paradero', 'bus-01').some((f) => f.detalle === 'entrada' && f.paradero_id === 'minas-porteria-80'));

    // bus-02: reloj 5 s atrasado. Sin corregir, la latencia parecería de unos 5 s.
    const sincronizacion = de('reloj', 'bus-02')[0];
    assert.ok(Math.abs(numero(sincronizacion.desfase_ms) - 5000) < 200);
    for (const f of de('posicion', 'bus-02')) assert.ok(Math.abs(numero(f.latencia_ms)) < 1000, `latencia corregida ${f.latencia_ms}`);
  });
});
