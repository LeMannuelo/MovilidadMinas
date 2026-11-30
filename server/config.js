// Configuración por variables de entorno (en Python sería os.environ.get('PORT', 3000)).
// `npm start` y `npm run dev` también las leen de un archivo .env opcional (--env-file-if-exists).
import path from 'node:path';

const raiz = path.resolve(import.meta.dirname, '..');

function numero(nombre, porDefecto) {
  const texto = process.env[nombre];
  if (texto === undefined || texto.trim() === '') return porDefecto;
  const valor = Number(texto);
  if (!Number.isFinite(valor) || valor < 0) {
    throw new Error(`La variable ${nombre} debe ser un número mayor o igual a 0 (llegó "${texto}")`);
  }
  return valor;
}

export function leerConfig() {
  return Object.freeze({
    puerto: numero('PORT', 3000),
    // Las rutas relativas se toman desde la raíz del proyecto, no desde donde se ejecute el comando.
    dirRegistro: path.resolve(raiz, process.env.LOG_DIR || 'logs'),
    dirDatos: path.resolve(raiz, process.env.DATA_DIR || 'data'),
    // Segundos quieto fuera de un paradero para mostrar el bus como "detenido" (amarillo).
    detenidoS: numero('DETENIDO_S', 20),
    // Cada cuánto envía su posición el celular del conductor (RF-1).
    intervaloPosicionS: numero('INTERVALO_POSICION_S', 10),
    // Radio de la geocerca de cada paradero.
    geocercaM: numero('GEOCERCA_M', 40),
    // Si el bus se mueve menos que esto entre posiciones, se considera quieto (absorbe el ruido del GPS).
    radioDetencionM: numero('RADIO_DETENCION_M', 20),
    // Ventana para la velocidad media del ETA.
    ventanaVelocidadS: numero('VENTANA_VELOCIDAD_S', 120),
    // Sin posiciones durante este tiempo, el bus aparece "sin señal".
    sinSenalS: numero('SIN_SENAL_S', 30),
    // Las posiciones con precisión peor que esta se muestran pero no entran en los cálculos.
    precisionMaximaM: numero('PRECISION_MAXIMA_M', 50),
    // Un bus desconectado y sin datos durante este tiempo se retira del tablero.
    retiroBusS: numero('RETIRO_BUS_S', 600),
    // URL pública para los QR cuando el tablero se abre desde localhost (opcional).
    urlPublica: process.env.URL_PUBLICA?.trim() || null,
  });
}
