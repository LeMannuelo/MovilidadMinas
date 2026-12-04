// Pruebas del estado de la flota: paraderos, ocupación, estados, novedades y señal, sin servidor ni red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearFlota } from '../server/estado.js';

const ORIGEN = { lat: 6.274, lng: -75.5925 };
const M_POR_GRADO = 111195;
const norte = (m, este = 0) => ({
  lat: ORIGEN.lat + m / M_POR_GRADO,
  lng: ORIGEN.lng + este / (M_POR_GRADO * Math.cos((ORIGEN.lat * Math.PI) / 180)),
});

const CONFIG = {
  detenidoS: 20,
  intervaloPosicionS: 10,
  geocercaM: 40,
  radioDetencionM: 20,
  ventanaVelocidadS: 120,
  sinSenalS: 30,
  precisionMaximaM: 50,
  retiroBusS: 600,
};

// Ruta recta hacia el norte con paraderos a 0, 300 y 600 m.
function nuevaFlota(config = CONFIG) {
  const paraderos = [
    { id: 'p0', nombre: 'Terminal sur', ...norte(0) },
    { id: 'p1', nombre: 'Intermedio', ...norte(300) },
    { id: 'p2', nombre: 'Terminal norte', ...norte(600) },
  ];
  const datos = {
    rutas: new Map([['r1', { id: 'r1', nombre: 'Ruta 1', paraderos, trazado: null }]]),
    buses: new Map([['bus-01', { id: 'bus-01', nombre: 'Bus 01', sillas: 40 }]]),
  };
  return crearFlota({ datos, config });
}

const T0 = 1_700_000_000_000;
const posicion = (flota, metrosNorte, t, extra = {}) =>
  flota.registrarPosicion({ busId: 'bus-01', rutaId: 'r1', ...norte(metrosNorte), precision: 5, tEnvio: t, ...extra }, { t, desfase: 0 });
const tipos = (eventos) => eventos.map((e) => `${e.tipo}:${e.detalle}${e.paraderoId ? `:${e.paraderoId}` : ''}`);
const estado = (flota, t) => flota.resumen(flota.obtener('bus-01'), t).estado;

test('avanza por los paraderos, calcula el ETA y reinicia la ocupación en el terminal', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);

  assert.deepEqual(tipos(posicion(flota, 0, T0).eventos), ['paradero:entrada:p0']);
  for (let i = 0; i < 5; i++) flota.registrarConteo({ busId: 'bus-01', tipo: 'sube' }, { t: T0 + i });
  assert.equal(flota.obtener('bus-01').ocupacion, 5);

  // Sale a 5 m/s: 50 m cada 10 s.
  assert.deepEqual(tipos(posicion(flota, 50, T0 + 10_000).eventos), ['paradero:salida:p0']);
  posicion(flota, 100, T0 + 20_000);
  const resumen = flota.resumen(flota.obtener('bus-01'), T0 + 20_000);
  assert.equal(resumen.estado, 'en-ruta');
  assert.equal(resumen.siguiente, 'p1');
  assert.equal(resumen.etas.p0.estado, 'pasado');
  assert.ok(Math.abs(resumen.etas.p1.etaS - 40) <= 1, `ETA a p1 = ${resumen.etas.p1.etaS} s`); // 200 m a 5 m/s
  assert.ok(Math.abs(resumen.velocidadKmh - 18) <= 0.1);

  // Un salto de 250 a 350 m atraviesa la geocerca de p1 sin caer dentro.
  posicion(flota, 250, T0 + 50_000);
  assert.deepEqual(tipos(posicion(flota, 350, T0 + 70_000).eventos), ['paradero:entrada:p1', 'paradero:salida:p1']);

  flota.registrarConteo({ busId: 'bus-01', tipo: 'baja' }, { t: T0 + 71_000 });
  assert.equal(flota.obtener('bus-01').ocupacion, 4);

  // Al entrar al terminal de llegada, la ocupación vuelve a cero.
  posicion(flota, 500, T0 + 90_000);
  assert.deepEqual(tipos(posicion(flota, 590, T0 + 110_000).eventos), ['paradero:entrada:p2', 'ocupacion:reinicio-terminal:p2']);
  assert.equal(flota.obtener('bus-01').ocupacion, 0);
});

test('las bajadas no dejan la ocupación negativa ni cuentan como bajadas', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  flota.registrarConteo({ busId: 'bus-01', tipo: 'baja' }, { t: T0 });
  assert.equal(flota.obtener('bus-01').ocupacion, 0);
  assert.equal(flota.obtener('bus-01').bajaron, 0);
});

test('"detenido" tras DETENIDO_S quieto fuera de paradero; vuelve a "en ruta" al moverse', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 150, T0);
  posicion(flota, 154, T0 + 10_000); // ruido de GPS de unos metros: sigue quieto
  assert.equal(estado(flota, T0 + 19_999), 'en-ruta');
  assert.equal(estado(flota, T0 + 20_000), 'detenido');
  assert.equal(flota.resumen(flota.obtener('bus-01'), T0 + 20_000).quietoDesde, T0);
  // revisar() avisa el cambio de estado aunque no lleguen posiciones nuevas.
  assert.ok(flota.revisar(T0 + 21_000).rutasCambiadas.has('r1') === false); // ya se difundió con resumen()
  posicion(flota, 220, T0 + 30_000);
  assert.equal(estado(flota, T0 + 30_000), 'en-ruta');
});

test('revisar() detecta el paso a "detenido" que depende solo del tiempo', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 150, T0);
  posicion(flota, 152, T0 + 10_000);
  flota.resumen(flota.obtener('bus-01'), T0 + 10_000); // se difunde "en-ruta"
  assert.equal(flota.revisar(T0 + 15_000).rutasCambiadas.size, 0);
  assert.ok(flota.revisar(T0 + 20_000).rutasCambiadas.has('r1'));
});

test('quieto en un paradero no aparece como detenido', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  for (let i = 0; i <= 10; i++) posicion(flota, 300 + (i % 2) * 5, T0 + i * 10_000);
  const r = flota.resumen(flota.obtener('bus-01'), T0 + 100_000);
  assert.equal(r.estado, 'en-ruta');
  assert.equal(r.actual, 'p1');
});

test('si el celular deja de enviar en movimiento no aparece detenido: una posición no prueba que paró', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 100, T0);
  posicion(flota, 150, T0 + 10_000); // última posición antes de perder la conexión
  assert.equal(estado(flota, T0 + 35_000), 'en-ruta');
  assert.equal(estado(flota, T0 + 41_000), 'sin-senal');
});

test('quieto y luego sin datos: se cuenta solo hasta la última posición, sin extrapolar', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 150, T0);
  posicion(flota, 152, T0 + 10_000); // 10 s quieto comprobados; luego silencio
  assert.equal(estado(flota, T0 + 27_000), 'en-ruta');
});

test('las posiciones imprecisas se muestran pero no mueven el bus en la ruta', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  const r = posicion(flota, 300, T0, { precision: 120 });
  assert.equal(r.precisa, false);
  assert.equal(r.eventos.length, 0);
  assert.equal(flota.obtener('bus-01').siguiente, 0);
});

test('latencia corregida con el desfase de relojes', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  // El reloj del celular va 5 s atrasado: envió a las T0 − 5000 según su reloj, llegó a T0 + 300.
  const { bus } = flota.registrarPosicion(
    { busId: 'bus-01', rutaId: 'r1', ...norte(0), precision: 5, tEnvio: T0 - 5000, tFix: T0 - 6000 },
    { t: T0 + 300, desfase: 5000 },
  );
  assert.equal(bus.posicion.latencia, 300);
  assert.equal(bus.posicion.edadFix, 1000);
});

test('novedad del conductor: lleva la posición del bus y aparece en su resumen', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 150, T0);
  const { novedad } = flota.registrarNovedad({ busId: 'bus-01', rutaId: 'r1', tipo: 'cierre-vial', retraso: '5-15' }, { t: T0 + 1000 });
  assert.equal(novedad.tipo, 'cierre-vial');
  assert.equal(novedad.nombre, 'Bus 01');
  assert.ok(Math.abs(novedad.lat - norte(150).lat) < 1e-9);
  assert.deepEqual(flota.resumen(flota.obtener('bus-01'), T0 + 1000).novedad, { id: novedad.id, tipo: 'cierre-vial', retraso: '5-15', t: T0 + 1000 });
  assert.equal(flota.novedades()[0].id, novedad.id);
});

test('"inconveniente superado": cierra las novedades activas del bus y las marca en el historial', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  posicion(flota, 150, T0);
  flota.registrarNovedad({ busId: 'bus-01', tipo: 'cierre-vial', retraso: '5-15' }, { t: T0 + 1000 });
  flota.registrarNovedad({ busId: 'bus-01', tipo: 'otra' }, { t: T0 + 2000 });
  const { bus, superadas } = flota.superarNovedades({ busId: 'bus-01' }, { t: T0 + 60_000 });
  assert.equal(bus.busId, 'bus-01');
  assert.deepEqual(superadas.map((n) => [n.tipo, n.superada]), [['cierre-vial', T0 + 60_000], ['otra', T0 + 60_000]]);
  assert.equal(flota.resumen(flota.obtener('bus-01'), T0 + 60_000).novedad, null, 'el bus ya no muestra la novedad');
  assert.ok(flota.novedades().every((n) => n.superada === T0 + 60_000), 'quien se conecte después la ve superada');
  // Sin novedades activas no hay nada que superar; una novedad nueva vuelve a quedar activa.
  assert.equal(flota.superarNovedades({ busId: 'bus-01' }, { t: T0 + 61_000 }).superadas.length, 0);
  flota.registrarNovedad({ busId: 'bus-01', tipo: 'accidente' }, { t: T0 + 70_000 });
  assert.equal(flota.resumen(flota.obtener('bus-01'), T0 + 70_000).novedad.tipo, 'accidente');
  assert.equal(flota.superarNovedades({ busId: 'bus-99' }, { t: T0 }).bus, null);
});

test('resumen final del recorrido: duración, subieron, bajaron, ocupación máxima y novedades', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  for (const tipo of ['sube', 'sube', 'sube', 'baja', 'sube', 'baja', 'baja']) flota.registrarConteo({ busId: 'bus-01', tipo }, { t: T0 });
  flota.registrarNovedad({ busId: 'bus-01', tipo: 'accidente' }, { t: T0 + 5000 });
  const { resumenFinal, eventos } = flota.finalizarRecorrido('bus-01', T0 + 42 * 60_000);
  assert.deepEqual(resumenFinal, {
    rutaId: 'r1', duracionS: 42 * 60, ocupacionMaxima: 3, sillas: 40, subieron: 4, bajaron: 3,
    novedades: [{ tipo: 'accidente', retraso: null, t: T0 + 5000, superada: null }],
  });
  assert.deepEqual(tipos(eventos), ['recorrido:fin']);
  assert.equal(flota.obtener('bus-01'), null);
});

test('reanudar conserva el estado; un servidor reiniciado adopta la ocupación del celular', () => {
  const flota = nuevaFlota();
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1' }, T0);
  flota.registrarConteo({ busId: 'bus-01', tipo: 'sube' }, { t: T0 });
  flota.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1', reanudar: true, ocupacion: 9 }, T0 + 1000);
  assert.equal(flota.obtener('bus-01').ocupacion, 1);

  const otra = nuevaFlota();
  otra.iniciarRecorrido({ busId: 'bus-01', rutaId: 'r1', reanudar: true, ocupacion: 9 }, T0);
  assert.equal(otra.obtener('bus-01').ocupacion, 9);
});
