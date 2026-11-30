// Carga y valida los datos de referencia: paraderos, rutas, trazados y buses (carpeta data/).
// Los errores de formato detienen el servidor con un mensaje claro; los problemas de diseño
// (geocercas que se traslapan, paraderos lejos del trazado) solo se advierten.
import fs from 'node:fs';
import path from 'node:path';
import { acumuladas, distanciaM, proyectar } from './geo.js';
import { RETRASOS, TIPOS_NOVEDAD } from './novedades.js';

export const SILLAS_POR_DEFECTO = 40;
const ID_VALIDO = /^[A-Za-z0-9_-]{1,40}$/;

function leerJson(archivo) {
  let texto;
  try {
    texto = fs.readFileSync(archivo, 'utf8');
  } catch (error) {
    throw new Error(`No se pudo leer ${archivo}: ${error.message}`);
  }
  try {
    return JSON.parse(texto);
  } catch (error) {
    throw new Error(`${archivo} no es JSON válido: ${error.message}`);
  }
}

const esCoordenada = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

export function cargarDatos(dirDatos, { geocercaM }) {
  const advertencias = [];
  const crudo = leerJson(path.join(dirDatos, 'rutas.json'));

  const paraderos = {};
  for (const [id, p] of Object.entries(crudo.paraderos ?? {})) {
    if (!ID_VALIDO.test(id)) throw new Error(`rutas.json: id de paradero inválido "${id}" (use letras, números, - o _)`);
    if (!esCoordenada(p.lat, p.lng)) throw new Error(`rutas.json: el paradero "${id}" no tiene lat/lng numéricas válidas`);
    paraderos[id] = { id, nombre: String(p.nombre ?? id), lat: p.lat, lng: p.lng };
  }

  const rutas = new Map();
  for (const r of crudo.rutas ?? []) {
    if (!ID_VALIDO.test(r.id ?? '')) throw new Error(`rutas.json: id de ruta inválido "${r.id}"`);
    if (rutas.has(r.id)) throw new Error(`rutas.json: la ruta "${r.id}" está repetida`);
    if (!Array.isArray(r.paraderos) || r.paraderos.length < 2) {
      throw new Error(`rutas.json: la ruta "${r.id}" necesita al menos dos paraderos`);
    }
    const lista = r.paraderos.map((id) => {
      if (!paraderos[id]) throw new Error(`rutas.json: la ruta "${r.id}" usa el paradero "${id}", que no existe`);
      return paraderos[id];
    });
    for (let i = 0; i < lista.length; i++) {
      for (let j = i + 1; j < lista.length; j++) {
        const d = distanciaM(lista[i], lista[j]);
        if (d < 2 * geocercaM) {
          advertencias.push(`Ruta ${r.id}: las geocercas de "${lista[i].id}" y "${lista[j].id}" se traslapan (${Math.round(d)} m entre ellos)`);
        }
      }
    }
    const trazado = leerTrazado(path.join(dirDatos, 'trazados', `${r.id}.json`));
    if (trazado) {
      const puntos = trazado.map(([lat, lng]) => ({ lat, lng }));
      const acum = acumuladas(puntos);
      for (const p of lista) {
        const { distancia } = proyectar(puntos, acum, p);
        if (distancia > geocercaM) {
          advertencias.push(`Ruta ${r.id}: el paradero "${p.id}" queda a ${Math.round(distancia)} m del trazado; un bus que siga el trazado no entraría a su geocerca`);
        }
      }
    }
    rutas.set(r.id, {
      id: r.id,
      numero: String(r.numero ?? ''),
      nombre: String(r.nombre ?? r.id),
      grupo: String(r.grupo ?? 'Rutas'),
      descripcion: String(r.descripcion ?? ''),
      paraderos: lista,
      trazado,
    });
  }
  if (rutas.size === 0) throw new Error('rutas.json: no hay rutas definidas');

  const horarios = leerHorarios(path.join(dirDatos, 'horarios.json'), rutas, paraderos);

  const buses = new Map();
  for (const b of leerJson(path.join(dirDatos, 'buses.json')).buses ?? []) {
    if (!ID_VALIDO.test(b.id ?? '')) throw new Error(`buses.json: id de bus inválido "${b.id}"`);
    const sillas = Number.isInteger(b.sillas) && b.sillas > 0 ? b.sillas : SILLAS_POR_DEFECTO;
    buses.set(b.id, { id: b.id, nombre: String(b.nombre ?? b.id), sillas });
  }

  return { paraderos, rutas, buses, horarios, advertencias };
}

/**
 * Horarios programados (opcional): franjas y, por ruta, salidas con la hora en cada paradero.
 * Se validan las referencias para que un error de digitación no rompa la pestaña Horarios.
 */
function leerHorarios(archivo, rutas, paraderos) {
  if (!fs.existsSync(archivo)) return { franjas: [], rutas: {} };
  const crudo = leerJson(archivo);
  const hora = /^\d{2}:\d{2}$/;
  for (const [rutaId, salidas] of Object.entries(crudo.rutas ?? {})) {
    if (!rutas.has(rutaId)) throw new Error(`horarios.json: la ruta "${rutaId}" no existe en rutas.json`);
    for (const s of salidas) {
      for (const [paraderoId, h] of Object.entries(s.horas ?? {})) {
        if (!paraderos[paraderoId]) throw new Error(`horarios.json: "${rutaId}" usa el paradero "${paraderoId}", que no existe`);
        if (!hora.test(h)) throw new Error(`horarios.json: hora inválida "${h}" en la ruta "${rutaId}"`);
      }
    }
  }
  return { franjas: crudo.franjas ?? [], rutas: crudo.rutas ?? {} };
}

/** Trazado opcional de una ruta: lista de [lat, lng]. Devuelve null si el archivo no existe. */
function leerTrazado(archivo) {
  if (!fs.existsSync(archivo)) return null;
  const puntos = leerJson(archivo);
  const valido = Array.isArray(puntos) && puntos.length >= 2 &&
    puntos.every((p) => Array.isArray(p) && p.length === 2 && esCoordenada(p[0], p[1]));
  if (!valido) throw new Error(`${archivo}: debe ser una lista de al menos dos pares [lat, lng]`);
  return puntos;
}

/** Versión de los datos que se envía a las vistas y al simulador (GET /api/datos). */
export function datosPublicos({ paraderos, rutas, buses, horarios }) {
  return {
    paraderos,
    rutas: [...rutas.values()].map((r) => ({
      id: r.id,
      numero: r.numero,
      nombre: r.nombre,
      grupo: r.grupo,
      descripcion: r.descripcion,
      paraderos: r.paraderos.map((p) => p.id),
      trazado: r.trazado, // solo lo usa el simulador: el mapa no dibuja rutas
    })),
    buses: [...buses.values()],
    horarios,
    tiposNovedad: TIPOS_NOVEDAD,
    retrasos: RETRASOS,
  };
}
