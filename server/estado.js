// Estado de la flota en memoria: el equivalente a la Realtime Database del diseño.
//
// Este módulo no escribe archivos ni usa sockets. Cada operación devuelve una lista de "eventos"
// (entró a un paradero, terminó un recorrido...) y index.js decide qué se registra en el CSV y qué se
// difunde. Así la lógica se puede probar sin levantar el servidor.
import { distanciaASegmentoM, distanciaM } from './geo.js';
import { calcularEtas, velocidadMedia } from './eta.js';
import { actualizarAncla, segundosQuieto } from './detencion.js';
import { crearHistorialNovedades } from './novedades.js';
import { SILLAS_POR_DEFECTO } from './datos.js';

// Paraderos por delante que se revisan en cada posición: tolera que el bus se salte dos sin detectarlos.
const PARADEROS_ADELANTE = 3;

export function crearFlota({ datos, config }) {
  const { rutas, buses: catalogoBuses } = datos;
  const flota = new Map(); // busId → bus
  const novedades = crearHistorialNovedades();
  // Margen para seguir contando el tiempo quieto entre una posición y la siguiente.
  const toleranciaMs = 1.5 * config.intervaloPosicionS * 1000;
  const quieto = (bus, ahora) => segundosQuieto(bus.ancla, bus.historial.at(-1), ahora, toleranciaMs);

  function nuevoBus({ busId, rutaId, ocupacion, socketId }, t) {
    const info = catalogoBuses.get(busId);
    return {
      busId,
      rutaId,
      nombre: info?.nombre ?? busId,
      sillas: info?.sillas ?? SILLAS_POR_DEFECTO,
      inicio: t,
      conectado: true,
      socketId: socketId ?? null,
      posicion: null, // última posición recibida (precisa o no)
      historial: [], // posiciones precisas recientes { lat, lng, t } para la velocidad media
      ocupacion,
      siguiente: 0, // índice del próximo paradero por alcanzar
      actual: null, // índice del paradero en cuya geocerca está el bus
      ancla: null, // punto donde el bus está quieto { lat, lng, desde }
      // Resumen del recorrido para la pantalla "Recorrido finalizado"
      subieron: 0,
      bajaron: 0,
      ocupacionMaxima: ocupacion,
      novedades: [],
      ultimoEstado: null,
    };
  }

  function cerrarRecorrido(bus, t, motivo) {
    flota.delete(bus.busId);
    return [{ tipo: 'recorrido', detalle: motivo, bus }];
  }

  /** Avanza el bus por la secuencia de paraderos de su ruta según la nueva posición. */
  function avanzar(bus, punto, anterior) {
    const paraderos = rutas.get(bus.rutaId).paraderos;
    const radio = config.geocercaM;
    const eventos = [];

    if (bus.actual !== null && distanciaM(punto, paraderos[bus.actual]) > radio) {
      eventos.push({ tipo: 'paradero', detalle: 'salida', paraderoId: paraderos[bus.actual].id, bus });
      bus.actual = null;
    }
    if (bus.actual !== null) return eventos;

    const limite = Math.min(paraderos.length, bus.siguiente + PARADEROS_ADELANTE);
    for (let i = bus.siguiente; i < limite; i++) {
      const dentro = distanciaM(punto, paraderos[i]) <= radio;
      // Un bus rápido puede atravesar la geocerca entre dos posiciones sin que ninguna caiga dentro.
      const atraveso = !dentro && anterior !== null && distanciaASegmentoM(paraderos[i], anterior, punto) <= radio;
      if (!dentro && !atraveso) continue;

      eventos.push({ tipo: 'paradero', detalle: 'entrada', paraderoId: paraderos[i].id, bus });
      bus.siguiente = i + 1;
      // Terminal de llegada: la ocupación vuelve a cero para que los errores no pasen al siguiente recorrido.
      if (i === paraderos.length - 1 && bus.ocupacion !== 0) {
        bus.ocupacion = 0;
        eventos.push({ tipo: 'ocupacion', detalle: 'reinicio-terminal', paraderoId: paraderos[i].id, bus });
      }
      if (dentro) {
        bus.actual = i;
        break;
      }
      eventos.push({ tipo: 'paradero', detalle: 'salida', paraderoId: paraderos[i].id, bus });
    }
    return eventos;
  }

  /**
   * Estados que ven las vistas: "en-ruta" o "detenido" (quieto fuera de un paradero más de DETENIDO_S).
   * Además hay dos técnicos: "esperando-gps" (aún sin posición) y "sin-senal" (dejaron de llegar).
   */
  function estadoDe(bus, ahora) {
    if (!bus.posicion) return 'esperando-gps';
    if (ahora - bus.posicion.t > config.sinSenalS * 1000) return 'sin-senal';
    if (bus.actual === null && quieto(bus, ahora) >= config.detenidoS) return 'detenido';
    return 'en-ruta';
  }

  /** Busca el bus; si no hay recorrido abierto (p. ej., el servidor se reinició), abre uno. */
  function busParaDatos({ busId, rutaId, socketId }, t) {
    const bus = flota.get(busId);
    if (bus && bus.rutaId === rutaId) return { bus, eventos: [] };
    if (!rutas.has(rutaId)) return { bus: bus ?? null, eventos: [] };
    return iniciarRecorrido({ busId, rutaId, reanudar: true, socketId }, t);
  }

  /**
   * Inicia un recorrido. Con `reanudar` (reconexión del conductor) se conserva el estado si el bus
   * ya existe en la misma ruta; si no existe (por ejemplo, el servidor se reinició) se crea con la
   * ocupación que trae el celular.
   */
  function iniciarRecorrido({ busId, rutaId, reanudar = false, ocupacion = 0, socketId = null }, t) {
    const eventos = [];
    const existente = flota.get(busId);
    if (reanudar && existente && existente.rutaId === rutaId) {
      existente.conectado = true;
      existente.socketId = socketId;
      eventos.push({ tipo: 'recorrido', detalle: 'reanudacion', bus: existente });
      return { bus: existente, eventos };
    }
    if (existente) eventos.push(...cerrarRecorrido(existente, t, 'reemplazo'));
    const inicial = reanudar ? Math.max(0, Math.floor(Number(ocupacion) || 0)) : 0;
    const bus = nuevoBus({ busId, rutaId, ocupacion: inicial, socketId }, t);
    flota.set(busId, bus);
    eventos.push({ tipo: 'recorrido', detalle: reanudar ? 'reanudacion' : 'inicio', bus });
    return { bus, eventos };
  }

  /** Resumen público de un bus: lo que reciben las vistas en el evento `flota`. */
  function resumen(bus, ahora) {
    const paraderos = rutas.get(bus.rutaId).paraderos;
    const estado = estadoDe(bus, ahora);
    bus.ultimoEstado = estado; // lo último que se difundió, para detectar cambios en revisar()
    const p = bus.posicion;
    const velocidad = p ? velocidadMedia(bus.historial, p.t, config.ventanaVelocidadS) : null;
    const referencia = bus.historial.at(-1) ?? null; // última posición precisa
    const novedad = bus.novedades.filter((n) => !n.superada).at(-1) ?? null; // la última que sigue activa
    return {
      busId: bus.busId,
      nombre: bus.nombre,
      rutaId: bus.rutaId,
      sillas: bus.sillas,
      ocupacion: bus.ocupacion,
      disponibles: Math.max(0, bus.sillas - bus.ocupacion),
      estado,
      conectado: bus.conectado,
      lat: p?.lat ?? null,
      lng: p?.lng ?? null,
      precision: p?.precision ?? null,
      tPosicion: p?.t ?? null,
      latenciaMs: p?.latencia ?? null,
      velocidadKmh: velocidad == null ? null : Math.round(velocidad * 36) / 10,
      actual: bus.actual !== null ? paraderos[bus.actual].id : null,
      siguiente: bus.siguiente < paraderos.length ? paraderos[bus.siguiente].id : null,
      etas: referencia
        ? calcularEtas({
          posicion: referencia,
          paraderos,
          siguiente: bus.siguiente,
          actual: bus.actual,
          velocidad: estado === 'sin-senal' ? null : velocidad,
        })
        : {},
      quietoDesde: estado === 'detenido' ? bus.ancla.desde : null,
      novedad: novedad ? { id: novedad.id, tipo: novedad.tipo, retraso: novedad.retraso, t: novedad.t } : null,
      inicio: bus.inicio,
    };
  }

  return {
    iniciarRecorrido,
    resumen,

    /** Cierra el recorrido y devuelve el resumen para la pantalla "Recorrido finalizado". */
    finalizarRecorrido(busId, t) {
      const bus = flota.get(busId);
      if (!bus) return { bus: null, eventos: [], resumenFinal: null };
      const resumenFinal = {
        rutaId: bus.rutaId,
        duracionS: Math.round((t - bus.inicio) / 1000),
        ocupacionMaxima: bus.ocupacionMaxima,
        sillas: bus.sillas,
        subieron: bus.subieron,
        bajaron: bus.bajaron,
        novedades: bus.novedades.map((n) => ({ tipo: n.tipo, retraso: n.retraso, t: n.t, superada: n.superada })),
      };
      return { bus, eventos: cerrarRecorrido(bus, t, 'fin'), resumenFinal };
    },

    /**
     * Registra una posición. `t` es la hora de llegada al servidor; `desfase` (reloj del servidor −
     * reloj del celular) corrige la hora de envío para calcular la latencia.
     */
    registrarPosicion(datos, { t, desfase = null, socketId = null }) {
      const { bus, eventos } = busParaDatos({ busId: datos.busId, rutaId: datos.rutaId, socketId }, t);
      bus.conectado = true;
      if (socketId) bus.socketId = socketId;

      const latencia = datos.tEnvio != null ? Math.round(t - (datos.tEnvio + (desfase ?? 0))) : null;
      const edadFix = datos.tEnvio != null && datos.tFix != null ? Math.round(datos.tEnvio - datos.tFix) : null;
      bus.posicion = {
        lat: datos.lat,
        lng: datos.lng,
        precision: datos.precision ?? null,
        velocidad: datos.velocidad ?? null,
        tEnvio: datos.tEnvio ?? null,
        tFix: datos.tFix ?? null,
        t,
        desfase,
        latencia,
        edadFix,
      };

      const precisa = datos.precision == null || datos.precision <= config.precisionMaximaM;
      if (precisa) {
        const punto = { lat: datos.lat, lng: datos.lng };
        const anterior = bus.historial.at(-1) ?? null;
        bus.historial.push({ ...punto, t });
        const limite = t - (config.ventanaVelocidadS + 30) * 1000;
        while (bus.historial.length > 2 && bus.historial[0].t < limite) bus.historial.shift();

        eventos.push(...avanzar(bus, punto, anterior));
        bus.ancla = actualizarAncla(bus.ancla, punto, t, config.radioDetencionM);
      }
      return { bus, eventos, precisa };
    },

    registrarConteo({ busId, rutaId, tipo }, { t, socketId = null }) {
      const { bus, eventos } = busParaDatos({ busId, rutaId: rutaId ?? flota.get(busId)?.rutaId, socketId }, t);
      if (!bus) return { bus: null, eventos };
      // La ocupación nunca baja de cero; puede pasar de las sillas si el conteo tiene errores.
      if (tipo === 'sube') {
        bus.ocupacion++;
        bus.subieron++;
        bus.ocupacionMaxima = Math.max(bus.ocupacionMaxima, bus.ocupacion);
      } else if (bus.ocupacion > 0) {
        bus.ocupacion--;
        bus.bajaron++;
      }
      return { bus, eventos };
    },

    /** Novedad reportada por el conductor; se le adjunta la última posición conocida del bus. */
    registrarNovedad({ busId, rutaId, tipo, retraso = null }, { t, socketId = null }) {
      const { bus, eventos } = busParaDatos({ busId, rutaId: rutaId ?? flota.get(busId)?.rutaId, socketId }, t);
      if (!bus) return { bus: null, eventos, novedad: null };
      const novedad = novedades.agregar({
        busId: bus.busId,
        nombre: bus.nombre,
        rutaId: bus.rutaId,
        tipo,
        retraso,
        t,
        lat: bus.posicion?.lat ?? null,
        lng: bus.posicion?.lng ?? null,
        superada: null, // hora en que el conductor marcó "Inconveniente superado"
      });
      bus.novedades.push(novedad);
      return { bus, eventos, novedad };
    },

    /**
     * "Inconveniente superado": marca como superadas todas las novedades activas del bus (es el mismo
     * objeto del historial, así que la lista general también queda al día).
     */
    superarNovedades({ busId }, { t }) {
      const bus = flota.get(busId);
      if (!bus) return { bus: null, superadas: [] };
      const superadas = bus.novedades.filter((n) => !n.superada);
      for (const n of superadas) n.superada = t;
      return { bus, superadas: superadas.map((n) => ({ ...n })) };
    },

    marcarDesconectado(socketId) {
      for (const bus of flota.values()) {
        if (bus.socketId === socketId && bus.conectado) {
          bus.conectado = false;
          return { bus, eventos: [{ tipo: 'conexion', detalle: 'desconectado', bus }] };
        }
      }
      return { bus: null, eventos: [] };
    },

    /**
     * Revisión periódica (cada segundo): retira buses abandonados y detecta cambios de estado que
     * dependen solo del paso del tiempo (pasar a "detenido" o a "sin señal").
     */
    revisar(ahora) {
      const eventos = [];
      const rutasCambiadas = new Set();
      for (const bus of [...flota.values()]) {
        const ultimoDato = bus.posicion?.t ?? bus.inicio;
        if (!bus.conectado && ahora - ultimoDato > config.retiroBusS * 1000) {
          eventos.push(...cerrarRecorrido(bus, ahora, 'retiro'));
          rutasCambiadas.add(bus.rutaId);
          continue;
        }
        if (estadoDe(bus, ahora) !== bus.ultimoEstado) rutasCambiadas.add(bus.rutaId);
      }
      return { eventos, rutasCambiadas };
    },

    resumenes(ahora, rutaId = null) {
      return [...flota.values()]
        .filter((bus) => rutaId === null || bus.rutaId === rutaId)
        .sort((a, b) => a.busId.localeCompare(b.busId))
        .map((bus) => resumen(bus, ahora));
    },

    obtener: (busId) => flota.get(busId) ?? null,
    novedades: () => novedades.lista(),
  };
}
