// Cálculos geográficos. Los puntos son objetos { lat, lng } en grados.

const RADIO_TIERRA_M = 6371008.8;
const rad = (grados) => (grados * Math.PI) / 180;

/** Distancia en metros entre dos puntos (fórmula de haversine). */
export function distanciaM(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RADIO_TIERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** ¿Está `punto` dentro del círculo de radio `radioM` alrededor de `centro`? */
export function dentroDeGeocerca(punto, centro, radioM) {
  return distanciaM(punto, centro) <= radioM;
}

/**
 * Proyección del punto p sobre el segmento a–b: distancia en metros al punto más cercano del segmento
 * y fracción (0 = a, 1 = b) donde cae. Usa una proyección plana local, cuyo error es despreciable a la
 * escala de unos cientos de metros.
 */
export function proyeccionEnSegmento(p, a, b) {
  const mPorGradoLat = (RADIO_TIERRA_M * Math.PI) / 180;
  const mPorGradoLng = mPorGradoLat * Math.cos(rad(p.lat));
  const ax = (a.lng - p.lng) * mPorGradoLng;
  const ay = (a.lat - p.lat) * mPorGradoLat;
  const dx = (b.lng - a.lng) * mPorGradoLng;
  const dy = (b.lat - a.lat) * mPorGradoLat;
  const largo2 = dx * dx + dy * dy;
  const fraccion = largo2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / largo2));
  return { distancia: Math.hypot(ax + fraccion * dx, ay + fraccion * dy), fraccion };
}

/**
 * Distancia en metros del punto p al segmento a–b. Sirve para saber si el bus atravesó una geocerca
 * entre dos posiciones consecutivas aunque ninguna de las dos haya caído dentro.
 */
export const distanciaASegmentoM = (p, a, b) => proyeccionEnSegmento(p, a, b).distancia;

/** Distancias acumuladas a lo largo de una polilínea: [0, d01, d01+d12, ...]. */
export function acumuladas(puntos) {
  const salida = [0];
  for (let i = 1; i < puntos.length; i++) salida.push(salida[i - 1] + distanciaM(puntos[i - 1], puntos[i]));
  return salida;
}

/** Punto de la polilínea a `s` metros del inicio (interpolación lineal). */
export function puntoA(puntos, acum, s) {
  if (s <= 0) return { ...puntos[0] };
  const total = acum[acum.length - 1];
  if (s >= total) return { ...puntos[puntos.length - 1] };
  let i = 1;
  while (acum[i] < s) i++;
  const f = (s - acum[i - 1]) / (acum[i] - acum[i - 1] || 1);
  return {
    lat: puntos[i - 1].lat + f * (puntos[i].lat - puntos[i - 1].lat),
    lng: puntos[i - 1].lng + f * (puntos[i].lng - puntos[i - 1].lng),
  };
}

/**
 * Punto de la polilínea más cercano a `p`: su distancia y `s`, los metros desde el inicio hasta él.
 * Con `desde` se ignoran los segmentos anteriores a ese índice de punto.
 */
export function proyectar(puntos, acum, p, desde = 1) {
  let mejor = { distancia: Infinity, s: 0, indice: desde };
  for (let i = Math.max(1, desde); i < puntos.length; i++) {
    const { distancia, fraccion } = proyeccionEnSegmento(p, puntos[i - 1], puntos[i]);
    if (distancia < mejor.distancia) {
      mejor = { distancia, s: acum[i - 1] + fraccion * (acum[i] - acum[i - 1]), indice: i };
    }
  }
  return mejor;
}
