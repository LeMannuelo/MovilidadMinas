// Detección de buses detenidos (estado "detenido", en amarillo). No genera alertas: los imprevistos
// los reporta el conductor como novedades.
//
// El bus se considera quieto mientras sus posiciones caen dentro de un círculo de `radioDetencionM`
// alrededor del punto donde se quedó (el "ancla"). Comparar contra el ancla, y no contra la posición
// anterior, evita que el ruido del GPS, que mueve el punto unos metros cada vez, reinicie la cuenta.
import { distanciaM } from './geo.js';

/**
 * Devuelve el ancla que corresponde a una nueva posición: la misma si el bus sigue dentro del radio,
 * o una nueva (con `desde` = t) si se movió.
 */
export function actualizarAncla(ancla, posicion, t, radioM) {
  if (ancla && distanciaM(ancla, posicion) <= radioM) return ancla;
  return { lat: posicion.lat, lng: posicion.lng, desde: t };
}

/**
 * Segundos que el bus lleva quieto según la evidencia disponible.
 * - Hacen falta al menos dos posiciones en el ancla: con una sola no se sabe si el bus paró o si el
 *   celular dejó de enviar (por ejemplo, perdió la conexión en movimiento).
 * - Mientras las posiciones sigan llegando (la última tiene menos de `toleranciaMs`), se cuenta hasta
 *   `ahora`. Si dejan de llegar, solo se cuenta hasta la última posición: no se extrapola.
 */
export function segundosQuieto(ancla, ultimaMuestra, ahora, toleranciaMs) {
  if (!ancla || !ultimaMuestra || ultimaMuestra.t <= ancla.desde) return 0;
  const hasta = ahora - ultimaMuestra.t <= toleranciaMs ? ahora : ultimaMuestra.t;
  return Math.max(0, (hasta - ancla.desde) / 1000);
}
