// Comprobación de los casos del laboratorio: GET /__verify/<caso>.
//
// Un caso no mira el código de un workflow ni sus palabras: mira lo que ha
// quedado en la base. Compara los efectos (pedidos, líneas, aprobaciones,
// avisos, incidencias y consultas) con lo que esperan fixtures/verificaciones.json.
//
// Cada caso recibe por consulta el identificador de evento con el que se ha
// ejecutado el workflow, así la misma comprobación vale para varias rondas.

import { compararVerificacion } from './reglas.js';

async function obtenerPedido(repositorio, eventId) {
  return eventId ? repositorio.obtenerPedidoPorEventId(eventId) : null;
}

// Los retos que calculan un resultado lo guardan como aviso, con el resultado en
// JSON en el cuerpo. Se compara el último aviso de ese eventId, campo a campo.
async function resultadoDelAviso(repositorio, eventId) {
  const avisos = eventId ? await repositorio.listarAvisos({ eventId }) : [];
  if (avisos.length === 0) return { avisoRegistrado: false };
  const ultimo = avisos.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));
  try {
    return { avisoRegistrado: true, ...JSON.parse(ultimo.cuerpo) };
  } catch {
    return { avisoRegistrado: true, cuerpoEsJson: false };
  }
}

export async function construirObtenido(repositorio, caso, parametros) {
  const eventId = parametros.eventId ?? null;
  const prefijo = parametros.prefijo ?? null;

  switch (caso) {
    case 'pedido-registrado': {
      const pedido = await obtenerPedido(repositorio, eventId);
      return {
        existe: pedido !== null,
        tienda: pedido?.tienda ?? null,
        canal: pedido?.canal ?? null,
        estado: pedido?.estado ?? null,
        importeTotal: pedido ? Number(pedido.importeTotal) : null,
        numeroLineas: pedido?.lineas?.length ?? 0,
      };
    }
    case 'pedido-sin-duplicar': {
      const pedido = await obtenerPedido(repositorio, eventId);
      return {
        numeroPedidos: eventId ? (pedido ? 1 : 0) : await repositorio.contarPedidosPorPrefijo(prefijo ?? ''),
        numeroLineas: pedido?.lineas?.length ?? 0,
        lineasRepetidas: pedido ? pedido.lineas.length !== new Set(pedido.lineas.map((l) => l.referencia)).size : false,
      };
    }
    case 'pedido-rechazado':
      return {
        numeroPedidos: eventId ? (await obtenerPedido(repositorio, eventId) ? 1 : 0) : 0,
      };
    case 'lote-procesado': {
      const incidencias = await repositorio.listarIncidencias({});
      return {
        numeroPedidos: await repositorio.contarPedidosPorPrefijo(prefijo ?? ''),
        numeroIncidencias: prefijo
          ? incidencias.filter((incidencia) => (incidencia.eventId ?? '').startsWith(prefijo)).length
          : incidencias.length,
        importeTotal: await repositorio.importeTotalPorPrefijo(prefijo ?? ''),
      };
    }
    case 'aprobacion-resuelta': {
      const pedido = await obtenerPedido(repositorio, eventId);
      const aprobacion = pedido ? await repositorio.obtenerAprobacionPorPedido(eventId) : null;
      return {
        estadoPedido: pedido?.estado ?? null,
        estadoAprobacion: aprobacion?.estado ?? null,
        decisor: aprobacion?.decisor ?? null,
        importe: aprobacion ? Number(aprobacion.importe) : null,
      };
    }
    case 'incidencia-registrada':
    case 'incidencia-registrada-pipeline': {
      const incidencias = await repositorio.listarIncidencias({});
      const propias = prefijo
        ? incidencias.filter((incidencia) => (incidencia.eventId ?? '').startsWith(prefijo))
        : incidencias;
      return {
        numeroIncidencias: propias.length,
        workflow: propias[0]?.workflow ?? null,
        codigo: propias[0]?.codigo ?? null,
      };
    }
    case 'aviso-registrado': {
      const avisos = await repositorio.listarAvisos(eventId ? { eventId } : {});
      return {
        numeroAvisos: avisos.length,
        canal: avisos[0]?.canal ?? null,
        destinatario: avisos[0]?.destinatario ?? null,
        asuntoEmpiezaPor: avisos[0] ? avisos[0].asunto.startsWith(parametros.asuntoPrefijo ?? '') : false,
      };
    }
    case 'resumen-pedidos':
    case 'lead-registrado':
      return resultadoDelAviso(repositorio, eventId);
    case 'consulta-triada': {
      const consultas = await repositorio.listarConsultasIa(eventId ? { eventId } : {});
      return {
        numeroConsultas: consultas.length,
        categoria: consultas[0]?.categoria ?? null,
        prioridad: consultas[0]?.prioridad ?? null,
        fuente: consultas[0]?.fuente ?? null,
      };
    }
    default:
      return null;
  }
}

// Devuelve { codigo, datos } listos para responder.
export async function verificarCaso({ repositorio, caso, parametros, esperados }) {
  const esperado = esperados[caso];
  if (!esperado) {
    return {
      codigo: 404,
      datos: { caso, ok: false, fallos: [`No hay ningún caso de verificación llamado «${caso}»`] },
    };
  }
  const obtenido = await construirObtenido(repositorio, caso, parametros);
  const { ok, fallos } = compararVerificacion(esperado, obtenido);
  return {
    codigo: ok ? 200 : 409,
    datos: { caso, ok, esperado, obtenido, fallos },
  };
}

export const CASOS_CONOCIDOS = [
  'pedido-registrado',
  'pedido-sin-duplicar',
  'pedido-rechazado',
  'lote-procesado',
  'aprobacion-resuelta',
  'incidencia-registrada',
  'incidencia-registrada-pipeline',
  'aviso-registrado',
  'consulta-triada',
  'resumen-pedidos',
  'lead-registrado',
];
