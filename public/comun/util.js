// Utilidades compartidas por las vistas (módulo ES: se importa con `import { ... } from '/comun/util.js'`).

/** Configuración del servidor y datos de referencia (rutas, paraderos, buses, horarios, novedades). */
export async function cargarDatos() {
  const pedir = async (url) => {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${url} respondió ${r.status}`);
    return r.json();
  };
  const [config, datos] = await Promise.all([pedir('/api/config'), pedir('/api/datos')]);
  const rutas = new Map(datos.rutas.map((r) => [r.id, r]));
  return { ...datos, config, rutas };
}

/** Crea un elemento del DOM sin usar innerHTML (evita inyectar HTML con datos). */
export function h(etiqueta, atributos = {}, ...hijos) {
  const elemento = document.createElement(etiqueta);
  for (const [clave, valor] of Object.entries(atributos)) {
    if (valor === null || valor === undefined || valor === false) continue;
    if (clave === 'class') elemento.className = valor;
    else if (clave === 'style' && typeof valor === 'object') Object.assign(elemento.style, valor);
    else if (clave.startsWith('on')) elemento.addEventListener(clave.slice(2), valor);
    else elemento.setAttribute(clave, valor === true ? '' : valor);
  }
  elemento.append(...hijos.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return elemento;
}

/** Ícono de Lucide (node_modules/lucide-static) coloreado con el color del texto. */
export function icono(nombre, clase = '') {
  const span = h('span', { class: `ic ${clase}`, 'aria-hidden': 'true' });
  span.style.setProperty('--ic', `url(/vendor/iconos/${nombre}.svg)`);
  return span;
}

/** Reemplaza los <i data-ic="nombre"> del HTML por íconos. */
export function pintarIconos(raiz = document) {
  for (const i of raiz.querySelectorAll('i[data-ic]')) i.replaceWith(icono(i.dataset.ic, i.className));
}

// Las vistas solo distinguen "en ruta" y "detenido"; los otros dos son estados técnicos.
export const ESTADOS = {
  'en-ruta': 'En ruta',
  detenido: 'Detenido',
  'sin-senal': 'Sin señal',
  'esperando-gps': 'Iniciando',
};
export const chipEstado = (estado) => h('span', { class: `chip chip--${estado}` }, ESTADOS[estado] ?? estado);

export function formatearEta(segundos) {
  if (segundos === null || segundos === undefined) return '—';
  if (segundos < 45) return 'Llegando';
  return `${Math.max(1, Math.round(segundos / 60))} min`;
}

export function formatearDistancia(metros) {
  if (metros === null || metros === undefined) return '';
  return metros < 1000 ? `${Math.round(metros / 10) * 10} m` : `${(metros / 1000).toFixed(1).replace('.', ',')} km`;
}

export function formatearDuracion(segundos) {
  const s = Math.max(0, Math.round(segundos));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** 00:01:59 */
export function cronometro(segundos) {
  const s = Math.max(0, Math.floor(segundos));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/** 7:45 a. m. (formato del mockup) */
export const hora = (ms) => new Date(ms).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });

export function haceCuanto(ms, ahora = Date.now()) {
  const s = Math.max(0, Math.round((ahora - ms) / 1000));
  if (s < 60) return `Hace ${s} s`;
  if (s < 3600) return `Hace ${Math.floor(s / 60)} min`;
  return `Hace ${Math.floor(s / 3600)} h`;
}

/** Número del bus: "Bus 03" → "03". */
export const numeroBus = (bus) => bus.nombre?.match(/\d+/)?.[0] ?? bus.busId.slice(-2);

/** Iniciales para el avatar: "maria.lopez" → "ML". */
export function iniciales(usuario) {
  const partes = String(usuario ?? '').split(/[._\s-]+/).filter(Boolean);
  return (partes.length > 1 ? partes[0][0] + partes[1][0] : (partes[0] ?? '?').slice(0, 2)).toUpperCase();
}

// localStorage puede fallar (modo privado, almacenamiento bloqueado): solo guarda preferencias.
export function leerLocal(clave, porDefecto = null) {
  try {
    const texto = localStorage.getItem(clave);
    return texto === null ? porDefecto : JSON.parse(texto);
  } catch {
    return porDefecto;
  }
}
export function guardarLocal(clave, valor) {
  try {
    if (valor === null) localStorage.removeItem(clave);
    else localStorage.setItem(clave, JSON.stringify(valor));
  } catch {
    /* sin almacenamiento: no pasa nada */
  }
}

let temporizadorToast = null;
export function mostrarToast(texto, tipo = '') {
  document.querySelector('.toast')?.remove();
  clearTimeout(temporizadorToast);
  const toast = h('div', { class: `toast ${tipo ? `toast--${tipo}` : ''}`, role: 'status' }, texto);
  document.body.append(toast);
  temporizadorToast = setTimeout(() => toast.remove(), 5000);
}

/**
 * Hora del servidor sin depender del reloj del dispositivo: se toma la hora que trae el mensaje y se
 * le suma lo transcurrido localmente desde que llegó.
 */
export function crearReloj() {
  let tServidor = Date.now();
  let tLocal = Date.now();
  return {
    sincronizar(t) {
      tServidor = t;
      tLocal = Date.now();
    },
    ahora: () => tServidor + (Date.now() - tLocal),
  };
}

/** Novedades: icono y tono de color según el tipo (pantalla "Reportar novedad" del mockup). */
export const ESTILO_NOVEDAD = {
  'cierre-vial': { icono: 'construction', tono: 'ambar' },
  accidente: { icono: 'triangle-alert', tono: 'rojo' },
  'bus-varado': { icono: 'wrench', tono: 'ambar' },
  otra: { icono: 'circle-ellipsis', tono: 'verde' },
};
