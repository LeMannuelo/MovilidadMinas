// Tiempo estimado de llegada (RF-5): distancia al paradero / velocidad media de los últimos 2 minutos.
import { distanciaM } from './geo.js';

// Por debajo de esta velocidad media (≈ 1 km/h) el bus se trata como detenido y no se estima llegada.
export const VELOCIDAD_MINIMA_MS = 0.3;

/**
 * Velocidad media en m/s: distancia recorrida entre las muestras de la ventana dividida por el tiempo
 * entre la primera y la última. Devuelve null si hay menos de dos muestras o menos de 5 s de historia.
 * @param {{lat:number, lng:number, t:number}[]} historial muestras en orden de llegada (t en ms)
 */
export function velocidadMedia(historial, hasta, ventanaS) {
  const desde = hasta - ventanaS * 1000;
  const muestras = historial.filter((m) => m.t >= desde && m.t <= hasta);
  if (muestras.length < 2) return null;
  const segundos = (muestras[muestras.length - 1].t - muestras[0].t) / 1000;
  if (segundos < 5) return null;
  let metros = 0;
  for (let i = 1; i < muestras.length; i++) metros += distanciaM(muestras[i - 1], muestras[i]);
  return metros / segundos;
}

/**
 * Estado de cada paradero de la ruta respecto al bus.
 * La distancia a un paradero por delante es la del bus al siguiente paradero más los tramos entre
 * paraderos hasta llegar a él, así un paradero ya superado no aparece "cerca" en línea recta.
 *
 * @param {object} p
 * @param {{lat:number,lng:number}} p.posicion posición actual del bus
 * @param {{id:string,lat:number,lng:number}[]} p.paraderos paraderos de la ruta en orden
 * @param {number} p.siguiente índice del próximo paradero por alcanzar
 * @param {number|null} p.actual índice del paradero en cuya geocerca está el bus (o null)
 * @param {number|null} p.velocidad velocidad media en m/s
 * @returns {Record<string, {estado:'pasado'|'aqui'|'proximo', distanciaM?:number, etaS?:number|null}>}
 */
export function calcularEtas({ posicion, paraderos, siguiente, actual, velocidad }) {
  const etas = {};
  let distancia = null;
  for (let i = 0; i < paraderos.length; i++) {
    const { id } = paraderos[i];
    if (i === actual) {
      etas[id] = { estado: 'aqui', distanciaM: 0, etaS: 0 };
    } else if (i < siguiente) {
      etas[id] = { estado: 'pasado' };
    } else {
      distancia = distancia === null
        ? distanciaM(posicion, paraderos[i])
        : distancia + distanciaM(paraderos[i - 1], paraderos[i]);
      const etaS = velocidad != null && velocidad >= VELOCIDAD_MINIMA_MS ? Math.round(distancia / velocidad) : null;
      etas[id] = { estado: 'proximo', distanciaM: Math.round(distancia), etaS };
    }
  }
  return etas;
}
