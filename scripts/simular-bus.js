// Simulador de buses: recorre una ruta a velocidad de bus y se conecta al servidor igual que la vista
// del conductor (mismos eventos de Socket.IO). Sirve de respaldo si el GPS falla en la demo y para
// mostrar un ETA realista, porque caminando la velocidad no es la de un bus.
//
// Ejemplos (el servidor debe estar corriendo):
//   npm run simular -- --ruta demo-robledo
//   npm run simular -- --todas --vueltas 0
//   npm run simular -- --ruta demo-robledo --detencion 45 --novedad cierre-vial --superar 30
//   npm run simular -- --ruta demo-robledo --recorrido logs/registro-2026-11-25.csv
// Los "--" después de "npm run simular" le indican a npm que lo que sigue es para el script.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { io } from 'socket.io-client';
import { acumuladas, distanciaM, proyeccionEnSegmento, puntoA } from '../server/geo.js';
import { cargarDatos } from '../server/datos.js';
import { leerCsv, numero } from './leer-csv.js';

const AYUDA = `
Simulador de buses del prototipo intercampus

  npm run simular -- [opciones]

Qué simular
  --ruta <id>            Ruta a recorrer (se puede repetir). Por defecto, la primera de data/rutas.json.
  --todas                Un bus por cada ruta.
  --bus <id>             Bus a usar (solo con una ruta). Por defecto, los últimos de data/buses.json.
  --recorrido <archivo>  Recorrido grabado: un CSV de logs/ (toma la última vuelta de esa ruta)
                         o un JSON con una lista de [lat, lng]. Sin esto se usa el trazado de la ruta.
  --bus-grabado <id>     Con un CSV: bus cuyas posiciones se toman (si hay varios).
  --guardar-trazado      Con --recorrido: guarda el recorrido en data/trazados/<ruta>.json y termina.

Cómo simular
  --velocidad <km/h>     Velocidad en movimiento (25).
  --intervalo <s>        Segundos entre posiciones (el del servidor, normalmente 10).
  --parada <s>           Segundos detenido en cada paradero (20).
  --detencion <s>        Detención no programada fuera de paradero, en segundos (0 = ninguna).
                         El bus aparece "detenido" cuando supera DETENIDO_S del servidor.
  --detencion-en <0-1>   En qué fracción del recorrido ocurre la detención (0.5).
  --novedad <tipo>       Reporta una novedad al detenerse (o al llegar al segundo paradero si no
                         hay detención): cierre-vial, accidente, bus-varado u otra.
  --retraso <valor>      Retraso estimado de la novedad: menos-5, 5-15 o mas-15.
  --superar <s>          Avisa "Inconveniente superado" tantos segundos después de la novedad.
  --vueltas <n>          Número de vueltas (1); 0 = sin fin, hasta Ctrl+C.
  --sin-conteos          No simular subidas ni bajadas: se une al recorrido que el celular ya
                         inició con el mismo --bus (GPS de respaldo, conteos desde el celular).
  --servidor <url>       Servidor (http://localhost:3000).
  -h, --ayuda            Esta ayuda.
`;

const raiz = path.resolve(import.meta.dirname, '..');
const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));
const aleatorio = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const hora = () => new Date().toLocaleTimeString('es-CO', { hour12: false });

/** Error de uso: se muestra solo el mensaje, sin la traza. */
class ErrorDeUso extends Error {}
function salir(mensaje) {
  throw new ErrorDeUso(mensaje);
}

let op;
try {
  ({ values: op } = parseArgs({
    options: {
      ruta: { type: 'string', multiple: true },
      todas: { type: 'boolean', default: false },
      bus: { type: 'string' },
      recorrido: { type: 'string' },
      'bus-grabado': { type: 'string' },
      'guardar-trazado': { type: 'boolean', default: false },
      velocidad: { type: 'string', default: '25' },
      intervalo: { type: 'string' },
      parada: { type: 'string', default: '20' },
      detencion: { type: 'string', default: '0' },
      'detencion-en': { type: 'string', default: '0.5' },
      novedad: { type: 'string' },
      retraso: { type: 'string' },
      superar: { type: 'string' },
      vueltas: { type: 'string', default: '1' },
      'sin-conteos': { type: 'boolean', default: false },
      servidor: { type: 'string', default: `http://localhost:${process.env.PORT || 3000}` },
      ayuda: { type: 'boolean', short: 'h', default: false },
    },
  }));
} catch (error) {
  console.error(`${error.message}\n${AYUDA}`);
  process.exit(1); // aquí todavía no hay conexiones abiertas
}

function opcionNumerica(nombre, minimo, maximo = Infinity) {
  const valor = Number(op[nombre]);
  if (!Number.isFinite(valor) || valor < minimo || valor > maximo) salir(`--${nombre} debe ser un número entre ${minimo} y ${maximo}`);
  return valor;
}

// ---------------------------------------------------------------- Recorridos

/** Puntos { lat, lng } de un recorrido grabado: JSON [[lat, lng], ...] o CSV del registro. */
function cargarRecorrido(archivo, rutaId, busGrabado) {
  if (!fs.existsSync(archivo)) salir(`No existe el archivo ${archivo}`);
  let puntos;
  if (archivo.toLowerCase().endsWith('.json')) {
    puntos = JSON.parse(fs.readFileSync(archivo, 'utf8')).map(([lat, lng]) => ({ lat, lng }));
  } else {
    const filas = leerCsv(archivo);
    const esDeLaRuta = (f) => f.ruta_id === rutaId && (!busGrabado || f.bus_id === busGrabado);
    // Se toma la última vuelta: desde la última fila "recorrido, inicio" de esa ruta.
    let inicio = -1;
    filas.forEach((f, i) => { if (f.tipo === 'recorrido' && f.detalle === 'inicio' && esDeLaRuta(f)) inicio = i; });
    const bus = busGrabado ?? (inicio >= 0 ? filas[inicio].bus_id : null);
    puntos = [];
    for (const f of filas.slice(Math.max(0, inicio))) {
      if (f.tipo === 'recorrido' && f.detalle === 'fin' && f.bus_id === bus && puntos.length > 0) break;
      if (f.tipo !== 'posicion' || !esDeLaRuta(f) || (bus && f.bus_id !== bus) || f.detalle === 'imprecisa') continue;
      const precision = numero(f.precision_m);
      if (precision !== null && precision > 30) continue; // posiciones dudosas
      const punto = { lat: numero(f.lat), lng: numero(f.lng) };
      if (punto.lat === null || punto.lng === null) continue;
      if (puntos.length > 0 && distanciaM(puntos[puntos.length - 1], punto) < 3) continue; // quieto
      puntos.push(punto);
    }
  }
  const validos = puntos.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (validos.length < 2) salir(`${archivo} no tiene al menos dos posiciones de la ruta ${rutaId}`);
  return validos;
}

/**
 * Ubica cada paradero sobre el recorrido (metros desde el inicio). Busca el primer paso por la
 * geocerca después del paradero anterior, para no confundir el orden si el recorrido pasa dos veces
 * cerca del mismo punto.
 */
function ubicarParadas(puntos, acum, paraderos, radio) {
  const paradas = [];
  let desde = 1;
  for (const p of paraderos) {
    let elegido = null;
    for (let i = desde; i < puntos.length; i++) {
      const pr = proyeccionEnSegmento(p, puntos[i - 1], puntos[i]);
      if (pr.distancia <= radio && (!elegido || pr.distancia <= elegido.distancia)) elegido = { ...pr, i };
      else if (elegido) break; // ya pasó el punto más cercano de ese primer paso
    }
    if (!elegido) {
      for (let i = desde; i < puntos.length; i++) {
        const pr = proyeccionEnSegmento(p, puntos[i - 1], puntos[i]);
        if (!elegido || pr.distancia < elegido.distancia) elegido = { ...pr, i };
      }
      console.warn(`⚠ El recorrido pasa a ${Math.round(elegido.distancia)} m de "${p.nombre}": el bus no entrará a su geocerca.`);
    }
    const s = acum[elegido.i - 1] + elegido.fraccion * (acum[elegido.i] - acum[elegido.i - 1]);
    paradas.push({ ...p, s });
    desde = elegido.i;
  }
  return paradas;
}

/** Punto para la detención no programada: lejos de todas las geocercas y entre el primer y el último paradero. */
function ubicarDetencion(puntos, acum, paradas, fraccion, radio) {
  const inicio = paradas[0].s;
  const fin = paradas[paradas.length - 1].s;
  const lejos = (s) => paradas.every((p) => distanciaM(puntoA(puntos, acum, s), p) > radio + 15);
  const base = inicio + fraccion * (fin - inicio);
  for (let d = 0; d <= fin - inicio; d += 5) {
    if (base + d < fin && lejos(base + d)) return base + d;
    if (base - d > inicio && lejos(base - d)) return base - d;
  }
  return null;
}

function prepararRecorrido(ruta, catalogo, puntosGrabados, opciones) {
  const puntos = puntosGrabados ?? ruta.paraderos.map((p) => ({ lat: p.lat, lng: p.lng }));
  const acum = acumuladas(puntos);
  const paradas = ubicarParadas(puntos, acum, ruta.paraderos, opciones.geocercaM);
  const sDetencion = opciones.detencionS > 0
    ? ubicarDetencion(puntos, acum, paradas, opciones.detencionEn, opciones.geocercaM)
    : null;
  if (opciones.detencionS > 0 && sDetencion === null) console.warn(`⚠ ${ruta.id}: no hay un punto fuera de las geocercas para la detención.`);
  return { puntos, acum, paradas, sDetencion, largo: paradas[paradas.length - 1].s - paradas[0].s };
}

// ---------------------------------------------------------------- Un bus simulado

let deteniendo = false;
let simulados = [];

function log(sim, mensaje) {
  console.log(`[${hora()}] ${sim.nombre} · ${sim.ruta.id} · ${mensaje}`);
}

async function pedir(sim, evento, mensaje) {
  try {
    return await sim.socket.timeout(15000).emitWithAck(evento, mensaje);
  } catch {
    return null;
  }
}

function enviarPosicion(sim, punto, velocidad) {
  if (!sim.socket.connected) return;
  const t = Date.now();
  sim.socket.emit('posicion', {
    busId: sim.busId, rutaId: sim.ruta.id, lat: +punto.lat.toFixed(7), lng: +punto.lng.toFixed(7),
    velocidad, precision: 5, tFix: t, tEnvio: t,
  }, (r) => {
    if (!r?.ok) return log(sim, `posición rechazada: ${r?.error ?? 'sin respuesta'}`);
    sim.ocupacion = r.bus.ocupacion;
    const eta = r.bus.siguiente ? r.bus.etas[r.bus.siguiente]?.etaS : null;
    const destino = r.bus.actual ? `en ${sim.nombres[r.bus.actual]}` : r.bus.siguiente ? `→ ${sim.nombres[r.bus.siguiente]}${eta != null ? ` (ETA ${Math.round(eta)} s)` : ''}` : 'fin';
    log(sim, `${r.bus.estado.padEnd(11)} ${destino} · ocupación ${r.bus.ocupacion}/${r.bus.sillas}`);
  });
}

function simularConteos(sim, indice, total) {
  const esOrigen = indice === 0;
  if (indice === total - 1) return; // en el terminal de llegada el servidor reinicia la ocupación
  const bajan = esOrigen ? 0 : aleatorio(0, Math.ceil(sim.ocupacion * 0.5));
  const cupo = Math.max(0, sim.sillas - (sim.ocupacion - bajan));
  const suben = esOrigen ? aleatorio(Math.min(6, cupo), Math.min(14, cupo)) : aleatorio(0, Math.min(8, cupo));
  const tipos = [...Array(bajan).fill('baja'), ...Array(suben).fill('sube')];
  (async () => {
    for (const tipo of tipos) {
      await esperar(400);
      if (deteniendo || !sim.enCurso) return; // un conteo tras el cierre recrearía el bus en el servidor
      const r = await pedir(sim, 'conteo', { busId: sim.busId, rutaId: sim.ruta.id, tipo, tEnvio: Date.now() });
      if (r?.ok) sim.ocupacion = r.ocupacion;
    }
    if (tipos.length) log(sim, `bajan ${bajan}, suben ${suben} → ocupación ${sim.ocupacion}`);
  })();
}

async function vuelta(sim, opciones, numeroVuelta) {
  // Con --sin-conteos se une al recorrido que ya abrió el celular con ese bus (GPS de respaldo) en vez de
  // reemplazarlo; el servidor rechaza tomar un bus que está en recorrido desde otro dispositivo.
  const r = await pedir(sim, 'iniciar-recorrido', { busId: sim.busId, rutaId: sim.ruta.id, reanudar: !opciones.conteos });
  if (!r?.ok) throw new Error(`No se pudo iniciar el recorrido: ${r?.error ?? 'sin respuesta del servidor'}`);
  sim.enCurso = true;
  sim.ocupacion = 0;
  const { puntos, acum, paradas } = sim.recorrido;
  log(sim, `vuelta ${numeroVuelta}: ${paradas.length} paraderos, ${Math.round(sim.recorrido.largo)} m a ${Math.round(opciones.velocidadMs * 3.6)} km/h`);

  const paso = 0.25; // segundos por iteración
  let s = 0;
  let espera = 0;
  let siguiente = 0;
  let detencion = sim.recorrido.sDetencion;
  let ultimoEnvio = 0;
  while (!deteniendo) {
    let velocidad = opciones.velocidadMs;
    if (espera > 0) {
      espera -= paso;
      velocidad = 0;
    } else if (siguiente >= paradas.length) {
      break; // terminó la espera en el terminal de llegada
    } else {
      let destino = s + opciones.velocidadMs * paso;
      if (detencion !== null && detencion <= paradas[siguiente].s && destino >= detencion) {
        destino = detencion;
        espera = opciones.detencionS;
        detencion = null;
        log(sim, `⏸ detención no programada de ${opciones.detencionS} s`);
        if (opciones.novedad) reportarNovedad(sim, opciones);
      } else if (destino >= paradas[siguiente].s) {
        destino = paradas[siguiente].s;
        espera = opciones.paradaS;
        if (opciones.conteos) simularConteos(sim, siguiente, paradas.length);
        // Sin detención, la novedad se reporta al llegar al segundo paradero.
        if (opciones.novedad && sim.recorrido.sDetencion === null && siguiente === 1) reportarNovedad(sim, opciones);
        siguiente++;
      }
      s = destino;
      if (espera > 0) velocidad = 0;
    }
    if (Date.now() - ultimoEnvio >= opciones.intervaloS * 1000) {
      ultimoEnvio = Date.now();
      enviarPosicion(sim, puntoA(puntos, acum, s), velocidad);
    }
    await esperar(paso * 1000);
  }
  if (deteniendo) return; // Ctrl+C: el manejador de SIGINT ya cerró el recorrido
  // Última posición en el terminal, para que el servidor registre la llegada antes del cierre.
  enviarPosicion(sim, puntoA(puntos, acum, s), 0);
  await esperar(500);
  await finalizar(sim);
}

async function reportarNovedad(sim, opciones) {
  const r = await pedir(sim, 'novedad', {
    busId: sim.busId, rutaId: sim.ruta.id, tipo: opciones.novedad, retraso: opciones.retraso ?? null, tEnvio: Date.now(),
  });
  log(sim, r?.ok ? `⚑ novedad reportada: ${opciones.novedad}` : `novedad rechazada: ${r?.error ?? 'sin respuesta'}`);
  if (!r?.ok || opciones.superarS === null) return;
  await esperar(opciones.superarS * 1000);
  if (!sim.enCurso) return;
  const s = await pedir(sim, 'superar-novedad', { busId: sim.busId, rutaId: sim.ruta.id, tEnvio: Date.now() });
  log(sim, s?.ok ? '✔ inconveniente superado' : `aviso de superado rechazado: ${s?.error ?? 'sin respuesta'}`);
}

async function finalizar(sim) {
  if (!sim.enCurso) return;
  await pedir(sim, 'finalizar-recorrido', { busId: sim.busId });
  sim.enCurso = false;
  log(sim, 'recorrido finalizado');
}

async function correr(sim, servidor, opciones) {
  sim.socket = io(servidor, { reconnectionDelayMax: 3000 });
  sim.socket.on('reloj', (_t0, responder) => responder(Date.now()));
  sim.socket.on('connect', () => {
    // Tras una reconexión, se retoma el recorrido en el servidor.
    if (sim.enCurso) sim.socket.emit('iniciar-recorrido', { busId: sim.busId, rutaId: sim.ruta.id, reanudar: true, ocupacion: sim.ocupacion });
  });
  for (let n = 1; !deteniendo && (opciones.vueltas === 0 || n <= opciones.vueltas); n++) {
    await vuelta(sim, opciones, n);
    if (!deteniendo && (opciones.vueltas === 0 || n < opciones.vueltas)) await esperar(5000);
  }
  sim.socket.close();
}

// ---------------------------------------------------------------- Programa principal

async function principal() {
  if (op.ayuda) {
    console.log(AYUDA);
    return;
  }
  const servidor = op.servidor.replace(/\/+$/, '');

  // Con --guardar-trazado no hace falta el servidor: se leen los datos locales.
  if (op['guardar-trazado']) {
    if (!op.recorrido || op.ruta?.length !== 1) salir('--guardar-trazado necesita --recorrido y una sola --ruta');
    const datos = cargarDatos(path.join(raiz, 'data'), { geocercaM: 40 });
    if (!datos.rutas.has(op.ruta[0])) salir(`Ruta desconocida: ${op.ruta[0]}`);
    const puntos = cargarRecorrido(op.recorrido, op.ruta[0], op['bus-grabado']);
    const destino = path.join(raiz, 'data', 'trazados', `${op.ruta[0]}.json`);
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.writeFileSync(destino, `[\n${puntos.map((p) => `  [${p.lat}, ${p.lng}]`).join(',\n')}\n]\n`);
    console.log(`Trazado guardado: ${path.relative(raiz, destino)} (${puntos.length} puntos). Reinicie el servidor para usarlo.`);
    return;
  }

  let config;
  let datos;
  try {
    const pedirJson = async (ruta) => {
      const r = await fetch(`${servidor}${ruta}`);
      if (!r.ok) throw new Error(`${ruta} respondió ${r.status}`);
      return r.json();
    };
    [config, datos] = await Promise.all([pedirJson('/api/config'), pedirJson('/api/datos')]);
  } catch (error) {
    salir(`No se pudo conectar con ${servidor} (${error.message}). ¿Está corriendo el servidor? Use npm run dev.`);
  }

  const rutas = new Map(datos.rutas.map((r) => [r.id, {
    ...r,
    paraderos: r.paraderos.map((id) => ({ id, ...datos.paraderos[id] })),
  }]));
  const rutaIds = op.todas ? [...rutas.keys()] : op.ruta?.length ? op.ruta : [datos.rutas[0].id];
  for (const id of rutaIds) if (!rutas.has(id)) salir(`Ruta desconocida: ${id}. Disponibles: ${[...rutas.keys()].join(', ')}`);
  if ((op.recorrido || op.bus) && rutaIds.length !== 1) salir('--recorrido y --bus se usan con una sola ruta');

  const opciones = {
    velocidadMs: opcionNumerica('velocidad', 1, 120) / 3.6,
    intervaloS: op.intervalo === undefined ? config.intervaloPosicionS : opcionNumerica('intervalo', 0.2),
    paradaS: opcionNumerica('parada', 0),
    detencionS: opcionNumerica('detencion', 0),
    detencionEn: opcionNumerica('detencion-en', 0, 1),
    vueltas: Math.floor(opcionNumerica('vueltas', 0)),
    conteos: !op['sin-conteos'],
    geocercaM: config.geocercaM,
    novedad: op.novedad ?? null,
    retraso: op.retraso ?? null,
    superarS: op.superar === undefined ? null : opcionNumerica('superar', 0),
  };
  if (opciones.novedad && !(opciones.novedad in datos.tiposNovedad)) {
    salir(`--novedad debe ser uno de: ${Object.keys(datos.tiposNovedad).join(', ')}`);
  }
  if (opciones.retraso && !(opciones.retraso in datos.retrasos)) {
    salir(`--retraso debe ser uno de: ${Object.keys(datos.retrasos).join(', ')}`);
  }
  if (opciones.detencionS > 0 && opciones.detencionS <= config.detenidoS) {
    console.warn(`⚠ La detención (${opciones.detencionS} s) no supera los ${config.detenidoS} s del servidor: el bus no alcanzará a verse "detenido".`);
  }

  // Buses: el indicado, o los últimos de la lista (los primeros quedan para los conductores reales).
  const libres = datos.buses.map((b) => b.id).reverse();
  simulados = rutaIds.map((rutaId, i) => {
    const ruta = rutas.get(rutaId);
    const busId = op.bus ?? libres[i] ?? `sim-${i + 1}`;
    const info = datos.buses.find((b) => b.id === busId);
    const grabado = op.recorrido ? cargarRecorrido(op.recorrido, rutaId, op['bus-grabado']) : null;
    const puntos = grabado ?? (ruta.trazado ? ruta.trazado.map(([lat, lng]) => ({ lat, lng })) : null);
    return {
      busId,
      nombre: info?.nombre ?? busId,
      sillas: info?.sillas ?? 40,
      ruta,
      nombres: Object.fromEntries(ruta.paraderos.map((p) => [p.id, p.nombre])),
      recorrido: prepararRecorrido(ruta, datos.paraderos, puntos, opciones),
      ocupacion: 0,
      enCurso: false,
      socket: null,
    };
  });

  process.on('SIGINT', async () => {
    if (deteniendo) process.exit(1); // segundo Ctrl+C: salir sin esperar
    deteniendo = true;
    console.log('\nFinalizando los recorridos simulados…');
    await Promise.all(simulados.map(finalizar));
    for (const sim of simulados) sim.socket?.close(); // sin conexiones abiertas, el proceso termina solo
  });

  console.log(`Simulando ${simulados.length} bus(es) contra ${servidor} · posición cada ${opciones.intervaloS} s · Ctrl+C para terminar`);
  await Promise.all(simulados.map(async (sim, i) => {
    await esperar(i * 2000); // escalonados, para que no salgan todos al mismo tiempo
    await correr(sim, servidor, opciones);
  }));
  console.log('Simulación terminada.');
}

// Sin process.exit(): en Windows, salir así con conexiones de fetch abiertas hace fallar a libuv.
principal().catch(async (error) => {
  console.error(error instanceof ErrorDeUso ? error.message : error);
  process.exitCode = 1;
  deteniendo = true;
  await Promise.all(simulados.map(finalizar));
  for (const sim of simulados) sim.socket?.close();
});
