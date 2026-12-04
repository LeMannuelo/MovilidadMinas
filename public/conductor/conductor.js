// Vista del conductor: el celular es la puerta de enlace (sección 13.2). Envía su posición cada
// INTERVALO_POSICION_S segundos, los conteos Sube/Baja (que simulan los sensores IR) y las novedades.
import {
  ESTILO_NOVEDAD, cargarDatos, cronometro, formatearDuracion, formatearEta, guardarLocal, h, hora, icono, leerLocal,
  mostrarToast, pintarIconos,
} from '/comun/util.js';
import { crearCapaBuses, crearCapaParaderos, crearMapa, encuadrar } from '/comun/mapa.js';

const $ = (id) => document.getElementById(id);
const socket = window.io(); // Socket.IO se reconecta solo si se cae la red.

let datos = null;
let usuario = leerLocal('conductor.usuario');
let seleccion = leerLocal('conductor.seleccion', {});
let recorrido = null; // { busId, rutaId, inicio } mientras hay un recorrido en curso
let ocupacion = 0; // último valor confirmado por el servidor
let sillas = 40;
let enviados = 0; // conteos confirmados en este recorrido
let pendientes = 0; // conteos enviados que el servidor aún no confirma
let ultimoResumen = null; // último resumen del bus que devolvió el servidor
let ultimaFix = null; // última GeolocationPosition entregada por el GPS
let errorGps = null;
let idWatch = null;
let ultimoEnvio = 0;
let ultimaConfirmacion = 0;
let wakeLock = null;
let estadoPantalla = 'pendiente';
let novedadElegida = { tipo: null, retraso: null };
let novedadActiva = null; // última novedad reportada que aún no se marca como superada
const idsSuperados = new Set();
// Mapa del recorrido: paraderos de la ruta y la posición propia
let mapa = null;
let capaPropia = null;
const capasParaderos = new Map(); // rutaId → capa de paraderos
let seguir = true; // el mapa sigue al conductor hasta que lo arrastre; "Centrar" lo reactiva

const RETRASO_CORTO = { 'menos-5': '< 5 min', '5-15': '5–15 min', 'mas-15': '> 15 min' };

// El servidor estima el desfase de relojes con pings de ida y vuelta; aquí solo se responde la hora.
socket.on('reloj', (_t0, responder) => responder(Date.now()));
socket.on('connect', () => {
  pintarConexion();
  if (recorrido) reanudar(); // tras reconectar, el servidor debe volver a asociar este socket al bus
});
socket.on('disconnect', pintarConexion);

/** emit con respuesta y tiempo límite; devuelve null si no hubo respuesta. */
async function pedir(evento, mensaje) {
  try {
    return await socket.timeout(8000).emitWithAck(evento, mensaje);
  } catch {
    return null;
  }
}

function mostrar(pantalla) {
  for (const p of document.querySelectorAll('main.pantalla')) p.hidden = p.id !== pantalla;
  window.scrollTo(0, 0);
}

const rutaActual = () => datos.rutas.get(recorrido?.rutaId ?? seleccion.rutaId);
const nombreBus = (busId) => datos.buses.find((b) => b.id === busId)?.nombre ?? busId;
const numeroRuta = (ruta) => (ruta.numero === 'D' ? 'Demo' : `Ruta ${ruta.numero}`);

// ---------------------------------------------------------------- Inicio

async function iniciar() {
  pintarIconos();
  try {
    datos = await cargarDatos();
  } catch (error) {
    mostrarToast(`No se pudo cargar la configuración: ${error.message}`);
    return;
  }
  sillas = datos.buses[0]?.sillas ?? 40;
  if (!seleccion.rutaId || !datos.rutas.has(seleccion.rutaId)) seleccion.rutaId = null;
  pintarRutas();
  pintarTiposNovedad();
  if (!window.isSecureContext) {
    $('aviso-seguro').hidden = false;
    $('aviso-seguro').textContent = 'Esta página no está en HTTPS: el navegador no entregará la ubicación. Ábrela con la URL del túnel (https://…trycloudflare.com).';
  }

  // Si la página se recargó a mitad de un recorrido, se retoma donde iba.
  const enCurso = leerLocal('conductor.recorrido');
  if (usuario && enCurso && datos.rutas.has(enCurso.rutaId)) {
    recorrido = enCurso;
    ocupacion = enCurso.ocupacion ?? 0;
    mostrarRecorrido();
    if (socket.connected) reanudar();
  } else if (usuario) {
    mostrarSeleccion();
  } else {
    mostrar('p-login');
  }
}

$('form-login').addEventListener('submit', (e) => {
  e.preventDefault();
  usuario = $('usuario').value.trim().replace(/@.*$/, '') || 'conductor';
  guardarLocal('conductor.usuario', usuario);
  mostrarSeleccion();
});

function mostrarSeleccion() {
  $('saludo').textContent = `Hola, ${usuario.split(/[._]/)[0]}`;
  pintarConexion();
  pintarBuses();
  pintarRutas();
  mostrar('p-ruta');
}

/**
 * Lista de buses: marca los que ya están en recorrido desde otro celular (pueden circular varios a la
 * vez, pero cada conductor con su propio bus) y deja elegido uno libre.
 */
async function pintarBuses() {
  let enServicio = [];
  try {
    enServicio = await (await fetch('/api/en-servicio', { cache: 'no-store' })).json();
  } catch {
    /* sin conexión: se muestran todos como libres; el servidor igual rechaza un bus ocupado */
  }
  const ocupados = new Map(enServicio.filter((b) => b.conectado).map((b) => [b.busId, b.rutaId]));
  const libre = (id) => !ocupados.has(id);
  const elegido = seleccion.busId && libre(seleccion.busId) ? seleccion.busId : datos.buses.find((b) => libre(b.id))?.id;
  $('sel-bus').replaceChildren(...datos.buses.map((b) => h('option', { value: b.id, selected: b.id === elegido },
    libre(b.id) ? b.nombre : `${b.nombre} · en recorrido (${numeroRuta(datos.rutas.get(ocupados.get(b.id)))})`)));
}

function pintarRutas() {
  const grupos = new Map();
  for (const ruta of datos.rutas.values()) {
    if (!grupos.has(ruta.grupo)) grupos.set(ruta.grupo, []);
    grupos.get(ruta.grupo).push(ruta);
  }
  $('lista-rutas').replaceChildren(...[...grupos].flatMap(([grupo, rutas]) => [
    h('p', { class: 'grupo-titulo' }, grupo),
    ...rutas.map((ruta) => {
      const elegida = ruta.id === seleccion.rutaId;
      return h('button', {
        type: 'button',
        class: `opcion ${elegida ? 'elegida' : ''}`,
        onclick: () => {
          seleccion.rutaId = ruta.id;
          pintarRutas();
        },
      },
      h('span', { class: 'opcion__numero' }, ruta.numero),
      h('span', { class: 'opcion__texto' }, h('strong', {}, ruta.nombre), h('span', {}, ruta.descripcion)),
      elegida ? icono('check') : null);
    }),
  ]));
  const ruta = seleccion.rutaId ? datos.rutas.get(seleccion.rutaId) : null;
  $('ruta-elegida').textContent = ruta ? `${numeroRuta(ruta)} · ${ruta.nombre}` : 'Ninguna';
  $('btn-iniciar').disabled = !ruta;
}

// ---------------------------------------------------------------- Recorrido

async function comenzar() {
  const busId = $('sel-bus').value;
  const rutaId = seleccion.rutaId;
  seleccion = { busId, rutaId };
  guardarLocal('conductor.seleccion', seleccion);
  $('btn-iniciar').disabled = true;
  const r = await pedir('iniciar-recorrido', { busId, rutaId });
  $('btn-iniciar').disabled = false;
  if (!r?.ok) {
    mostrarToast(r?.error ?? 'Sin conexión con el servidor');
    pintarBuses(); // p. ej., el bus ya lo tomó otro conductor: se actualiza la lista
    return;
  }
  recorrido = { busId, rutaId, inicio: Date.now() };
  ocupacion = r.bus.ocupacion;
  enviados = 0;
  pendientes = 0;
  mostrarRecorrido();
  pintarResumen(r.bus);
}

async function reanudar() {
  const r = await pedir('iniciar-recorrido', { busId: recorrido.busId, rutaId: recorrido.rutaId, reanudar: true, ocupacion });
  if (r?.ok) pintarResumen(r.bus);
}

function mostrarRecorrido() {
  const ruta = rutaActual();
  sillas = datos.buses.find((b) => b.id === recorrido.busId)?.sillas ?? sillas;
  $('r-insignia').textContent = numeroRuta(ruta);
  $('r-nombre').textContent = ruta.nombre;
  guardarEstado();
  pintarOcupacion();
  pintarTiempo();
  mostrar('p-recorrido');
  activarSensores();
  prepararMapa();
}

// ---------------------------------------------------------------- Mapa del recorrido

const paraderosDe = (rutaId) => datos.rutas.get(rutaId).paraderos.map((id) => ({ id, ...datos.paraderos[id] }));

async function prepararMapa() {
  if (!mapa) {
    try {
      mapa = await crearMapa($('mapa'));
    } catch (error) {
      $('mapa').replaceChildren(h('p', { class: 'tenue centrado' }, `No se pudo cargar el mapa: ${error.message}`));
      return;
    }
    capaPropia = crearCapaBuses(mapa, { etiquetaDe: () => 'Tú', clase: 'propio' });
    // Si el conductor arrastra el mapa, deja de seguirlo hasta que pulse "Centrar".
    mapa.on('dragstart', () => {
      seguir = false;
      $('btn-centrar').hidden = false;
    });
  }
  if (!recorrido) return;
  mapa.resize();
  for (const [id, capa] of capasParaderos) capa.mostrar(id === recorrido.rutaId);
  if (!capasParaderos.has(recorrido.rutaId)) capasParaderos.set(recorrido.rutaId, crearCapaParaderos(mapa, paraderosDe(recorrido.rutaId)));
  marcarParaderos(ultimoResumen);
  seguir = true;
  $('btn-centrar').hidden = true;
  // Primero se ve toda la ruta; con la primera posición, el mapa pasa a seguir al conductor.
  encuadrar(mapa, paraderosDe(recorrido.rutaId), { padding: 50, maxZoom: 17 });
  pintarPosicionPropia();
}

/** Marca en el mapa el paradero siguiente, el actual y los que ya pasaron, según el servidor. */
function marcarParaderos(bus) {
  const capa = recorrido && capasParaderos.get(recorrido.rutaId);
  if (!capa) return;
  if (!bus || bus.rutaId !== recorrido.rutaId) {
    capa.marcar({});
    return;
  }
  const estados = {};
  for (const [id, eta] of Object.entries(bus.etas)) {
    if (eta.estado === 'aqui') estados[id] = 'aqui';
    else if (eta.estado === 'pasado') estados[id] = 'pasado';
  }
  if (bus.siguiente) estados[bus.siguiente] = 'siguiente'; // también estando en un paradero: hacia dónde sigue
  capa.marcar(estados);
}

/** Mueve el marcador "Tú" con cada posición del GPS (sin esperar al servidor). */
function pintarPosicionPropia() {
  if (!capaPropia) return;
  if (!recorrido || !ultimaFix) {
    capaPropia.actualizar([]);
    return;
  }
  const { latitude: lat, longitude: lng } = ultimaFix.coords;
  capaPropia.actualizar([{ busId: 'propio', nombre: 'Tú', lat, lng, estado: ultimoResumen?.estado === 'detenido' ? 'detenido' : 'en-ruta' }]);
  // Zoom 16: a pie se alcanzan a ver el paradero actual y el siguiente (están a unos 150 m).
  if (seguir) mapa.easeTo({ center: [lng, lat], zoom: Math.max(mapa.getZoom(), 16), duration: 500 });
}

$('btn-centrar').addEventListener('click', () => {
  seguir = true;
  $('btn-centrar').hidden = true;
  pintarPosicionPropia();
});

const guardarEstado = () => recorrido && guardarLocal('conductor.recorrido', { ...recorrido, ocupacion });

async function finalizar() {
  if (!window.confirm('¿Finalizar el recorrido? El bus dejará de aparecer para los estudiantes.')) return;
  const r = await pedir('finalizar-recorrido', { busId: recorrido.busId });
  if (!r?.ok) {
    mostrarToast('Sin conexión: no se pudo finalizar. Intenta de nuevo.');
    return;
  }
  const ruta = rutaActual();
  detenerSensores();
  pintarFin(r.resumen, ruta, recorrido.busId);
  recorrido = null;
  guardarLocal('conductor.recorrido', null);
  mostrar('p-fin');
}

function pintarFin(resumen, ruta, busId) {
  $('fin-contexto').textContent = `${numeroRuta(ruta)} · ${ruta.nombre} · ${nombreBus(busId)}`;
  const duracion = resumen?.duracionS ?? (Date.now() - recorrido.inicio) / 1000;
  $('fin-duracion').textContent = formatearDuracion(duracion);
  $('fin-maxima').replaceChildren(String(resumen?.ocupacionMaxima ?? '—'), h('small', { class: 'tenue' }, ` / ${resumen?.sillas ?? sillas}`));
  $('fin-subieron').textContent = resumen?.subieron ?? '—';
  $('fin-bajaron').textContent = resumen?.bajaron ?? '—';
  const novedades = resumen?.novedades ?? [];
  const tipos = [...new Set(novedades.map((n) => datos.tiposNovedad[n.tipo]))];
  $('fin-novedades').textContent = novedades.length ? `${novedades.length} · ${tipos.join(', ')}` : '0';
}

// ---------------------------------------------------------------- GPS y pantalla

function activarSensores() {
  pedirWakeLock();
  if (!('geolocation' in navigator)) {
    errorGps = 'No disponible';
    return;
  }
  if (idWatch !== null) return;
  // watchPosition mantiene el GPS encendido y entrega posiciones a su ritmo (≈ 1 por segundo);
  // los envíos se limitan a uno cada intervalo. Es más preciso que pedir getCurrentPosition cada 10 s.
  idWatch = navigator.geolocation.watchPosition(
    (posicion) => {
      ultimaFix = posicion;
      errorGps = null;
      if (debeEnviar()) enviarPosicion();
      pintarIndicadores();
      pintarPosicionPropia();
    },
    (error) => {
      errorGps = error.code === error.PERMISSION_DENIED ? 'Sin permiso' : 'Buscando';
      pintarIndicadores();
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
}

function detenerSensores() {
  if (idWatch !== null) navigator.geolocation.clearWatch(idWatch);
  idWatch = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  ultimaFix = null;
  ultimoEnvio = 0;
  ultimaConfirmacion = 0;
  ultimoResumen = null;
  novedadActiva = null;
  capaPropia?.actualizar([]);
}

// Wake Lock: evita que la pantalla se apague, porque con la pantalla apagada el navegador deja de dar
// la ubicación. El sistema lo libera al cambiar de app; se vuelve a pedir al regresar.
async function pedirWakeLock() {
  if (!('wakeLock' in navigator)) {
    estadoPantalla = 'no-soportado';
    pintarIndicadores();
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    estadoPantalla = 'fija';
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
      estadoPantalla = 'liberada';
      pintarIndicadores();
    });
  } catch {
    estadoPantalla = 'liberada';
  }
  pintarIndicadores();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && recorrido) {
    pedirWakeLock();
    if (debeEnviar()) enviarPosicion();
  }
});

const intervaloMs = () => datos.config.intervaloPosicionS * 1000;
const debeEnviar = () => recorrido !== null && ultimaFix !== null && socket.connected && Date.now() - ultimoEnvio >= intervaloMs();

function enviarPosicion() {
  const c = ultimaFix.coords;
  ultimoEnvio = Date.now();
  // Las posiciones solo se envían con conexión: una posición vieja no sirve. Los conteos, en cambio,
  // se encolan y Socket.IO los envía al reconectar.
  socket.emit('posicion', {
    busId: recorrido.busId,
    rutaId: recorrido.rutaId,
    lat: c.latitude,
    lng: c.longitude,
    velocidad: Number.isFinite(c.speed) ? c.speed : null,
    precision: Number.isFinite(c.accuracy) ? c.accuracy : null,
    tFix: ultimaFix.timestamp,
    tEnvio: Date.now(),
  }, (respuesta) => {
    if (!respuesta?.ok) return;
    ultimaConfirmacion = Date.now();
    pintarResumen(respuesta.bus);
  });
}

// Cada segundo: cronómetro, indicadores y, si el GPS no ha entregado nada nuevo, reenvío de la última
// posición para que el servidor sepa que el bus sigue conectado.
setInterval(() => {
  if (!recorrido || !datos) return;
  if (debeEnviar()) enviarPosicion();
  pintarTiempo();
  pintarIndicadores();
}, 1000);

// ---------------------------------------------------------------- Conteo de pasajeros

function contar(tipo) {
  if (!recorrido) return;
  navigator.vibrate?.(30);
  pendientes++;
  pintarOcupacion();
  socket.emit('conteo', { busId: recorrido.busId, rutaId: recorrido.rutaId, tipo, tEnvio: Date.now() }, (respuesta) => {
    pendientes = Math.max(0, pendientes - 1);
    if (respuesta?.ok) {
      enviados++;
      ocupacion = respuesta.ocupacion;
      sillas = respuesta.sillas;
      guardarEstado();
    } else {
      mostrarToast(respuesta?.error ?? 'No se registró el conteo');
    }
    pintarOcupacion();
  });
}

// ---------------------------------------------------------------- Novedades

function pintarTiposNovedad() {
  $('tipos-novedad').replaceChildren(...Object.entries(datos.tiposNovedad).map(([tipo, nombre]) => {
    const estilo = ESTILO_NOVEDAD[tipo] ?? ESTILO_NOVEDAD.otra;
    return h('button', {
      type: 'button',
      class: `tipo-novedad ${estilo.tono}`,
      'aria-pressed': String(novedadElegida.tipo === tipo),
      onclick: () => elegirNovedad({ tipo }),
    }, icono(estilo.icono), nombre);
  }));
  $('retrasos').replaceChildren(...Object.keys(datos.retrasos).map((retraso) => h('button', {
    type: 'button',
    class: 'retraso',
    'aria-pressed': String(novedadElegida.retraso === retraso),
    onclick: () => elegirNovedad({ retraso: novedadElegida.retraso === retraso ? null : retraso }),
  }, RETRASO_CORTO[retraso] ?? datos.retrasos[retraso])));
  $('btn-enviar-novedad').disabled = !novedadElegida.tipo;
}

function elegirNovedad(cambio) {
  novedadElegida = { ...novedadElegida, ...cambio };
  pintarTiposNovedad();
}

function abrirNovedad() {
  novedadElegida = { tipo: null, retraso: null };
  pintarTiposNovedad();
  pintarNovedadActiva();
  $('novedad-contexto').textContent = `${numeroRuta(rutaActual())} · ${nombreBus(recorrido.busId)} · se adjunta tu ubicación actual`;
  mostrar('p-novedad');
}

async function enviarNovedad() {
  $('btn-enviar-novedad').disabled = true;
  const r = await pedir('novedad', { busId: recorrido.busId, rutaId: recorrido.rutaId, ...novedadElegida, tEnvio: Date.now() });
  if (!r?.ok) {
    $('btn-enviar-novedad').disabled = false;
    mostrarToast(r?.error ?? 'Sin conexión: la novedad no se envió');
    return;
  }
  novedadActiva = r.novedad;
  pintarNovedadActiva();
  mostrarToast('Novedad enviada a la Unidad de Transporte y a los estudiantes');
  mostrar('p-recorrido');
}

/** "Inconveniente superado": cierra las novedades activas del bus y lo notifica a todos. */
async function superarNovedad() {
  $('btn-superar').disabled = true;
  const r = await pedir('superar-novedad', { busId: recorrido.busId, rutaId: recorrido.rutaId, tEnvio: Date.now() });
  $('btn-superar').disabled = false;
  if (!r?.ok) {
    mostrarToast(r?.error ?? 'Sin conexión: no se pudo avisar');
    return;
  }
  if (novedadActiva) idsSuperados.add(novedadActiva.id);
  novedadActiva = null;
  pintarNovedadActiva();
  mostrarToast('Se avisó que el inconveniente fue superado');
  mostrar('p-recorrido');
}

function pintarNovedadActiva() {
  const activa = Boolean(novedadActiva && recorrido);
  $('novedad-activa').hidden = !activa;
  if (activa) {
    const retraso = novedadActiva.retraso ? ` · retraso ${RETRASO_CORTO[novedadActiva.retraso]}` : '';
    $('novedad-activa-tipo').textContent = `${datos.tiposNovedad[novedadActiva.tipo]}${retraso}`;
    $('novedad-activa-desde').textContent = `Reportada a las ${hora(novedadActiva.t)}`;
  }
  // En la pantalla del recorrido, el botón recuerda que hay una novedad por cerrar.
  const boton = $('btn-novedad');
  boton.classList.toggle('activa', activa);
  boton.lastChild.textContent = activa ? ' Novedad activa' : ' Reportar novedad';
}

// ---------------------------------------------------------------- Pintar

function pintarConexion() {
  const chip = $('chip-conexion');
  chip.className = `chip chip--punto ${socket.connected ? 'chip--verde' : 'chip--rojo'}`;
  chip.textContent = socket.connected ? 'Conectado' : 'Sin conexión';
  const vivo = $('r-vivo');
  vivo.className = `chip chip--punto ${socket.connected ? 'chip--verde' : 'chip--rojo'}`;
  vivo.textContent = socket.connected ? 'En vivo' : 'Sin conexión';
}

function pintarTiempo() {
  if (!recorrido) return;
  $('r-bus-tiempo').textContent = `${nombreBus(recorrido.busId)} · ${cronometro((Date.now() - recorrido.inicio) / 1000)}`;
}

function pintarOcupacion() {
  const libres = Math.max(0, sillas - ocupacion);
  $('ocupacion').textContent = ocupacion;
  $('sillas').textContent = `/ ${sillas}`;
  $('libres').textContent = libres;
  $('libres').parentElement.classList.toggle('lleno', libres === 0);
  $('barra-ocupacion').style.width = `${Math.min(100, (100 * ocupacion) / sillas)}%`;
  $('enviados').textContent = `Enviados: ${enviados} · Pendientes por sincronizar: ${pendientes}`;
}

function pintarResumen(bus) {
  if (!bus) return;
  ultimoResumen = bus;
  marcarParaderos(bus);
  // El servidor dice cuál novedad sigue activa (p. ej., tras recargar la página). Se ignora una que ya
  // se marcó superada, por si llega una respuesta vieja.
  novedadActiva = bus.novedad && !idsSuperados.has(bus.novedad.id) ? bus.novedad : null;
  pintarNovedadActiva();
  if (pendientes === 0) ocupacion = bus.ocupacion; // p. ej., se reinició al llegar al terminal
  sillas = bus.sillas;
  guardarEstado();
  pintarOcupacion();
  const nombre = (id) => datos.paraderos[id]?.nombre ?? id;
  const eta = $('eta').parentElement;
  eta.classList.toggle('detenido', bus.estado === 'detenido');
  if (bus.actual) {
    $('etiqueta-siguiente').textContent = 'En el paradero';
    $('siguiente').textContent = nombre(bus.actual);
    $('eta').textContent = 'Aquí';
    $('eta-sub').textContent = '';
  } else if (bus.siguiente) {
    const etaS = bus.etas[bus.siguiente]?.etaS;
    $('etiqueta-siguiente').textContent = 'Siguiente paradero';
    $('siguiente').textContent = nombre(bus.siguiente);
    if (bus.estado === 'detenido') {
      $('eta').textContent = 'Detenido';
      $('eta-sub').textContent = '';
    } else {
      $('eta').textContent = etaS != null ? formatearEta(etaS) : '—';
      $('eta-sub').textContent = etaS != null ? 'aprox.' : 'calculando';
    }
  } else {
    $('etiqueta-siguiente').textContent = 'Recorrido';
    $('siguiente').textContent = 'Fin de la ruta';
    $('eta').textContent = '';
    $('eta-sub').textContent = '';
  }
}

function indicador(id, texto, nivel, nombreIcono = null) {
  const elemento = $(id);
  elemento.className = `indicador ${nivel}`;
  elemento.querySelector('.indicador__valor').textContent = texto;
  if (nombreIcono) elemento.querySelector('.ic').style.setProperty('--ic', `url(/vendor/iconos/${nombreIcono}.svg)`);
}

function pintarIndicadores() {
  if (!recorrido) return;
  const ahora = Date.now();
  if (socket.connected) indicador('ind-internet', 'Conectado', '', 'wifi');
  else indicador('ind-internet', 'Sin conexión', 'mal', 'wifi-off');

  if (errorGps && !ultimaFix) indicador('ind-gps', errorGps, errorGps === 'Sin permiso' ? 'mal' : 'aviso');
  else if (!ultimaFix) indicador('ind-gps', 'Buscando', 'aviso');
  else {
    const precision = Math.round(ultimaFix.coords.accuracy);
    const edad = Math.round((ahora - ultimaFix.timestamp) / 1000);
    if (edad > 20) indicador('ind-gps', `Hace ${edad} s`, 'mal'); // el GPS no entrega posiciones nuevas
    else indicador('ind-gps', `±${precision} m`, precision <= 25 ? '' : precision <= 50 ? 'aviso' : 'mal');
  }

  if (!ultimaConfirmacion) indicador('ind-envio', 'Esperando', 'aviso');
  else {
    const segundos = Math.round((ahora - ultimaConfirmacion) / 1000);
    indicador('ind-envio', `Hace ${segundos} s`, segundos <= datos.config.intervaloPosicionS * 2 ? '' : 'aviso');
  }

  const pantalla = {
    fija: ['Encendida', ''],
    liberada: ['Toca aquí', 'mal'],
    'no-soportado': ['Sin bloqueo', 'aviso'],
    pendiente: ['…', 'aviso'],
  }[estadoPantalla];
  indicador('ind-pantalla', ...pantalla);
}

$('btn-iniciar').addEventListener('click', comenzar);
$('btn-finalizar').addEventListener('click', finalizar);
$('btn-sube').addEventListener('click', () => contar('sube'));
$('btn-baja').addEventListener('click', () => contar('baja'));
$('ind-pantalla').addEventListener('click', pedirWakeLock);
$('btn-novedad').addEventListener('click', abrirNovedad);
$('btn-volver-novedad').addEventListener('click', () => mostrar('p-recorrido'));
$('btn-enviar-novedad').addEventListener('click', enviarNovedad);
$('btn-superar').addEventListener('click', superarNovedad);
$('btn-nuevo').addEventListener('click', mostrarSeleccion);
$('btn-salir').addEventListener('click', () => {
  usuario = null;
  guardarLocal('conductor.usuario', null);
  mostrar('p-login');
});
iniciar();
