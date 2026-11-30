// Vista del estudiante: Rutas → Llegadas en el paradero (ubicación, tiempo de llegada y sillas),
// Novedades reportadas por los conductores y Horarios programados.
// En Llegadas se suscribe solo a la sala de su ruta: no recibe el resto de la flota (sección 13.6).
import {
  ESTILO_NOVEDAD, cargarDatos, crearReloj, formatearDistancia, formatearEta, guardarLocal, h, haceCuanto, hora, icono,
  iniciales, leerLocal, mostrarToast, pintarIconos,
} from '/comun/util.js';
import { crearCapaBuses, crearMapa, encuadrar, marcadorParadero } from '/comun/mapa.js';

const $ = (id) => document.getElementById(id);
const socket = window.io();
const reloj = crearReloj(); // hora del servidor, para "actualizado hace X s"
const RECIENTE_MS = 30 * 60 * 1000; // una novedad es "de ahora" durante 30 min

let datos = null;
let usuario = leerLocal('estudiante.usuario');
let seleccion = null; // { rutaId, paraderoId } mientras se ven las llegadas
let rutaAbierta = null; // ruta desplegada en la lista
let filtroRutas = 'Todas';
let filtroNovedades = 'Todas';
let buses = [];
let tFlota = null;
let novedades = [];
let vistasNovedades = 0; // cuántas novedades había la última vez que se abrió la pestaña
let mapa = null;
let capaBuses = null;
let marcadorDelParadero = null;
let encuadrado = false;

socket.on('connect', () => {
  pintarVivo();
  if (seleccion) suscribir(); // las salas no sobreviven a una reconexión: hay que volver a entrar
});
socket.on('disconnect', pintarVivo);
socket.on('flota', (mensaje) => {
  if (!seleccion || mensaje.rutaId !== seleccion.rutaId) return;
  reloj.sincronizar(mensaje.t);
  tFlota = mensaje.t;
  buses = mensaje.buses;
  pintarLlegadas();
});
socket.on('novedades', (lista) => {
  novedades = lista;
  vistasNovedades = Math.min(vistasNovedades, novedades.length);
  if (datos) pintarNovedades();
});
// Equivale a la notificación push del diseño (Cloud Messaging).
socket.on('novedad', (novedad) => {
  novedades.unshift(novedad);
  if (!datos) return;
  pintarNovedades();
  const ruta = datos.rutas.get(novedad.rutaId);
  mostrarToast(`${datos.tiposNovedad[novedad.tipo]} · ${novedad.nombre} · ${numeroRuta(ruta)}`, 'ambar');
  navigator.vibrate?.([200, 100, 200]);
});

const suscribir = () => socket.emit('suscribir-ruta', { rutaId: seleccion.rutaId });
const numeroRuta = (ruta) => (ruta?.numero === 'D' ? 'Demo' : `Ruta ${ruta?.numero}`);
const nombreParadero = (id) => datos.paraderos[id]?.nombre ?? id;

// ---------------------------------------------------------------- Inicio y sesión

async function iniciar() {
  pintarIconos();
  try {
    datos = await cargarDatos();
  } catch (error) {
    mostrarToast(`No se pudieron cargar las rutas: ${error.message}`);
    return;
  }
  const grupos = [...new Set([...datos.rutas.values()].map((r) => r.grupo))];
  $('resumen-rutas').textContent = `${datos.rutas.size} rutas · Volador, Río, Robledo y Metro`;
  $('filtros-rutas').replaceChildren(...['Todas', ...grupos].map((g) => h('button', {
    type: 'button', class: `filtro ${g === filtroRutas ? 'activo' : ''}`, 'data-filtro': g,
    onclick: () => { filtroRutas = g; pintarRutas(); },
  }, g)));
  $('sel-horario').append(...[...datos.rutas.values()]
    .filter((r) => datos.horarios.rutas[r.id])
    .map((r) => h('option', { value: r.id }, `${numeroRuta(r)} · ${r.nombre}`)));
  $('sel-horario').addEventListener('change', pintarHorarios);
  pintarRutas();
  pintarNovedades();
  pintarHorarios();

  // Un enlace (o un QR pegado en el paradero) puede traer la selección: ?ruta=…&paradero=…
  const parametros = new URLSearchParams(location.search);
  const enlace = parametros.has('ruta') ? { rutaId: parametros.get('ruta'), paraderoId: parametros.get('paradero') } : null;
  const previa = enlace ?? leerLocal('estudiante.seleccion');
  if (usuario) entrarApp();
  else mostrarLogin();
  if (usuario && previa && datos.rutas.get(previa.rutaId)?.paraderos.includes(previa.paraderoId)) verLlegadas(previa);
}

function mostrarLogin() {
  $('p-login').hidden = false;
  $('app').hidden = true;
}

function entrarApp() {
  $('p-login').hidden = true;
  $('app').hidden = false;
  $('avatar').textContent = iniciales(usuario);
}

$('acepto').addEventListener('change', () => { $('btn-ingresar').disabled = !$('acepto').checked; });
$('form-login').addEventListener('submit', (e) => {
  e.preventDefault();
  usuario = $('usuario').value.trim().replace(/@.*$/, '') || 'estudiante';
  guardarLocal('estudiante.usuario', usuario);
  entrarApp();
});
$('avatar').addEventListener('click', () => {
  if (!window.confirm(`Sesión de ${usuario}@unal.edu.co. ¿Cerrar sesión?`)) return;
  usuario = null;
  guardarLocal('estudiante.usuario', null);
  mostrarLogin();
});

// ---------------------------------------------------------------- Pestañas

function abrirPestana(id) {
  for (const p of document.querySelectorAll('.pestana')) p.hidden = p.id !== id;
  for (const b of document.querySelectorAll('.pestana-boton')) b.classList.toggle('activa', b.dataset.pestana === id);
  if (id === 't-novedades') {
    vistasNovedades = novedades.length;
    pintarBadge();
  }
  if (id === 't-horarios' && seleccion && datos.horarios.rutas[seleccion.rutaId]) {
    $('sel-horario').value = seleccion.rutaId;
    pintarHorarios();
  }
  if (id === 't-rutas') mapa?.resize();
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('.pestana-boton')) b.addEventListener('click', () => abrirPestana(b.dataset.pestana));

// ---------------------------------------------------------------- Rutas

function pintarRutas() {
  for (const b of document.querySelectorAll('#filtros-rutas .filtro')) b.classList.toggle('activo', b.dataset.filtro === filtroRutas);
  const rutas = [...datos.rutas.values()].filter((r) => filtroRutas === 'Todas' || r.grupo === filtroRutas);
  $('lista-rutas').replaceChildren(...rutas.map((ruta) => {
    const abierta = ruta.id === rutaAbierta;
    return h('article', { class: `ruta ${abierta ? 'abierta' : ''}` },
      h('button', {
        type: 'button',
        class: `opcion ${abierta ? 'elegida' : ''}`,
        onclick: () => { rutaAbierta = abierta ? null : ruta.id; pintarRutas(); },
      },
      h('span', { class: 'opcion__numero' }, ruta.numero),
      h('span', { class: 'opcion__texto' }, h('strong', {}, ruta.nombre), h('span', {}, ruta.descripcion)),
      icono(abierta ? 'chevron-down' : 'chevron-right')),
      abierta ? h('div', { class: 'paradas' },
        h('p', { class: 'paradas__titulo' }, '¿En qué paradero esperas?'),
        ...ruta.paraderos.map((id) => h('button', {
          type: 'button', class: 'parada', onclick: () => verLlegadas({ rutaId: ruta.id, paraderoId: id }),
        }, h('span', {}, nombreParadero(id)), icono('chevron-right')))) : null);
  }));
}

// ---------------------------------------------------------------- Llegadas

async function verLlegadas(nueva) {
  seleccion = nueva;
  guardarLocal('estudiante.seleccion', seleccion);
  buses = [];
  tFlota = null;
  encuadrado = false;
  abrirPestana('t-rutas');
  $('v-rutas').hidden = true;
  $('v-llegadas').hidden = false;
  const ruta = datos.rutas.get(seleccion.rutaId);
  $('l-ruta').textContent = `Ruta ${ruta.nombre}`;
  $('l-paradero').textContent = `Paradero ${nombreParadero(seleccion.paraderoId)} · ${numeroRuta(ruta)}`;
  if (socket.connected) suscribir();
  pintarLlegadas();
  await prepararMapa();
  pintarLlegadas();
}

async function prepararMapa() {
  const paradero = datos.paraderos[seleccion.paraderoId];
  if (!mapa) {
    try {
      mapa = await crearMapa($('mapa'), { centro: [paradero.lng, paradero.lat], zoom: 15 });
    } catch (error) {
      $('mapa').replaceChildren(h('p', { class: 'vacio' }, `No se pudo cargar el mapa: ${error.message}`));
      return;
    }
    capaBuses = crearCapaBuses(mapa, {
      etiquetaDe: (bus) => {
        const eta = bus.etas[seleccion.paraderoId];
        if (bus.estado === 'detenido') return `${bus.nombre} · detenido`;
        if (eta?.estado === 'proximo' && eta.etaS != null) return `${bus.nombre} · ${formatearEta(eta.etaS)}`;
        return bus.nombre;
      },
      alHacerClic: (busId) => {
        const bus = buses.find((b) => b.busId === busId);
        if (bus) mapa.easeTo({ center: [bus.lng, bus.lat], zoom: Math.max(mapa.getZoom(), 16) });
      },
    });
  }
  mapa.resize();
  marcadorDelParadero?.remove();
  marcadorDelParadero = marcadorParadero(mapa, paradero);
  mapa.jumpTo({ center: [paradero.lng, paradero.lat], zoom: 15 });
}

function pintarVivo() {
  const pildora = $('l-vivo');
  if (!socket.connected) {
    pildora.textContent = 'Sin conexión';
    pildora.classList.add('caido');
    return;
  }
  pildora.classList.remove('caido');
  pildora.textContent = tFlota ? `En vivo · actualizado ${haceCuanto(tFlota, reloj.ahora()).toLowerCase()}` : 'En vivo';
}

/** Orden: el que está en el paradero, luego por tiempo de llegada; los que ya pasaron al final. */
function prioridad({ bus, eta }) {
  if (bus.estado === 'sin-senal' || bus.estado === 'esperando-gps') return 4e6;
  if (!eta) return 3e6;
  if (eta.estado === 'aqui') return 0;
  if (eta.estado === 'pasado') return 2e6;
  return eta.etaS ?? 1e6 + eta.distanciaM;
}

function tarjetaLlegada({ bus, eta }) {
  let etiqueta = 'Llega en';
  let principal = 'Calculando…';
  let mediano = true;
  let detalle = '';
  if (bus.estado === 'esperando-gps') { etiqueta = 'Estado'; principal = 'Iniciando'; }
  else if (bus.estado === 'sin-senal') { etiqueta = 'Estado'; principal = 'Sin señal'; }
  else if (eta?.estado === 'aqui') { etiqueta = 'Estado'; principal = 'En el paradero'; }
  else if (eta?.estado === 'pasado') { etiqueta = 'Estado'; principal = 'Ya pasó'; }
  else if (eta) {
    detalle = `a ${formatearDistancia(eta.distanciaM)}`;
    if (bus.estado === 'detenido') { etiqueta = 'Estado'; principal = 'Detenido'; }
    else if (eta.etaS != null) {
      principal = formatearEta(eta.etaS);
      mediano = principal === 'Llegando';
      detalle = `${hora(reloj.ahora() + eta.etaS * 1000)} · ${detalle}`;
    } else if (bus.actual) { etiqueta = 'Estado'; principal = `En ${nombreParadero(bus.actual)}`; }
  }
  const lleno = bus.disponibles === 0;
  const chip = bus.estado === 'detenido'
    ? h('span', { class: 'chip chip--detenido' }, 'Detenido')
    : h('span', { class: `chip ${lleno ? 'chip--rojo' : 'chip--disponible'}` }, lleno ? 'Lleno' : 'Disponible');
  return h('article', {
    class: `llegada ${eta?.estado === 'pasado' ? 'pasado' : ''} ${bus.estado}`,
    onclick: () => bus.lat !== null && mapa?.easeTo({ center: [bus.lng, bus.lat], zoom: 16 }),
  },
  h('div', { class: 'llegada__fila' },
    h('div', {}, h('span', { class: 'tenue' }, etiqueta), h('strong', { class: `llegada__eta ${mediano ? 'mediano' : ''}` }, principal)),
    h('div', { class: 'llegada__derecha' },
      h('span', { class: 'pastilla' }, `${bus.nombre} · ${bus.sillas} sillas`),
      detalle ? h('span', { class: 'tenue' }, detalle) : null)),
  h('div', { class: 'llegada__fila' },
    h('span', { class: `llegada__sillas ${lleno ? 'lleno' : ''}` }, icono('armchair'), `${bus.disponibles} de ${bus.sillas} sillas libres`),
    chip),
  h('div', { class: 'progreso' }, h('div', { style: `width:${Math.round((100 * bus.disponibles) / bus.sillas)}%` })));
}

function pintarLlegadas() {
  if (!seleccion) return;
  pintarVivo();
  $('l-novedades').replaceChildren(...buses.filter((b) => b.novedad).map((b) => {
    const tono = ESTILO_NOVEDAD[b.novedad.tipo]?.tono === 'rojo' ? 'rojo' : 'ambar';
    const retraso = b.novedad.retraso ? `, retraso estimado ${datos.retrasos[b.novedad.retraso]}` : '';
    return h('div', { class: `aviso aviso--${tono}` }, icono(ESTILO_NOVEDAD[b.novedad.tipo]?.icono ?? 'triangle-alert'),
      h('span', {}, `Novedad del ${b.nombre}: ${datos.tiposNovedad[b.novedad.tipo]}${retraso} (${hora(b.novedad.t)}).`));
  }));

  if (capaBuses) {
    capaBuses.actualizar(buses);
    if (!encuadrado && buses.some((b) => b.lat !== null)) {
      encuadrar(mapa, [datos.paraderos[seleccion.paraderoId], ...capaBuses.puntos()], { padding: 70, maxZoom: 16 });
      encuadrado = true;
    }
  }

  if (buses.length === 0) {
    $('l-buses').replaceChildren(h('p', { class: 'vacio' }, 'No hay buses en servicio en esta ruta en este momento.'));
    return;
  }
  const filas = buses.map((bus) => ({ bus, eta: bus.etas[seleccion.paraderoId] })).sort((a, b) => prioridad(a) - prioridad(b));
  $('l-buses').replaceChildren(...filas.map(tarjetaLlegada));
}

$('btn-atras').addEventListener('click', () => {
  seleccion = null;
  guardarLocal('estudiante.seleccion', null);
  $('v-llegadas').hidden = true;
  $('v-rutas').hidden = false;
});

// ---------------------------------------------------------------- Novedades

function pintarBadge() {
  const nuevas = Math.max(0, novedades.length - vistasNovedades);
  $('badge-novedades').hidden = nuevas === 0;
  $('badge-novedades').textContent = nuevas;
}

function tarjetaNovedad(novedad, anterior) {
  const estilo = ESTILO_NOVEDAD[novedad.tipo] ?? ESTILO_NOVEDAD.otra;
  const ruta = datos.rutas.get(novedad.rutaId);
  const retraso = novedad.retraso ? ` · retraso estimado ${datos.retrasos[novedad.retraso]}` : '';
  return h('article', { class: `novedad novedad--${estilo.tono} ${anterior ? 'anterior' : ''}` },
    h('span', { class: 'novedad__icono' }, icono(estilo.icono)),
    h('div', { class: 'novedad__cuerpo' },
      h('div', { class: 'novedad__meta' }, h('strong', {}, datos.tiposNovedad[novedad.tipo]), h('span', { class: 'tenue' }, `${haceCuanto(novedad.t, reloj.ahora())} · ${hora(novedad.t)}`)),
      h('p', { class: 'novedad__titulo' }, `${datos.tiposNovedad[novedad.tipo]} – ${novedad.nombre}`),
      h('p', { class: 'tenue' }, `${numeroRuta(ruta)} · ${ruta?.nombre ?? novedad.rutaId}${retraso}`)));
}

function pintarNovedades() {
  const rutasConNovedad = [...new Set(novedades.map((n) => n.rutaId))].filter((id) => datos.rutas.has(id));
  if (filtroNovedades !== 'Todas' && !rutasConNovedad.includes(filtroNovedades)) filtroNovedades = 'Todas';
  $('filtros-novedades').replaceChildren(...['Todas', ...rutasConNovedad].map((id) => h('button', {
    type: 'button', class: `filtro ${id === filtroNovedades ? 'activo' : ''}`,
    onclick: () => { filtroNovedades = id; pintarNovedades(); },
  }, id === 'Todas' ? 'Todas' : numeroRuta(datos.rutas.get(id)))));

  const lista = novedades.filter((n) => filtroNovedades === 'Todas' || n.rutaId === filtroNovedades);
  const ahora = reloj.ahora();
  const recientes = lista.filter((n) => ahora - n.t < RECIENTE_MS);
  const anteriores = lista.filter((n) => ahora - n.t >= RECIENTE_MS);
  $('lista-novedades').replaceChildren(...(lista.length === 0
    ? [h('p', { class: 'vacio' }, 'Sin novedades. Aquí aparecen los cierres viales, accidentes y otros imprevistos que reporten los conductores.')]
    : [
      recientes.length ? h('p', { class: 'seccion-novedades' }, 'Ahora') : null,
      ...recientes.map((n) => tarjetaNovedad(n, false)),
      anteriores.length ? h('p', { class: 'seccion-novedades' }, 'Anteriores') : null,
      ...anteriores.map((n) => tarjetaNovedad(n, true)),
    ]));
  if (!$('t-novedades').hidden) vistasNovedades = novedades.length;
  pintarBadge();
}

// ---------------------------------------------------------------- Horarios

const aMinutos = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const hora12 = (hhmm) => {
  const [hh, mm] = hhmm.split(':').map(Number);
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
};

function pintarHorarios() {
  const rutaId = $('sel-horario').value;
  const salidas = datos.horarios.rutas[rutaId] ?? [];
  const franjas = datos.horarios.franjas;
  $('num-franjas').textContent = `${franjas.length} franjas horarias`;
  const ahoraMin = new Date().getHours() * 60 + new Date().getMinutes();
  // Próxima salida del día (primera hora de cada salida, en orden).
  const primerasHoras = salidas.map((s) => Object.values(s.horas).sort()[0]).sort();
  const proxima = primerasHoras.find((hh) => aMinutos(hh) >= ahoraMin) ?? null;

  $('lista-franjas').replaceChildren(...franjas.map((franja) => {
    const enCurso = ahoraMin >= aMinutos(franja.desde) && ahoraMin <= aMinutos(franja.hasta);
    const deFranja = salidas.filter((s) => s.franja === franja.numero);
    const cabeza = h('div', { class: 'franja__cabeza' },
      h('strong', {}, `${franja.desde} – ${franja.hasta}`),
      enCurso ? h('span', { class: 'insignia' }, 'En curso') : h('span', { class: 'tenue' }, `Franja ${franja.numero}`));
    let cuerpo;
    if (deFranja.length === 0) {
      cuerpo = h('p', { class: 'tenue' }, 'Sin servicio programado');
    } else if (deFranja.every((s) => Object.keys(s.horas).length === 1)) {
      const horas = deFranja.map((s) => Object.values(s.horas)[0]).sort();
      cuerpo = h('div', { class: 'salidas' }, ...horas.map((hh) => h('span', { class: `salida ${hh === proxima ? 'proxima' : ''}` }, hora12(hh))));
    } else {
      cuerpo = h('div', { class: 'salidas' }, ...deFranja.map((s) => h('p', { class: 'recorrido-horario' },
        Object.entries(s.horas).sort((a, b) => a[1].localeCompare(b[1])).map(([id, hh]) => `${nombreParadero(id)} ${hora12(hh)}`).join(' → '))));
    }
    return h('article', { class: `franja ${enCurso ? 'en-curso' : ''} ${deFranja.length === 0 ? 'sin-servicio' : ''}` }, cabeza, cuerpo);
  }));
}

// Cada 5 s: "actualizado hace X s" y los "hace X min" de las novedades.
setInterval(() => {
  if (!datos) return;
  pintarVivo();
  if (!$('t-novedades').hidden) pintarNovedades();
}, 5000);

iniciar();
