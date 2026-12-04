// Mapa vectorial con MapLibre GL y las teselas de OpenFreeMap (libres, sin clave de API).
// Se usa el estilo Positron, el más limpio, con los colores del mockup. No se dibujan rutas: solo
// los buses y, donde hace falta, el paradero.
import { LngLatBounds, Map as MapaGL, Marker, NavigationControl } from '/vendor/maplibre/maplibre-gl.mjs';
import { h, icono } from './util.js';

const URL_ESTILO = 'https://tiles.openfreemap.org/styles/positron';
// Colores del mockup: fondo gris verdoso, parques verdes, agua azul.
const COLORES = {
  background: { 'background-color': '#eef1ea' },
  park: { 'fill-color': '#d6e6c3' },
  landcover_wood: { 'fill-color': '#dae8cc' },
  landuse_residential: { 'fill-color': '#e9ece4' },
  building: { 'fill-color': '#e1e4db' },
  water: { 'fill-color': '#b9d5ec' },
  waterway: { 'line-color': '#a6c7e6' },
};
const OCULTAR = /shield|airport|boundary/; // escudos de vías, aeropuertos y límites: ruido para esta app

let estiloListo = null;
function estilo() {
  estiloListo ??= fetch(URL_ESTILO)
    .then((r) => {
      if (!r.ok) throw new Error(`El estilo del mapa respondió ${r.status}`);
      return r.json();
    })
    .then((json) => {
      json.layers = json.layers
        .filter((capa) => !OCULTAR.test(capa.id))
        .map((capa) => (COLORES[capa.id] ? { ...capa, paint: { ...capa.paint, ...COLORES[capa.id] } } : capa));
      return json;
    });
  return estiloListo.then((json) => structuredClone(json));
}

/** Crea el mapa centrado en los campus de la sede. */
export async function crearMapa(contenedor, { centro = [-75.581, 6.266], zoom = 13 } = {}) {
  const mapa = new MapaGL({
    container: contenedor,
    style: await estilo(),
    center: centro,
    zoom,
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
  });
  mapa.touchZoomRotate.disableRotation();
  mapa.addControl(new NavigationControl({ showCompass: false }), 'top-right');
  // La atribución queda plegada en el botón "i" para que no tape el mapa en el celular.
  mapa.once('load', () => contenedor.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
  return mapa;
}

/** Ajusta la vista para que se vean todos los puntos { lat, lng }. */
export function encuadrar(mapa, puntos, { padding = 60, maxZoom = 16, animar = false } = {}) {
  if (puntos.length === 0) return;
  if (puntos.length === 1) {
    mapa.easeTo({ center: [puntos[0].lng, puntos[0].lat], zoom: maxZoom, duration: animar ? 600 : 0 });
    return;
  }
  const limites = new LngLatBounds();
  for (const p of puntos) limites.extend([p.lng, p.lat]);
  mapa.fitBounds(limites, { padding, maxZoom, duration: animar ? 600 : 0 });
}

/** Pin oscuro con el nombre del paradero (como en el mockup). */
export function marcadorParadero(mapa, paradero, { etiqueta = true, chico = false } = {}) {
  const elemento = h('div', { class: `mk-paradero ${chico ? 'mk-paradero--chico' : ''}` },
    etiqueta ? h('span', { class: 'mk-etiqueta' }, paradero.nombre) : null,
    h('span', { class: 'mk-paradero__punto' }));
  return new Marker({ element: elemento, anchor: 'bottom', offset: [0, chico ? 6 : 9] })
    .setLngLat([paradero.lng, paradero.lat])
    .addTo(mapa);
}

/**
 * Todos los paraderos de una ruta, numerados en su orden y con su nombre. `marcar()` resalta el
 * siguiente (pin oscuro, como en el mockup), el actual y atenúa los que ya pasaron.
 */
export function crearCapaParaderos(mapa, paraderos, { alHacerClic = null, numerar = true, claseDe = null } = {}) {
  const elementos = new Map(); // id → elemento
  paraderos.forEach((p, i) => {
    const elemento = h('div', { class: `mk-parada ${numerar ? '' : 'mk-parada--simple'} ${claseDe?.(p) ?? ''}`, title: p.nombre },
      h('span', { class: 'mk-etiqueta' }, p.nombre),
      h('span', { class: 'mk-parada__punto' }, numerar ? String(i + 1) : ''));
    if (alHacerClic) elemento.addEventListener('click', () => alHacerClic(p.id));
    new Marker({ element: elemento, anchor: 'bottom', offset: [0, 12] }).setLngLat([p.lng, p.lat]).addTo(mapa);
    elementos.set(p.id, elemento);
  });
  return {
    /** estados: { [paraderoId]: 'siguiente' | 'aqui' | 'pasado' | 'atenuado' }; los que falten quedan normales. */
    marcar(estados = {}) {
      // classList, no className: MapLibre pone sus propias clases (maplibregl-marker) en el elemento.
      for (const [id, elemento] of elementos) {
        elemento.classList.remove('siguiente', 'aqui', 'pasado', 'atenuado');
        if (estados[id]) elemento.classList.add(estados[id]);
      }
    },
    /** Muestra u oculta todos los paraderos de la capa (al cambiar de ruta). */
    mostrar(visible) {
      for (const elemento of elementos.values()) elemento.style.display = visible ? '' : 'none';
    },
  };
}

/**
 * Un marcador por bus: círculo verde (en ruta), amarillo (detenido) o gris (sin señal), con una
 * etiqueta opcional encima ("Bus 04 · 3 min").
 */
const ESTADOS_BUS = ['en-ruta', 'detenido', 'sin-senal', 'esperando-gps'];

export function crearCapaBuses(mapa, { etiquetaDe = null, alHacerClic = null, clase = '' } = {}) {
  const marcadores = new Map(); // busId → { marcador, elemento, etiqueta }
  return {
    actualizar(buses) {
      const vigentes = new Set();
      for (const bus of buses) {
        if (bus.lat === null || bus.lng === null) continue;
        vigentes.add(bus.busId);
        let entrada = marcadores.get(bus.busId);
        if (!entrada) {
          const etiqueta = h('span', { class: 'mk-etiqueta' });
          const elemento = h('div', { class: `mk-bus ${clase}` }, etiqueta, h('span', { class: 'mk-bus__circulo' }, icono('bus-front')));
          if (alHacerClic) elemento.addEventListener('click', () => alHacerClic(bus.busId));
          const marcador = new Marker({ element: elemento, anchor: 'bottom', offset: [0, 19] }).setLngLat([bus.lng, bus.lat]).addTo(mapa);
          entrada = { marcador, elemento, etiqueta };
          marcadores.set(bus.busId, entrada);
        } else {
          entrada.marcador.setLngLat([bus.lng, bus.lat]);
        }
        entrada.elemento.classList.remove(...ESTADOS_BUS);
        entrada.elemento.classList.add(bus.estado);
        const texto = etiquetaDe ? etiquetaDe(bus) : null;
        entrada.etiqueta.hidden = !texto;
        entrada.etiqueta.textContent = texto ?? '';
      }
      for (const [busId, { marcador }] of marcadores) {
        if (!vigentes.has(busId)) {
          marcador.remove();
          marcadores.delete(busId);
        }
      }
    },
    puntos: () => [...marcadores.values()].map(({ marcador }) => {
      const { lng, lat } = marcador.getLngLat();
      return { lat, lng };
    }),
  };
}
