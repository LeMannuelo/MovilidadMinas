// Novedades que reporta el conductor (pantalla "Reportar novedad" del mockup): cierre vial, accidente,
// bus varado u otra, con un retraso estimado. Equivalen a las notificaciones de Cloud Messaging (RF-6).

export const TIPOS_NOVEDAD = {
  'cierre-vial': 'Cierre vial',
  accidente: 'Accidente',
  'bus-varado': 'Bus varado',
  otra: 'Otra novedad',
};

export const RETRASOS = {
  'menos-5': 'menos de 5 min',
  '5-15': '5 a 15 min',
  'mas-15': 'más de 15 min',
};

export const esNovedadValida = ({ tipo, retraso }) => tipo in TIPOS_NOVEDAD && (retraso == null || retraso in RETRASOS);

/** Historial en memoria, de la más reciente a la más antigua. */
export function crearHistorialNovedades(maximo = 100) {
  const lista = [];
  let consecutivo = 0;
  return {
    agregar(datos) {
      const novedad = { id: `N${++consecutivo}`, ...datos };
      lista.unshift(novedad);
      if (lista.length > maximo) lista.pop();
      return novedad;
    },
    lista: () => lista.map((n) => ({ ...n })),
  };
}
