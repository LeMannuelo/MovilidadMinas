// Resume los criterios de éxito de la demo a partir del CSV del registro.
//   npm run resumen                                  archivo más reciente de logs/
//   npm run resumen -- logs/registro-2026-11-25.csv
//   npm run resumen -- --bus bus-01 --ultima-sesion  solo ese bus, desde el último arranque del servidor
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { leerCsv, numero } from './leer-csv.js';

const raiz = path.resolve(import.meta.dirname, '..');
const { values: op, positionals } = parseArgs({
  options: {
    bus: { type: 'string' },
    'ultima-sesion': { type: 'boolean', default: false },
  },
  allowPositionals: true,
});

function archivoMasReciente() {
  const dir = path.resolve(raiz, process.env.LOG_DIR || 'logs');
  const archivos = fs.existsSync(dir) ? fs.readdirSync(dir).filter((a) => /^registro-.*\.csv$/.test(a)).sort() : [];
  if (archivos.length === 0) {
    console.error(`No hay registros en ${dir}. Inicie el servidor y haga un recorrido primero.`);
    process.exit(1);
  }
  return path.join(dir, archivos[archivos.length - 1]);
}

const archivo = positionals[0] ? path.resolve(positionals[0]) : archivoMasReciente();
let filas = leerCsv(archivo);
if (op['ultima-sesion']) {
  const inicio = filas.findLastIndex((f) => f.tipo === 'servidor' && f.detalle === 'inicio');
  filas = filas.slice(Math.max(0, inicio));
}
if (op.bus) filas = filas.filter((f) => f.bus_id === op.bus);

function percentil(ordenados, p) {
  if (ordenados.length === 0) return null;
  return ordenados[Math.min(ordenados.length - 1, Math.ceil((p / 100) * ordenados.length) - 1)];
}

const ms = (x) => (x === null ? '—' : x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`);
const porcentaje = (a, b) => (b === 0 ? '—' : `${((100 * a) / b).toFixed(1)} %`);
const plural = (n, singular, varios) => `${n} ${n === 1 ? singular : varios}`;
const mostrarRuta = (p) => {
  const relativa = path.relative(process.cwd(), p);
  return relativa.startsWith('..') || path.isAbsolute(relativa) ? p : relativa;
};

/** Imprime un criterio: estadísticas de los valores y qué fracción cumple el límite. */
function criterio(titulo, valores, limiteMs, { minimoPorcentaje = 100, incluyeLimite = true } = {}) {
  console.log(`\n${titulo}`);
  if (valores.length === 0) {
    console.log('  Sin datos.');
    return;
  }
  const ordenados = [...valores].sort((a, b) => a - b);
  const cumplen = ordenados.filter((v) => (incluyeLimite ? v <= limiteMs : v < limiteMs)).length;
  const cumple = (100 * cumplen) / ordenados.length >= minimoPorcentaje;
  console.log(`  ${plural(ordenados.length, 'medición', 'mediciones')} · mediana ${ms(percentil(ordenados, 50))} · p95 ${ms(percentil(ordenados, 95))} · máx ${ms(ordenados[ordenados.length - 1])}`);
  console.log(`  ${incluyeLimite ? '≤' : '<'} ${ms(limiteMs)}: ${porcentaje(cumplen, ordenados.length)} (${cumplen} de ${ordenados.length})  ${cumple ? '✔ cumple' : '✘ no cumple'}${minimoPorcentaje < 100 ? ` (criterio: ≥ ${minimoPorcentaje} %)` : ''}`);
}

const posiciones = filas.filter((f) => f.tipo === 'posicion');
const conteos = filas.filter((f) => f.tipo === 'conteo');
const novedades = filas.filter((f) => f.tipo === 'novedad');
// Un solo "Inconveniente superado" puede cerrar varias novedades del bus (una fila por novedad): se mide una vez.
const superadas = [...new Map(filas.filter((f) => f.tipo === 'novedad-superada').map((f) => [`${f.bus_id}|${f.t_envio}`, f])).values()];
const sinDesfase = [...posiciones, ...conteos, ...novedades, ...superadas].filter((f) => f.desfase_ms === '').length;

console.log(`Archivo: ${mostrarRuta(archivo)}${op.bus ? ` · bus ${op.bus}` : ''}${op['ultima-sesion'] ? ' · última sesión' : ''}`);
console.log(`${plural(filas.length, 'fila', 'filas')}: ${plural(posiciones.length, 'posición', 'posiciones')}, ${plural(conteos.length, 'conteo', 'conteos')}, ${plural(novedades.length, 'novedad', 'novedades')}, ${plural(superadas.length, 'inconveniente superado', 'inconvenientes superados')}`);

criterio(
  'Posición en el tablero (RF-1): envío del celular → servidor, ≤ 15 s',
  posiciones.map((f) => numero(f.latencia_ms)).filter((x) => x !== null),
  15000,
  { minimoPorcentaje: 95 },
);
criterio(
  '  …contando desde que el GPS tomó la posición (latencia + edad del fix)',
  posiciones.map((f) => (numero(f.latencia_ms) ?? NaN) + (numero(f.edad_fix_ms) ?? NaN)).filter(Number.isFinite),
  15000,
  { minimoPorcentaje: 95 },
);
criterio(
  'Ocupación: botón Sube/Baja → servidor, < 2 s',
  conteos.map((f) => numero(f.latencia_ms)).filter((x) => x !== null),
  2000,
  { incluyeLimite: false },
);
criterio(
  'Novedad: "Enviar reporte" o "Inconveniente superado" → servidor, < 2 s',
  [...novedades, ...superadas].map((f) => numero(f.latencia_ms)).filter((x) => x !== null),
  2000,
  { incluyeLimite: false },
);

const relojes = new Map();
for (const f of filas) if (f.tipo === 'reloj' && f.bus_id) relojes.set(f.bus_id, f);
if (relojes.size > 0) {
  console.log('\nÚltimo desfase de reloj estimado (servidor − celular)');
  for (const [bus, f] of relojes) console.log(`  ${bus}: ${f.desfase_ms} ms (ida y vuelta ${f.rtt_ms} ms)`);
}
if (sinDesfase > 0) console.log(`\nNota: ${sinDesfase} mediciones sin desfase estimado (latencia sin corregir).`);
console.log('\nLas cifras miden hasta la llegada al servidor; la difusión a las vistas suma un tramo de red que no queda en el CSV.');
