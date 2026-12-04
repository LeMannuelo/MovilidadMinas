// Tablero de la Unidad de Transporte: buses en vivo en el mapa, novedades de los conductores y estado de
// la flota. Recibe toda la flota (sala "tablero") y muestra los QR para abrir las vistas en los celulares.
import {
  ESTILO_NOVEDAD, cargarDatos, chipEstado, crearReloj, formatearDistancia, formatearDuracion, formatearEta, guardarLocal,
  h, haceCuanto, hora, icono, leerLocal, mostrarToast, pintarIconos,
} from '/comun/util.js';
import { crearCapaBuses, crearCapaParaderos, crearMapa, encuadrar } from '/comun/mapa.js';

const $ = (id) => document.getElementById(id);
const socket = window.io();
const reloj = crearReloj(); // hora del servidor, para calcular "hace X s" sin depender del reloj local

let datos = null;
let buses = [];
let novedades = [];
let mapa = null;
let capaBuses = null;
let capaParaderos = null;
let enfoque = leerLocal('tablero.enfoque');

socket.on('connect', () => {
  pintarConexion();
  socket.emit('suscribir-tablero', {});
});
socket.on('disconnect', pintarConexion);
socket.on('flota', (mensaje) => {
  if (mensaje.rutaId) return; // mensajes filtrados por ruta: no son para el tablero
  reloj.sincronizar(mensaje.t);
  buses = mensaje.buses;
  if (datos) pintarFlota();
});
socket.on('novedades', (lista) => {
  novedades = lista;
  if (datos) pintarNovedades();
});
socket.on('novedad', (novedad) => {
  novedades.unshift(novedad);
  if (!datos) return;
  pintarNovedades(novedad.id);
  mostrarToast(`${datos.tiposNovedad[novedad.tipo]} · ${novedad.nombre} · ${numeroRuta(datos.rutas.get(novedad.rutaId))}`, 'ambar');
});
// "Inconveniente superado": la novedad sigue en la lista, marcada como resuelta.
socket.on('novedad-superada', (novedad) => {
  const i = novedades.findIndex((n) => n.id === novedad.id);
  if (i >= 0) novedades[i] = novedad;
  else novedades.unshift(novedad);
  if (!datos) return;
  pintarNovedades(novedad.id);
  mostrarToast(`Inconveniente superado · ${novedad.nombre} · ${numeroRuta(datos.rutas.get(novedad.rutaId))}`, 'verde');
});

const nombreParadero = (id) => datos.paraderos[id]?.nombre ?? id;
const numeroRuta = (ruta) => (ruta?.numero === 'D' ? 'Demo' : `Ruta ${ruta?.numero}`);
const decimal = (n, digitos = 1) => n.toLocaleString('es-CO', { maximumFractionDigits: digitos });

async function iniciar() {
  pintarIconos();
  try {
    datos = await cargarDatos();
  } catch (error) {
    mostrarToast(`No se pudieron cargar los datos: ${error.message}`);
    return;
  }
  const { config } = datos;
  $('info-config').textContent = `Posición cada ${config.intervaloPosicionS} s · detenido tras ${config.detenidoS} s`;
  $('pie').textContent = config.archivoRegistro ? `Registro: ${config.archivoRegistro}` : '';

  try {
    mapa = await crearMapa($('mapa'));
  } catch (error) {
    $('mapa').replaceChildren(h('p', { class: 'vacio' }, `No se pudo cargar el mapa: ${error.message}`));
  }
  if (mapa) {
    // Todos los paraderos de todas las rutas (cada uno una vez, aunque lo compartan varias rutas).
    const enRutasReales = new Set([...datos.rutas.values()].filter((r) => r.grupo !== 'Demostración').flatMap((r) => r.paraderos));
    capaParaderos = crearCapaParaderos(mapa, Object.values(datos.paraderos), {
      numerar: false,
      claseDe: (p) => (enRutasReales.has(p.id) ? '' : 'mk-parada--demo'),
      alHacerClic: (id) => mapa.easeTo({ center: [datos.paraderos[id].lng, datos.paraderos[id].lat], zoom: Math.max(mapa.getZoom(), 16) }),
    });
    const etiquetasSegunZoom = () => $('mapa').classList.toggle('etiquetas-demo-ocultas', mapa.getZoom() < 15);
    mapa.on('zoom', etiquetasSegunZoom);
    etiquetasSegunZoom();
    capaBuses = crearCapaBuses(mapa, {
      etiquetaDe: (bus) => `${bus.nombre} · ${numeroRuta(datos.rutas.get(bus.rutaId))}`,
      alHacerClic: (busId) => irABus(busId),
    });
  }
  $('enfoque').append(
    h('button', { type: 'button', 'data-ruta': '', onclick: () => enfocar(null) }, 'Todas'),
    ...[...datos.rutas.values()].map((ruta) => h('button', { type: 'button', 'data-ruta': ruta.id, onclick: () => enfocar(ruta.id) }, numeroRuta(ruta))),
  );
  enfocar(enfoque && datos.rutas.has(enfoque) ? enfoque : null);
  pintarFlota();
  pintarNovedades();
}

/** Ajusta el mapa a la zona de una ruta (sus paraderos) o a todas, y recuerda la elección. */
function enfocar(rutaId) {
  enfoque = rutaId;
  guardarLocal('tablero.enfoque', rutaId);
  for (const b of $('enfoque').children) b.classList.toggle('activo', b.dataset.ruta === (rutaId ?? ''));
  if (!mapa) return;
  const rutas = rutaId ? [datos.rutas.get(rutaId)] : [...datos.rutas.values()].filter((r) => r.grupo !== 'Demostración');
  // Con una ruta enfocada, los paraderos de las demás se atenúan.
  const deLaRuta = new Set(rutaId ? datos.rutas.get(rutaId).paraderos : Object.keys(datos.paraderos));
  capaParaderos?.marcar(Object.fromEntries(Object.keys(datos.paraderos).filter((id) => !deLaRuta.has(id)).map((id) => [id, 'atenuado'])));
  encuadrar(mapa, rutas.flatMap((r) => r.paraderos.map((id) => datos.paraderos[id])), { padding: 80, maxZoom: 17, animar: true });
}

function irABus(busId) {
  const bus = buses.find((b) => b.busId === busId);
  if (bus?.lat != null && mapa) mapa.easeTo({ center: [bus.lng, bus.lat], zoom: Math.max(mapa.getZoom(), 16) });
}

// ---------------------------------------------------------------- Flota

function pintarConexion() {
  const chip = $('chip-conexion');
  chip.className = `chip chip--punto ${socket.connected ? 'chip--verde' : 'chip--rojo'}`;
  chip.textContent = socket.connected ? 'En vivo' : 'Sin conexión';
}

const textoEdad = (tPosicion) => `Últ. posición hace ${formatearDuracion((reloj.ahora() - tPosicion) / 1000)}`;

function filaBus(bus) {
  const ruta = datos.rutas.get(bus.rutaId);
  const factor = bus.sillas ? bus.ocupacion / bus.sillas : 0;
  let progreso = 'Recorrido completo';
  if (bus.actual) progreso = `En ${nombreParadero(bus.actual)}`;
  else if (bus.siguiente) {
    const eta = bus.etas[bus.siguiente];
    progreso = [
      `Siguiente: ${nombreParadero(bus.siguiente)}`,
      eta?.etaS != null && bus.estado !== 'detenido' ? formatearEta(eta.etaS) : null,
      eta?.distanciaM != null ? formatearDistancia(eta.distanciaM) : null,
    ].filter(Boolean).join(' · ');
  }
  const tecnicos = [
    bus.velocidadKmh != null ? `vel. media ${decimal(bus.velocidadKmh)} km/h` : null,
    bus.latenciaMs != null ? `latencia ${bus.latenciaMs < 1000 ? `${Math.max(0, bus.latenciaMs)} ms` : `${decimal(bus.latenciaMs / 1000)} s`}` : null,
    bus.precision != null ? `GPS ±${Math.round(bus.precision)} m` : null,
    bus.conectado ? null : 'celular desconectado',
  ].filter(Boolean);
  return h('article', { class: `bus-fila ${bus.estado}`, onclick: () => irABus(bus.busId) },
    h('div', { class: 'bus-fila__cabeza' },
      h('span', { class: 'insignia' }, numeroRuta(ruta)), h('strong', {}, bus.nombre), h('span', { class: 'espaciador' }), chipEstado(bus.estado)),
    h('div', { class: 'bus-fila__ruta' }, ruta?.nombre ?? bus.rutaId),
    h('div', { class: 'bus-fila__dato' }, `Ocupación ${bus.ocupacion}/${bus.sillas} · ${bus.disponibles} sillas libres`),
    h('div', { class: 'progreso progreso--ambar' }, h('div', { style: `width:${Math.min(100, factor * 100)}%` })),
    h('div', { class: 'bus-fila__dato' }, progreso),
    h('div', { class: 'tenue' },
      bus.tPosicion ? h('span', { 'data-t-posicion': bus.tPosicion }, textoEdad(bus.tPosicion)) : 'Esperando la primera posición',
      tecnicos.length ? ` · ${tecnicos.join(' · ')}` : ''));
}

function pintarFlota() {
  $('kpi-buses').textContent = buses.length;
  $('kpi-pasajeros').textContent = buses.reduce((suma, b) => suma + b.ocupacion, 0);
  const detenidos = buses.filter((b) => b.estado === 'detenido').length;
  $('kpi-detenidos').textContent = detenidos;
  $('kpi-detenidos-caja').classList.toggle('activo', detenidos > 0);
  capaBuses?.actualizar(buses);
  const ordenados = [...buses].sort((a, b) => Number(b.estado === 'detenido') - Number(a.estado === 'detenido') || a.busId.localeCompare(b.busId));
  $('lista-flota').replaceChildren(...(ordenados.length
    ? ordenados.map(filaBus)
    : [h('p', { class: 'vacio' }, 'Ningún bus en servicio. Inicia un recorrido desde la vista del conductor o con el simulador.')]));
}

// ---------------------------------------------------------------- Novedades

function filaNovedad(novedad, recienLlegada) {
  const estilo = ESTILO_NOVEDAD[novedad.tipo] ?? ESTILO_NOVEDAD.otra;
  const ruta = datos.rutas.get(novedad.rutaId);
  const retraso = novedad.retraso ? ` · retraso ${datos.retrasos[novedad.retraso]}` : '';
  const clases = ['novedad-fila', `novedad-fila--${estilo.tono}`, recienLlegada && 'reciente', novedad.superada && 'superada'].filter(Boolean).join(' ');
  return h('div', {
    class: clases,
    onclick: () => novedad.lat != null && mapa?.easeTo({ center: [novedad.lng, novedad.lat], zoom: 17 }),
  },
  h('span', { class: 'novedad-fila__icono' }, icono(estilo.icono)),
  h('div', { class: 'novedad-fila__cuerpo' },
    h('strong', {}, `${datos.tiposNovedad[novedad.tipo]} · ${novedad.nombre}`),
    h('span', {}, `${numeroRuta(ruta)} · ${ruta?.nombre ?? novedad.rutaId}${retraso}`),
    h('span', { class: 'tenue', 'data-novedad-t': novedad.t }, `${haceCuanto(novedad.t, reloj.ahora())} · ${hora(novedad.t)}`),
    novedad.superada
      ? h('span', { class: 'novedad-fila__superada' }, icono('check'),
        `Superado a las ${hora(novedad.superada)} · duró ${formatearDuracion((novedad.superada - novedad.t) / 1000)}`)
      : null));
}

function pintarNovedades(idNueva = null) {
  const activas = novedades.filter((n) => !n.superada).length;
  $('cuenta-novedades').textContent = novedades.length ? `· ${novedades.length} hoy · ${activas} activa${activas === 1 ? '' : 's'}` : '';
  $('lista-novedades').replaceChildren(...(novedades.length
    ? novedades.slice(0, 20).map((n) => filaNovedad(n, n.id === idNueva))
    : [h('p', { class: 'vacio' }, 'Sin novedades. Los conductores las reportan desde su vista: cierre vial, accidente, bus varado u otra.')]));
}

// ---------------------------------------------------------------- QR para conectar los celulares

const esLocal = (host) => ['localhost', '127.0.0.1', '[::1]'].includes(host);

function candidatosBase() {
  const lista = [];
  if (!esLocal(location.hostname)) lista.push({ url: location.origin, texto: `${location.origin} (esta página)` });
  if (datos.config.urlPublica) lista.push({ url: datos.config.urlPublica.replace(/\/+$/, ''), texto: `${datos.config.urlPublica} (URL_PUBLICA)` });
  for (const { url, interfaz } of datos.config.urlsLocales) lista.push({ url, texto: `${url} (${interfaz}, red local)` });
  if (esLocal(location.hostname)) lista.push({ url: location.origin, texto: `${location.origin} (solo este portátil)` });
  lista.push({ url: '__otra', texto: 'Otra dirección…' });
  return lista.filter((c, i) => lista.findIndex((o) => o.url === c.url) === i);
}

function baseElegida() {
  const valor = $('sel-base').value;
  return (valor === '__otra' ? $('txt-base').value.trim() : valor).replace(/\/+$/, '');
}

function actualizarQr() {
  $('caja-base').hidden = $('sel-base').value !== '__otra';
  const base = baseElegida();
  for (const vista of ['estudiante', 'conductor']) {
    const url = base ? `${base}/${vista}/` : '';
    $(`qr-${vista}`).src = url ? `/api/qr.svg?texto=${encodeURIComponent(url)}` : '';
    $(`url-${vista}`).textContent = url;
  }
  let aviso = '';
  try {
    const { protocol, hostname } = new URL(base);
    if (esLocal(hostname)) aviso = 'localhost solo sirve en este portátil. Abre el tablero con la URL del túnel o elige la IP de la red local.';
    else if (protocol === 'http:') aviso = 'Por HTTP el GPS del conductor solo funciona con la opción chrome://flags/#unsafely-treat-insecure-origin-as-secure (plan B). Con el túnel HTTPS no hace falta.';
  } catch {
    aviso = base ? 'Dirección inválida' : '';
  }
  $('aviso-base').textContent = aviso;
}

function abrirQr() {
  $('sel-base').replaceChildren(...candidatosBase().map((c) => h('option', { value: c.url }, c.texto)));
  actualizarQr();
  $('capa-qr').hidden = false;
}

$('btn-qr').addEventListener('click', () => datos && abrirQr());
$('btn-cerrar-qr').addEventListener('click', () => { $('capa-qr').hidden = true; });
$('capa-qr').addEventListener('click', (e) => { if (e.target === $('capa-qr')) $('capa-qr').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('capa-qr').hidden = true; });
$('sel-base').addEventListener('change', actualizarQr);
$('txt-base').addEventListener('input', actualizarQr);

// Cada segundo: reloj de la barra y edades ("hace X s") sin volver a dibujar las listas.
setInterval(() => {
  $('reloj').textContent = new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  for (const el of document.querySelectorAll('[data-t-posicion]')) el.textContent = textoEdad(Number(el.dataset.tPosicion));
  for (const el of document.querySelectorAll('[data-novedad-t]')) {
    const t = Number(el.dataset.novedadT);
    el.textContent = `${haceCuanto(t, reloj.ahora())} · ${hora(t)}`;
  }
}, 1000);

pintarConexion();
iniciar();
