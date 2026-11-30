// Lee un CSV del registro (logs/registro-AAAA-MM-DD.csv) como una lista de objetos { columna: texto }.
import fs from 'node:fs';

/** Divide una línea CSV respetando los campos entre comillas. */
function campos(linea) {
  const salida = [];
  let actual = '';
  let entreComillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (entreComillas) {
      if (c === '"' && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else if (c === '"') entreComillas = false;
      else actual += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ',') {
      salida.push(actual);
      actual = '';
    } else actual += c;
  }
  salida.push(actual);
  return salida;
}

export function leerCsv(archivo) {
  const lineas = fs.readFileSync(archivo, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lineas.length === 0) return [];
  const encabezado = campos(lineas[0]);
  return lineas.slice(1).map((linea) => {
    const valores = campos(linea);
    return Object.fromEntries(encabezado.map((col, i) => [col, valores[i] ?? '']));
  });
}

/** Número de una celda, o null si está vacía o no es numérica. */
export const numero = (texto) => (texto === '' || texto === undefined ? null : (Number.isFinite(Number(texto)) ? Number(texto) : null));
