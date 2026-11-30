// Pruebas de los cálculos geográficos y del ETA. node --test es el equivalente a pytest/unittest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acumuladas, dentroDeGeocerca, distanciaASegmentoM, distanciaM, proyectar, puntoA } from '../server/geo.js';
import { calcularEtas, velocidadMedia } from '../server/eta.js';

// Puntos a cierta distancia al norte/este de un origen en el campus (1° de latitud ≈ 111 195 m).
const ORIGEN = { lat: 6.274, lng: -75.5925 };
const M_POR_GRADO = 111195;
const desplazar = (norte, este = 0) => ({
  lat: ORIGEN.lat + norte / M_POR_GRADO,
  lng: ORIGEN.lng + este / (M_POR_GRADO * Math.cos((ORIGEN.lat * Math.PI) / 180)),
});
const cerca = (real, esperado, tolerancia) => assert.ok(Math.abs(real - esperado) <= tolerancia, `${real} no está a ±${tolerancia} de ${esperado}`);

test('haversine: distancias conocidas', () => {
  cerca(distanciaM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 111195, 5);
  cerca(distanciaM(ORIGEN, desplazar(100)), 100, 0.2);
  cerca(distanciaM(ORIGEN, desplazar(30, 40)), 50, 0.2);
});

test('geocerca de 40 m', () => {
  assert.equal(dentroDeGeocerca(desplazar(39), ORIGEN, 40), true);
  assert.equal(dentroDeGeocerca(desplazar(41), ORIGEN, 40), false);
});

test('distancia a un segmento: detecta el paso por una geocerca entre dos posiciones', () => {
  const a = desplazar(-100, 10);
  const b = desplazar(100, 10);
  cerca(distanciaASegmentoM(ORIGEN, a, b), 10, 0.2); // pasa a 10 m del paradero
  cerca(distanciaASegmentoM(ORIGEN, desplazar(50), desplazar(150)), 50, 0.2); // el extremo más cercano
});

test('polilínea: punto a cierta distancia y proyección', () => {
  const linea = [desplazar(0), desplazar(100), desplazar(100, 100)];
  const acum = acumuladas(linea);
  cerca(acum[2], 200, 0.5);
  cerca(distanciaM(puntoA(linea, acum, 150), desplazar(100, 50)), 0, 0.5);
  const { s, distancia } = proyectar(linea, acum, desplazar(110, 60));
  cerca(s, 160, 0.5);
  cerca(distancia, 10, 0.2);
});

test('velocidad media de los últimos 2 minutos', () => {
  const t0 = 1_000_000;
  const historial = [0, 1, 2, 3, 4].map((i) => ({ ...desplazar(i * 50), t: t0 + i * 10_000 })); // 5 m/s
  cerca(velocidadMedia(historial, t0 + 40_000, 120), 5, 0.01);
  // Solo cuenta la ventana: con 15 s de ventana quedan las dos últimas muestras.
  cerca(velocidadMedia(historial, t0 + 40_000, 15), 5, 0.01);
  assert.equal(velocidadMedia(historial.slice(0, 1), t0, 120), null);
});

test('ETA: suma los tramos entre paraderos y marca los ya pasados', () => {
  const paraderos = [
    { id: 'p0', ...desplazar(0) },
    { id: 'p1', ...desplazar(200) },
    { id: 'p2', ...desplazar(400) },
  ];
  const etas = calcularEtas({ posicion: desplazar(100), paraderos, siguiente: 1, actual: null, velocidad: 5 });
  assert.equal(etas.p0.estado, 'pasado');
  assert.equal(etas.p1.estado, 'proximo');
  cerca(etas.p1.distanciaM, 100, 1);
  cerca(etas.p1.etaS, 20, 1);
  cerca(etas.p2.distanciaM, 300, 1);
  cerca(etas.p2.etaS, 60, 1);

  const enParadero = calcularEtas({ posicion: desplazar(200), paraderos, siguiente: 2, actual: 1, velocidad: 5 });
  assert.deepEqual(enParadero.p1, { estado: 'aqui', distanciaM: 0, etaS: 0 });

  const quieto = calcularEtas({ posicion: desplazar(100), paraderos, siguiente: 1, actual: null, velocidad: 0.1 });
  assert.equal(quieto.p1.etaS, null); // detenido: no se estima llegada
});
