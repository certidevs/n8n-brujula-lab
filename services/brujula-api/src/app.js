// Servicio web del laboratorio de Brújula.
//
// Expone catálogo, pedidos, aprobaciones, avisos, incidencias, el endpoint
// compatible con OpenAI en /v1, el servidor MCP de solo lectura en /mcp y las
// comprobaciones en /__verify/<caso>. No tiene dependencias salvo el driver de
// PostgreSQL, que entra por repositorio-pg.js.

import http from 'node:http';
import { chatCompletions, modoIa } from './ia.js';
import { atenderMcp } from './mcp.js';
import { importeTotal, normalizarPedido, huellaPedido, validarPedido, decidirEstado, validarDecision } from './reglas.js';
import { CASOS_CONOCIDOS, verificarCaso } from './verificacion.js';

const MAX_CUERPO_BYTES = 1024 * 512;

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    const trozos = [];
    let total = 0;
    req.on('data', (trozo) => {
      total += trozo.length;
      if (total > MAX_CUERPO_BYTES) {
        reject(Object.assign(new Error('El cuerpo de la petición supera 512 KB'), { codigo: 413 }));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => resolve(Buffer.concat(trozos).toString('utf8')));
    req.on('error', reject);
  });
}

function enviar(resp, codigo, datos) {
  const cuerpo = JSON.stringify(datos);
  resp.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(cuerpo) });
  resp.end(cuerpo);
}

function rutaDe(url) {
  const sinConsulta = url.split('?')[0];
  return sinConsulta.length > 1 ? sinConsulta.replace(/\/+$/, '') : sinConsulta;
}

function consultaDe(url) {
  return Object.fromEntries(new URL(url, 'http://laboratorio').searchParams);
}

export function crearApp({ repositorio, configuracion, casosIa, verificaciones }) {
  const { umbralAprobacion } = configuracion;

  async function altaPedido(cuerpo) {
    const pedido = normalizarPedido(cuerpo);
    const catalogo = { productos: await repositorio.mapaProductos(), tiendas: await repositorio.conjuntoTiendas() };
    const fallos = validarPedido(pedido, catalogo);
    if (fallos.length > 0) {
      return { codigo: 422, datos: { error: 'pedido_invalido', detalles: fallos } };
    }

    const importe = importeTotal(pedido.lineas);
    const existente = await repositorio.obtenerPedidoPorEventId(pedido.eventId);
    if (existente) {
      if (existente.huella !== huellaPedido(pedido)) {
        return {
          codigo: 409,
          datos: {
            error: 'eventId_en_conflicto',
            mensaje: `El eventId ${pedido.eventId} ya existe con otros datos`,
          },
        };
      }
      return { codigo: 200, datos: { duplicado: true, pedido: existente } };
    }

    const estado = decidirEstado(importe, umbralAprobacion);
    const resultado = await repositorio.crearPedido({
      ...pedido,
      importeTotal: importe,
      huella: huellaPedido(pedido),
      estado,
    });
    return { codigo: 201, datos: { duplicado: false, pedido: resultado.pedido, aprobacion: resultado.aprobacion } };
  }

  async function decidirAprobacion(aprobacionId, cuerpo) {
    const decision = validarDecision(cuerpo?.decision);
    if (!decision) {
      return { codigo: 400, datos: { error: 'decision_invalida', mensaje: 'Usa «aprobar» o «rechazar»' } };
    }
    const resultado = await repositorio.resolverAprobacion(
      aprobacionId, decision, String(cuerpo?.decisor ?? 'sin-decisor').trim(), cuerpo?.comentario ?? null);
    return responderDecision(resultado, decision);
  }

  // La decisión también se puede dar por el pedido: es la ruta que usan los
  // workflows, porque el eventId sí lo tienen delante.
  async function decidirAprobacionPorPedido(eventId, cuerpo) {
    const decision = validarDecision(cuerpo?.decision);
    if (!decision) {
      return { codigo: 400, datos: { error: 'decision_invalida', mensaje: 'Usa «aprobar» o «rechazar»' } };
    }
    const resultado = await repositorio.resolverAprobacionPorPedido(
      eventId, decision, String(cuerpo?.decisor ?? 'sin-decisor').trim(), cuerpo?.comentario ?? null);
    if (!resultado.aprobacion) {
      return { codigo: 404, datos: { error: 'pedido_sin_aprobacion', eventId } };
    }
    return responderDecision(resultado, decision);
  }

  function responderDecision(resultado, decision) {
    if (!resultado.aprobacion) {
      return { codigo: 404, datos: { error: 'aprobacion_no_encontrada' } };
    }
    if (resultado.sinCambiar && resultado.aprobacion.estado !== decision) {
      return {
        codigo: 409,
        datos: { error: 'aprobacion_ya_resuelta', estado: resultado.aprobacion.estado },
      };
    }
    return {
      codigo: 200,
      datos: { duplicado: Boolean(resultado.sinCambiar), aprobacion: resultado.aprobacion, pedido: resultado.pedido },
    };
  }

  const rutas = [
    ['GET', /^\/api\/salud$/, async () => ({
      codigo: 200,
      datos: {
        servicio: 'brujula-api',
        estado: 'ok',
        base: await repositorio.salud(),
        umbralAprobacion,
        ia: { modo: modoIa(configuracion).modo, modelo: modoIa(configuracion).modelo },
        casosVerificacion: CASOS_CONOCIDOS,
      },
    })],

    ['GET', /^\/api\/catalogo$/, async () => ({ codigo: 200, datos: { productos: await repositorio.listarCatalogo() } })],
    ['GET', /^\/api\/catalogo\/([^/]+)$/, async (ctx) => {
      const producto = await repositorio.obtenerProducto(ctx.parametros[0]);
      return producto
        ? { codigo: 200, datos: producto }
        : { codigo: 404, datos: { error: 'producto_no_encontrado', referencia: ctx.parametros[0] } };
    }],
    ['GET', /^\/api\/tiendas$/, async () => ({ codigo: 200, datos: { tiendas: [...(await repositorio.conjuntoTiendas())].sort() } })],
    ['GET', /^\/api\/politicas$/, async () => ({ codigo: 200, datos: { politicas: await repositorio.listarPoliticas() } })],

    ['POST', /^\/api\/pedidos$/, async (ctx) => altaPedido(ctx.cuerpo)],
    ['GET', /^\/api\/pedidos$/, async (ctx) => ({
      codigo: 200,
      datos: { pedidos: await repositorio.listarPedidos({ estado: ctx.consulta.estado }) },
    })],
    ['GET', /^\/api\/pedidos\/([^/]+)$/, async (ctx) => {
      const pedido = await repositorio.obtenerPedidoPorEventId(ctx.parametros[0]);
      if (!pedido) return { codigo: 404, datos: { error: 'pedido_no_encontrado', eventId: ctx.parametros[0] } };
      const aprobacion = await repositorio.obtenerAprobacionPorPedido(ctx.parametros[0]);
      return { codigo: 200, datos: { ...pedido, aprobacion } };
    }],

    ['GET', /^\/api\/aprobaciones$/, async (ctx) => ({
      codigo: 200,
      datos: { aprobaciones: await repositorio.listarAprobaciones({ estado: ctx.consulta.estado }) },
    })],
    ['POST', /^\/api\/aprobaciones\/(\d+)\/decision$/, async (ctx) => decidirAprobacion(ctx.parametros[0], ctx.cuerpo)],
    ['POST', /^\/api\/pedidos\/([^/]+)\/aprobacion$/, async (ctx) => decidirAprobacionPorPedido(ctx.parametros[0], ctx.cuerpo)],

    ['POST', /^\/api\/avisos$/, async (ctx) => {
      const datos = ctx.cuerpo ?? {};
      if (!datos.destinatario || !datos.asunto || !datos.cuerpo) {
        return { codigo: 422, datos: { error: 'aviso_incompleto', detalles: ['destinatario, asunto y cuerpo son obligatorios'] } };
      }
      const aviso = await repositorio.crearAviso({
        canal: datos.canal === 'correo' ? 'correo' : 'api',
        destinatario: String(datos.destinatario),
        asunto: String(datos.asunto),
        cuerpo: String(datos.cuerpo),
        eventId: datos.eventId ? String(datos.eventId) : null,
      });
      return { codigo: 201, datos: aviso };
    }],
    ['GET', /^\/api\/avisos$/, async (ctx) => ({
      codigo: 200,
      datos: { avisos: await repositorio.listarAvisos({ eventId: ctx.consulta.eventId }) },
    })],

    ['POST', /^\/api\/incidencias$/, async (ctx) => {
      const datos = ctx.cuerpo ?? {};
      if (!datos.workflow || !datos.mensaje) {
        return { codigo: 422, datos: { error: 'incidencia_incompleta', detalles: ['workflow y mensaje son obligatorios'] } };
      }
      const incidencia = await repositorio.crearIncidencia({
        eventId: datos.eventId ? String(datos.eventId) : null,
        workflow: String(datos.workflow),
        nodo: datos.nodo ? String(datos.nodo) : null,
        mensaje: String(datos.mensaje),
        codigo: Number.isInteger(datos.codigo) ? datos.codigo : null,
      });
      return { codigo: 201, datos: incidencia };
    }],
    ['GET', /^\/api\/incidencias$/, async (ctx) => ({
      codigo: 200,
      datos: { incidencias: await repositorio.listarIncidencias({ eventId: ctx.consulta.eventId }) },
    })],

    ['POST', /^\/api\/consultas-ia$/, async (ctx) => {
      const datos = ctx.cuerpo ?? {};
      if (!datos.pregunta || !datos.categoria || !datos.prioridad) {
        return { codigo: 422, datos: { error: 'consulta_incompleta', detalles: ['pregunta, categoria y prioridad son obligatorios'] } };
      }
      const consulta = await repositorio.crearConsultaIa({
        eventId: datos.eventId ? String(datos.eventId) : null,
        pregunta: String(datos.pregunta),
        categoria: String(datos.categoria),
        prioridad: String(datos.prioridad),
        fuente: datos.fuente ? String(datos.fuente) : null,
      });
      return { codigo: 201, datos: consulta };
    }],
    ['GET', /^\/api\/consultas-ia$/, async (ctx) => ({
      codigo: 200,
      datos: { consultas: await repositorio.listarConsultasIa({ eventId: ctx.consulta.eventId }) },
    })],

    // Proveedor de existencias, de mentira. La ruta «caido» siempre da 503 para
    // poder practicar reintentos e incidencias sin depender de nadie.
    ['GET', /^\/api\/proveedor\/inventario$/, async (ctx) => {
      const referencia = ctx.consulta.referencia;
      const producto = await repositorio.obtenerProducto(referencia ?? '');
      if (!producto) return { codigo: 404, datos: { error: 'producto_no_encontrado', referencia: referencia ?? null } };
      return { codigo: 200, datos: { referencia, stockTienda: producto.stock, stockProveedor: producto.stock + 24 } };
    }],
    ['GET', /^\/api\/proveedor\/inventario\/caido$/, async () => ({
      codigo: 503,
      datos: { error: 'proveedor_no_disponible', mensaje: 'El proveedor de existencias no responde' },
    })],

    ['POST', /^\/v1\/chat\/completions$/, async (ctx) => chatCompletions({
      configuracion, casosIa, cuerpo: ctx.cuerpo,
    })],

    ['POST', /^\/mcp$/, async (ctx) => {
      const respuesta = await atenderMcp(repositorio, ctx.cuerpo);
      if (respuesta === null) {
        return { codigo: 202, datos: {} };
      }
      return { codigo: 200, datos: respuesta };
    }],
    ['GET', /^\/mcp$/, async () => ({
      codigo: 405,
      datos: { error: 'metodo_no_permitido', mensaje: 'El servidor MCP solo admite peticiones POST' },
    })],

    ['GET', /^\/__verify\/([^/]+)$/, async (ctx) => verificarCaso({
      repositorio,
      caso: ctx.parametros[0],
      parametros: ctx.consulta,
      esperados: verificaciones,
    })],
  ];

  return http.createServer(async (req, resp) => {
    try {
      const ruta = rutaDe(req.url);
      let cuerpo = {};
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        const bruto = await leerCuerpo(req);
        if (bruto.trim() !== '') {
          try {
            cuerpo = JSON.parse(bruto);
          } catch {
            return enviar(resp, 400, { error: 'cuerpo_no_es_json' });
          }
        }
      }

      for (const [metodo, patron, controlador] of rutas) {
        if (metodo !== req.method) continue;
        const coincidencia = ruta.match(patron);
        if (!coincidencia) continue;
        const { codigo, datos } = await controlador({
          parametros: coincidencia.slice(1).map(decodeURIComponent),
          consulta: consultaDe(req.url),
          cuerpo,
        });
        return enviar(resp, codigo, datos);
      }
      return enviar(resp, 404, { error: 'ruta_no_encontrada', ruta, metodo: req.method });
    } catch (error) {
      return enviar(resp, error.codigo || 500, {
        error: 'error_interno',
        mensaje: error.message,
      });
    }
  });
}

// El workflow puede usar esta función para leer la clasificación del mensaje
// del asistente antes de registrarla con POST /api/consultas-ia.
export function extraerClasificacion(datos) {
  const contenido = datos?.choices?.[0]?.message?.content;
  if (typeof contenido !== 'string') return null;
  try {
    const clasificacion = JSON.parse(contenido);
    if (!clasificacion.categoria || !clasificacion.prioridad) return null;
    return clasificacion;
  } catch {
    return null;
  }
}
