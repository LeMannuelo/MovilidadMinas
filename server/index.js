// Servidor del prototipo: Express sirve las vistas y la API; Socket.IO lleva los datos en tiempo real.
//
// Comparado con Python: Express cumple el papel de Flask (rutas HTTP y archivos estáticos) y Socket.IO
// el de un WebSocket con eventos con nombre, reconexión automática y "salas" (grupos de clientes que
// reciben un mismo mensaje). Node ejecuta todo en un solo hilo con un bucle de eventos, como asyncio:
// los manejadores no se interrumpen entre sí, así que el estado en memoria no necesita locks.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { leerConfig } from './config.js';
import { cargarDatos, datosPublicos } from './datos.js';
import { crearFlota } from './estado.js';
import { esNovedadValida } from './novedades.js';
import { crearRegistro } from './registro.js';

const raiz = path.resolve(import.meta.dirname, '..');
/** Ruta relativa al proyecto si queda dentro de él; si no, la absoluta. */
const mostrarRuta = (p) => {
  const relativa = path.relative(raiz, p);
  return relativa.startsWith('..') || path.isAbsolute(relativa) ? p : relativa;
};
const config = leerConfig();
const datos = cargarDatos(config.dirDatos, config);
for (const aviso of datos.advertencias) console.warn(`⚠ ${aviso}`);
const flota = crearFlota({ datos, config });
const registro = crearRegistro(config.dirRegistro);
const ahora = () => Date.now();

// ---------------------------------------------------------------- HTTP (Express)

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(raiz, 'public')));
// Librerías del navegador servidas desde node_modules: no dependen de un CDN el día de la demo.
const dirPaquete = (archivo) => path.dirname(fileURLToPath(import.meta.resolve(archivo)));
app.use('/vendor/maplibre', express.static(dirPaquete('maplibre-gl/dist/maplibre-gl.mjs'))); // mapa vectorial
app.use('/vendor/poppins', express.static(path.join(raiz, 'node_modules/@fontsource/poppins/files'))); // fuente del mockup
app.use('/vendor/iconos', express.static(path.join(raiz, 'node_modules/lucide-static/icons'))); // íconos Lucide

app.get('/api/config', (_req, res) => {
  res.json({
    detenidoS: config.detenidoS,
    intervaloPosicionS: config.intervaloPosicionS,
    geocercaM: config.geocercaM,
    sinSenalS: config.sinSenalS,
    urlPublica: config.urlPublica,
    urlsLocales: urlsLocales(servidor.address()?.port ?? config.puerto),
    archivoRegistro: registro.archivoActual() ? mostrarRuta(registro.archivoActual()) : null,
  });
});

app.get('/api/datos', (_req, res) => res.json(datosPublicos(datos)));

// Buses con recorrido abierto: la vista del conductor los marca como ocupados al elegir bus.
app.get('/api/en-servicio', (_req, res) => {
  res.json(flota.resumenes(ahora()).map((b) => ({ busId: b.busId, rutaId: b.rutaId, conectado: b.conectado })));
});

// QR en SVG para el tablero: la URL del túnel cambia en cada ejecución.
app.get('/api/qr.svg', async (req, res) => {
  const texto = String(req.query.texto ?? '');
  if (!texto || texto.length > 300) return res.status(400).send('Falta el parámetro "texto" o es muy largo');
  const svg = await QRCode.toString(texto, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
});

/** Direcciones IPv4 del portátil en la red local (plan B: punto de acceso del celular). */
function urlsLocales(puerto) {
  const virtuales = /vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|Loopback/i;
  const urls = [];
  for (const [interfaz, direcciones] of Object.entries(os.networkInterfaces())) {
    for (const d of direcciones ?? []) {
      if (d.family === 'IPv4' && !d.internal) urls.push({ url: `http://${d.address}:${puerto}`, interfaz, virtual: virtuales.test(interfaz) });
    }
  }
  return urls.sort((a, b) => a.virtual - b.virtual).map(({ url, interfaz }) => ({ url, interfaz }));
}

// ---------------------------------------------------------------- Tiempo real (Socket.IO)

const servidor = http.createServer(app);
const io = new Server(servidor);
const sala = (rutaId) => `ruta:${rutaId}`;

/** Envía el estado actualizado a las salas de las rutas indicadas y al tablero. */
function difundir(rutaIds) {
  const t = ahora();
  for (const rutaId of rutaIds) io.to(sala(rutaId)).emit('flota', { t, rutaId, buses: flota.resumenes(t, rutaId) });
  io.to('tablero').emit('flota', { t, buses: flota.resumenes(t) });
}

/** Registra en el CSV los eventos que devuelve el estado. Devuelve las rutas afectadas. */
function procesar(eventos) {
  const rutas = new Set();
  for (const e of eventos) {
    const bus = e.bus;
    rutas.add(bus.rutaId);
    const base = { bus_id: bus.busId, ruta_id: bus.rutaId, ocupacion: bus.ocupacion };
    if (e.tipo === 'paradero') {
      registro.escribir({ ...base, tipo: 'paradero', detalle: e.detalle, paradero_id: e.paraderoId, lat: bus.posicion?.lat, lng: bus.posicion?.lng });
    } else if (e.tipo === 'ocupacion') {
      registro.escribir({ ...base, tipo: 'ocupacion', detalle: e.detalle, paradero_id: e.paraderoId });
    } else if (e.tipo === 'recorrido' || e.tipo === 'conexion') {
      registro.escribir({ ...base, tipo: e.tipo, detalle: e.detalle });
      console.log(`· ${bus.nombre} – ${e.tipo} ${e.detalle} (${bus.rutaId})`);
    }
  }
  return rutas;
}

/**
 * Estima el desfase entre el reloj del celular y el del servidor con pings de ida y vuelta (como NTP):
 * desfase = (t0 + t1) / 2 − tCliente. Se queda con la muestra de menor ida y vuelta, la más confiable.
 */
async function sincronizarReloj(socket, muestras) {
  let mejor = null;
  for (let i = 0; i < muestras; i++) {
    const t0 = Date.now();
    let tCliente;
    try {
      tCliente = await socket.timeout(3000).emitWithAck('reloj', t0);
    } catch {
      continue; // el cliente no respondió a tiempo
    }
    const t1 = Date.now();
    if (typeof tCliente !== 'number') continue;
    const rtt = t1 - t0;
    if (!mejor || rtt < mejor.rtt) mejor = { rtt, desfase: Math.round((t0 + t1) / 2 - tCliente) };
  }
  if (mejor && socket.connected) {
    socket.data.desfase = mejor.desfase;
    registro.escribir({
      tipo: 'reloj', detalle: 'sincronizacion', bus_id: socket.data.busId, ruta_id: socket.data.rutaId,
      desfase_ms: mejor.desfase, rtt_ms: mejor.rtt,
    });
  }
  return mejor;
}

const esId = (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x);
const numeroOpcional = (x) => x === null || x === undefined || (typeof x === 'number' && Number.isFinite(x));

function validarPosicion(d) {
  if (!esId(d.busId)) return 'busId inválido';
  if (!datos.rutas.has(d.rutaId)) return 'rutaId desconocida';
  if (typeof d.lat !== 'number' || typeof d.lng !== 'number' || Math.abs(d.lat) > 90 || Math.abs(d.lng) > 180) {
    return 'lat/lng inválidas';
  }
  for (const campo of ['velocidad', 'precision', 'tEnvio', 'tFix']) {
    if (!numeroOpcional(d[campo])) return `${campo} inválido`;
  }
  return null;
}

io.on('connection', (socket) => {
  socket.data.desfase = null;
  // Todas las vistas reciben las novedades del día al conectarse; luego llegan una a una.
  socket.emit('novedades', flota.novedades());

  // Envuelve cada manejador: normaliza la respuesta (ack) y evita que un error tumbe el servidor.
  function manejar(evento, manejador) {
    socket.on(evento, async (...args) => {
      const responder = typeof args.at(-1) === 'function' ? args.pop() : () => {};
      const d = args[0] && typeof args[0] === 'object' ? args[0] : {};
      try {
        await manejador(d, responder);
      } catch (error) {
        console.error(`Error en "${evento}":`, error);
        responder({ ok: false, error: 'Error interno del servidor' });
      }
    });
  }

  function detenerResincronizacion() {
    clearInterval(socket.data.temporizadorReloj);
    socket.data.temporizadorReloj = null;
  }

  // ---- Conductor
  manejar('iniciar-recorrido', async (d, responder) => {
    if (!esId(d.busId) || !datos.rutas.has(d.rutaId)) return responder({ ok: false, error: 'Bus o ruta inválidos' });
    // Varios conductores a la vez: cada uno con su bus. Si el bus ya está en recorrido desde otro
    // celular que sigue conectado, no se le quita (al reconectarse, el mismo celular usa `reanudar`).
    const enUso = flota.obtener(d.busId);
    if (d.reanudar !== true && enUso && enUso.socketId !== socket.id && io.sockets.sockets.has(enUso.socketId)) {
      return responder({ ok: false, error: `El ${enUso.nombre} ya está en recorrido desde otro celular. Elige otro bus.` });
    }
    socket.data.busId = d.busId;
    socket.data.rutaId = d.rutaId;
    const r = flota.iniciarRecorrido({
      busId: d.busId, rutaId: d.rutaId, reanudar: d.reanudar === true, ocupacion: d.ocupacion, socketId: socket.id,
    }, ahora());
    const rutas = procesar(r.eventos);
    difundir(rutas);
    const reloj = await sincronizarReloj(socket, 5);
    detenerResincronizacion();
    socket.data.temporizadorReloj = setInterval(() => sincronizarReloj(socket, 3), 60_000);
    responder({ ok: true, bus: flota.resumen(r.bus, ahora()), reloj });
  });

  manejar('posicion', (d, responder) => {
    const error = validarPosicion(d);
    if (error) return responder({ ok: false, error });
    const t = ahora();
    const r = flota.registrarPosicion(d, { t, desfase: socket.data.desfase, socketId: socket.id });
    const p = r.bus.posicion;
    registro.escribir({
      t_servidor: t,
      tipo: 'posicion',
      detalle: r.precisa ? null : 'imprecisa',
      bus_id: d.busId,
      ruta_id: d.rutaId,
      lat: d.lat,
      lng: d.lng,
      precision_m: d.precision == null ? null : Math.round(d.precision * 10) / 10,
      velocidad_kmh: d.velocidad == null ? null : Math.round(d.velocidad * 36) / 10,
      ocupacion: r.bus.ocupacion,
      paradero_id: r.bus.actual !== null ? datos.rutas.get(r.bus.rutaId).paraderos[r.bus.actual].id : null,
      t_envio: d.tEnvio,
      desfase_ms: socket.data.desfase,
      latencia_ms: p.latencia,
      edad_fix_ms: p.edadFix,
    });
    const rutas = procesar(r.eventos);
    rutas.add(d.rutaId);
    difundir(rutas);
    responder({ ok: true, bus: flota.resumen(r.bus, ahora()) });
  });

  manejar('conteo', (d, responder) => {
    if (!esId(d.busId) || (d.tipo !== 'sube' && d.tipo !== 'baja') || !numeroOpcional(d.tEnvio)) {
      return responder({ ok: false, error: 'Conteo inválido' });
    }
    const t = ahora();
    const r = flota.registrarConteo(d, { t, socketId: socket.id });
    if (!r.bus) return responder({ ok: false, error: 'No hay un recorrido abierto para ese bus' });
    const desfase = socket.data.desfase;
    registro.escribir({
      t_servidor: t,
      tipo: 'conteo',
      detalle: d.tipo,
      bus_id: d.busId,
      ruta_id: r.bus.rutaId,
      lat: r.bus.posicion?.lat,
      lng: r.bus.posicion?.lng,
      ocupacion: r.bus.ocupacion,
      t_envio: d.tEnvio,
      desfase_ms: desfase,
      latencia_ms: d.tEnvio == null ? null : Math.round(t - (d.tEnvio + (desfase ?? 0))),
    });
    const rutas = procesar(r.eventos);
    rutas.add(r.bus.rutaId);
    difundir(rutas);
    responder({ ok: true, ocupacion: r.bus.ocupacion, sillas: r.bus.sillas });
  });

  // Novedad reportada por el conductor (cierre vial, accidente...): la reciben el tablero y los
  // estudiantes. Equivale a la notificación de Cloud Messaging del diseño.
  manejar('novedad', (d, responder) => {
    if (!esId(d.busId) || !esNovedadValida(d) || !numeroOpcional(d.tEnvio)) {
      return responder({ ok: false, error: 'Novedad inválida' });
    }
    const t = ahora();
    const r = flota.registrarNovedad(d, { t, socketId: socket.id });
    if (!r.bus) return responder({ ok: false, error: 'No hay un recorrido abierto para ese bus' });
    const desfase = socket.data.desfase;
    registro.escribir({
      t_servidor: t,
      tipo: 'novedad',
      detalle: d.tipo,
      bus_id: r.bus.busId,
      ruta_id: r.bus.rutaId,
      lat: r.novedad.lat,
      lng: r.novedad.lng,
      ocupacion: r.bus.ocupacion,
      t_envio: d.tEnvio,
      desfase_ms: desfase,
      latencia_ms: d.tEnvio == null ? null : Math.round(t - (d.tEnvio + (desfase ?? 0))),
      retraso_estimado: d.retraso,
    });
    io.emit('novedad', r.novedad);
    console.log(`⚑ Novedad de ${r.bus.nombre} (${r.bus.rutaId}): ${d.tipo}${d.retraso ? `, retraso ${d.retraso}` : ''}`);
    const rutas = procesar(r.eventos);
    rutas.add(r.bus.rutaId);
    difundir(rutas);
    responder({ ok: true, novedad: r.novedad });
  });

  // "Inconveniente superado": el conductor avisa que la novedad ya se resolvió. Se cierran todas las
  // novedades activas del bus y se notifica a todos, igual que una novedad.
  manejar('superar-novedad', (d, responder) => {
    if (!esId(d.busId) || !numeroOpcional(d.tEnvio)) return responder({ ok: false, error: 'Solicitud inválida' });
    const t = ahora();
    const r = flota.superarNovedades(d, { t });
    if (!r.bus) return responder({ ok: false, error: 'No hay un recorrido abierto para ese bus' });
    if (r.superadas.length === 0) return responder({ ok: false, error: 'No hay novedades activas para este bus' });
    const desfase = socket.data.desfase;
    for (const novedad of r.superadas) {
      registro.escribir({
        t_servidor: t,
        tipo: 'novedad-superada',
        detalle: novedad.tipo,
        bus_id: r.bus.busId,
        ruta_id: r.bus.rutaId,
        lat: r.bus.posicion?.lat,
        lng: r.bus.posicion?.lng,
        ocupacion: r.bus.ocupacion,
        t_envio: d.tEnvio,
        desfase_ms: desfase,
        latencia_ms: d.tEnvio == null ? null : Math.round(t - (d.tEnvio + (desfase ?? 0))),
      });
      io.emit('novedad-superada', novedad);
    }
    console.log(`✔ ${r.bus.nombre} (${r.bus.rutaId}): inconveniente superado (${r.superadas.map((n) => n.tipo).join(', ')})`);
    difundir([r.bus.rutaId]);
    responder({ ok: true, superadas: r.superadas.length });
  });

  manejar('finalizar-recorrido', (d, responder) => {
    const busId = esId(d.busId) ? d.busId : socket.data.busId;
    const r = flota.finalizarRecorrido(busId, ahora());
    detenerResincronizacion();
    socket.data.busId = null;
    socket.data.rutaId = null;
    difundir(procesar(r.eventos));
    responder({ ok: true, resumen: r.resumenFinal });
  });

  // ---- Estudiante: solo recibe los buses de la ruta elegida (sección 13.6)
  manejar('suscribir-ruta', (d, responder) => {
    if (!datos.rutas.has(d.rutaId)) return responder({ ok: false, error: 'Ruta desconocida' });
    for (const s of socket.rooms) if (s.startsWith('ruta:')) socket.leave(s);
    socket.join(sala(d.rutaId));
    const t = ahora();
    socket.emit('flota', { t, rutaId: d.rutaId, buses: flota.resumenes(t, d.rutaId) });
    responder({ ok: true });
  });

  // ---- Tablero de la Unidad de Transporte: recibe toda la flota
  manejar('suscribir-tablero', (_d, responder) => {
    socket.join('tablero');
    const t = ahora();
    socket.emit('flota', { t, buses: flota.resumenes(t) });
    responder({ ok: true });
  });

  socket.on('disconnect', () => {
    detenerResincronizacion();
    const r = flota.marcarDesconectado(socket.id);
    if (r.bus) difundir(procesar(r.eventos));
  });
});

// Revisión cada segundo: buses que pasan a "detenido" o "sin señal" y retiro de buses abandonados.
const revision = setInterval(() => {
  const r = flota.revisar(ahora());
  const rutas = procesar(r.eventos);
  for (const id of r.rutasCambiadas) rutas.add(id);
  if (rutas.size > 0) difundir(rutas);
}, 1000);

// ---------------------------------------------------------------- Arranque y cierre

servidor.listen(config.puerto, () => {
  const puerto = servidor.address().port;
  registro.escribir({ tipo: 'servidor', detalle: 'inicio' });
  const lineas = [
    `Prototipo intercampus escuchando en el puerto ${puerto}`,
    `  Tablero:   http://localhost:${puerto}/tablero/`,
    ...urlsLocales(puerto).map(({ url, interfaz }) => `  En la red: ${url}  (${interfaz})`),
    `  Registro:  ${mostrarRuta(registro.archivoActual())}`,
    `  Posición cada ${config.intervaloPosicionS} s · "detenido" tras ${config.detenidoS} s quieto · geocerca ${config.geocercaM} m`,
    `HTTPS para los celulares: en otra terminal, npm run tunel (requiere cloudflared).`,
  ];
  console.log(lineas.join('\n'));
});

let cerrando = false;
function apagar() {
  if (cerrando) return;
  cerrando = true;
  console.log('\nCerrando el servidor…');
  clearInterval(revision);
  registro.escribir({ tipo: 'servidor', detalle: 'fin' });
  registro.cerrar();
  io.close(() => process.exit(0)); // io.close() también cierra el servidor HTTP
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', apagar);
process.on('SIGTERM', apagar);
