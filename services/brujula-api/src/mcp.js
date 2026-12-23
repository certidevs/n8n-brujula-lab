// Servidor MCP de solo lectura del laboratorio.
//
// Expone tres herramientas, todas de consulta: listar catálogo, consultar un
// pedido y listar políticas. No hay ninguna herramienta que escriba en la
// base, y esa ausencia es la que se comprueba en las pruebas.
//
// Habla JSON-RPC 2.0 por POST /mcp, que es lo que necesita un cliente MCP para
// initialize, tools/list y tools/call.

const HERRAMIENTAS = [
  {
    name: 'listar_catalogo',
    description: 'Devuelve el catálogo de Brújula: referencia, nombre, categoría, precio y stock.',
    inputSchema: {
      type: 'object',
      properties: {
        categoria: { type: 'string', description: 'Categoría opcional para filtrar, por ejemplo Calzado.' },
      },
    },
  },
  {
    name: 'consultar_pedido',
    description: 'Busca un pedido de reposición por su eventId y devuelve su estado, importe y líneas.',
    inputSchema: {
      type: 'object',
      properties: { eventId: { type: 'string', description: 'Identificador del evento del pedido.' } },
      required: ['eventId'],
    },
  },
  {
    name: 'listar_politicas',
    description: 'Devuelve las políticas de Brújula (devoluciones, reposición, albaranes) con su vigencia.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const NOMBRE_SERVIDOR = 'brujula-mcp';
const VERSION_SERVIDOR = '1.0.0';
const VERSION_PROTOCOLO = '2025-06-18';

function errorJsonRpc(id, codigo, mensaje) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code: codigo, message: mensaje } };
}

function resultadoJsonRpc(id, resultado) {
  return { jsonrpc: '2.0', id: id ?? null, result: resultado };
}

function contenidoTexto(valor) {
  return { content: [{ type: 'text', text: typeof valor === 'string' ? valor : JSON.stringify(valor, null, 2) }] };
}

export async function llamadaHerramienta(repositorio, nombre, argumentos = {}) {
  switch (nombre) {
    case 'listar_catalogo': {
      const catalogo = await repositorio.listarCatalogo();
      const filtro = argumentos?.categoria
        ? catalogo.filter((producto) => producto.categoria === argumentos.categoria)
        : catalogo;
      return contenidoTexto({ total: filtro.length, productos: filtro });
    }
    case 'consultar_pedido': {
      if (!argumentos?.eventId) throw new Error('consultar_pedido necesita eventId');
      const pedido = await repositorio.obtenerPedidoPorEventId(argumentos.eventId);
      if (!pedido) throw new Error(`No hay ningún pedido con el eventId ${argumentos.eventId}`);
      return contenidoTexto(pedido);
    }
    case 'listar_politicas':
      return contenidoTexto({ politicas: await repositorio.listarPoliticas() });
    default:
      throw new Error(`Herramienta desconocida: ${nombre}`);
  }
}

// Procesa una petición JSON-RPC y devuelve la respuesta, o null si es una
// notificación (no lleva id y no se contesta).
export async function atenderMcp(repositorio, cuerpo) {
  if (Array.isArray(cuerpo)) {
    const respuestas = [];
    for (const peticion of cuerpo) {
      const respuesta = await atenderMcp(repositorio, peticion);
      if (respuesta) respuestas.push(respuesta);
    }
    return respuestas.length ? respuestas : null;
  }
  if (!cuerpo || typeof cuerpo !== 'object' || cuerpo.jsonrpc !== '2.0') {
    return errorJsonRpc(cuerpo?.id, -32600, 'Se espera una petición JSON-RPC 2.0');
  }

  const { id, method, params } = cuerpo;
  const esNotificacion = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize':
        return resultadoJsonRpc(id, {
          protocolVersion: VERSION_PROTOCOLO,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: NOMBRE_SERVIDOR, version: VERSION_SERVIDOR },
        });
      case 'notifications/initialized':
      case 'initialized':
        return null;
      case 'ping':
        return resultadoJsonRpc(id, {});
      case 'tools/list':
        return resultadoJsonRpc(id, { tools: HERRAMIENTAS });
      case 'tools/call': {
        const resultado = await llamadaHerramienta(repositorio, params?.name, params?.arguments ?? {});
        return resultadoJsonRpc(id, resultado);
      }
      default:
        return esNotificacion ? null : errorJsonRpc(id, -32601, `Método no admitido: ${method}`);
    }
  } catch (error) {
    if (esNotificacion) return null;
    return resultadoJsonRpc(id, { ...contenidoTexto(`Error: ${error.message}`), isError: true });
  }
}

export function herramientasMcp() {
  return HERRAMIENTAS;
}
