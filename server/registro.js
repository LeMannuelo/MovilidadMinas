// Registro histórico en CSV (en el diseño, Cloud Firestore). Un archivo por día en LOG_DIR.
// Una sola tabla con una columna `tipo`; cada tipo de fila llena solo las columnas que le aplican.
// Las horas van en ISO 8601 con la zona horaria local, por ejemplo 2026-11-22T17:30:05.123-05:00.
import fs from 'node:fs';
import path from 'node:path';

export const COLUMNAS = [
  't_servidor', // hora de llegada (o de generación) en el reloj del servidor
  'tipo', // posicion | conteo | novedad | novedad-superada | paradero | ocupacion | recorrido | reloj | conexion | servidor
  'detalle', // sube/baja, tipo de novedad, entrada/salida, inicio/fin/reanudacion...
  'bus_id',
  'ruta_id',
  'lat',
  'lng',
  'precision_m', // precisión que reporta el GPS
  'velocidad_kmh', // velocidad que reporta el GPS (vacía si el navegador no la da)
  'ocupacion',
  'paradero_id',
  't_envio', // hora de envío según el reloj del celular, sin corregir
  'desfase_ms', // reloj del servidor − reloj del celular, estimado con ping de ida y vuelta
  'latencia_ms', // t_servidor − (t_envio + desfase_ms)
  'edad_fix_ms', // t_envio − hora del fix GPS: antigüedad de la posición al enviarla
  'rtt_ms', // tiempo de ida y vuelta del ping de reloj
  'retraso_estimado', // novedad: retraso que estima el conductor (menos-5, 5-15, mas-15)
];

const COLUMNAS_DE_HORA = new Set(['t_servidor', 't_envio']);

/** Fecha y hora local en ISO 8601 con desfase horario (toISOString() siempre da UTC). */
export function isoLocal(ms) {
  const fecha = new Date(ms);
  const minutos = -fecha.getTimezoneOffset();
  const signo = minutos >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(minutos) / 60)).padStart(2, '0');
  const mm = String(Math.abs(minutos) % 60).padStart(2, '0');
  return new Date(ms + minutos * 60000).toISOString().slice(0, 23) + `${signo}${hh}:${mm}`;
}

function celda(columna, valor) {
  if (valor === null || valor === undefined || valor === '') return '';
  if (COLUMNAS_DE_HORA.has(columna) && typeof valor === 'number') return isoLocal(valor);
  if (typeof valor === 'number') return Number.isFinite(valor) ? String(valor) : '';
  const texto = String(valor);
  return /[",\n\r]/.test(texto) ? `"${texto.replaceAll('"', '""')}"` : texto;
}

export function crearRegistro(dir) {
  fs.mkdirSync(dir, { recursive: true });
  let dia = null;
  let archivo = null;
  let descriptor = null;
  let errorAvisado = false;

  function abrirSiCambioElDia(t) {
    const hoy = isoLocal(t).slice(0, 10);
    if (hoy === dia) return;
    if (descriptor !== null) fs.closeSync(descriptor);
    dia = hoy;
    archivo = path.join(dir, `registro-${hoy}.csv`);
    const nuevo = !fs.existsSync(archivo) || fs.statSync(archivo).size === 0;
    // 'a' = agregar al final, como open(archivo, 'a') en Python. El archivo queda abierto: así, si
    // alguien lo abre en Excel durante la demo, el servidor puede seguir escribiendo.
    descriptor = fs.openSync(archivo, 'a');
    if (nuevo) fs.writeSync(descriptor, COLUMNAS.join(',') + '\n');
  }

  return {
    /**
     * Escribe una fila. `fila` usa los nombres de COLUMNAS; t_servidor por defecto es ahora.
     * La escritura es síncrona: cada fila queda en el archivo aunque el proceso se cierre de golpe.
     */
    escribir(fila) {
      const t = fila.t_servidor ?? Date.now();
      try {
        abrirSiCambioElDia(t);
        fs.writeSync(descriptor, COLUMNAS.map((c) => celda(c, c === 't_servidor' ? t : fila[c])).join(',') + '\n');
        errorAvisado = false;
      } catch (error) {
        // Un error de disco no debe tumbar la demo: se avisa una vez y se sigue.
        if (!errorAvisado) console.error(`No se pudo escribir en ${archivo}: ${error.message}`);
        errorAvisado = true;
      }
    },
    archivoActual: () => archivo,
    cerrar() {
      if (descriptor !== null) fs.closeSync(descriptor);
      descriptor = null;
      dia = null;
    },
  };
}
