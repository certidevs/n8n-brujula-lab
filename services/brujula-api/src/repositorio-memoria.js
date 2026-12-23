// Repositorio en memoria del laboratorio.
//
// No se usa en el Compose: ahí trabaja repositorio-pg.js contra PostgreSQL.
// Sirve para las pruebas del servicio, que así corren sin base de datos.
// Imita lo que importa de la base: la unicidad por eventId y las relaciones.

function clonar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

export function crearRepositorioMemoria(semilla = {}) {
  const productos = new Map(Object.entries(semilla.productos ?? {}));
  const tiendas = new Set(semilla.tiendas ?? []);
  const politicas = clonar(semilla.politicas ?? []);
  const pedidos = [];
  const lineas = [];
  const aprobaciones = [];
  const avisos = [];
  const incidencias = [];
  const consultas = [];
  let siguienteId = 1;
  const nuevoId = () => siguienteId++;

  const pedidoCompleto = (pedido) => pedido && {
    ...clonar(pedido),
    importeTotal: Number(pedido.importeTotal),
    lineas: clonar(lineas.filter((linea) => linea.pedidoId === pedido.id)),
  };

  return {
    nombre: 'memoria',

    async salud() {
      return { conectado: true, nombre: 'memoria' };
    },

    async mapaProductos() {
      return new Map(productos);
    },

    async conjuntoTiendas() {
      return new Set(tiendas);
    },

    async listarCatalogo() {
      return clonar([...productos.values()]).sort((a, b) => a.referencia.localeCompare(b.referencia));
    },

    async obtenerProducto(referencia) {
      return clonar(productos.get(referencia) ?? null);
    },

    async listarPoliticas() {
      return clonar(politicas);
    },

    async crearPedido(datos) {
      const existente = pedidos.find((pedido) => pedido.eventId === datos.eventId);
      if (existente) return { pedido: pedidoCompleto(existente), aprobacion: null, duplicado: true };

      const id = nuevoId();
      const pedido = {
        id,
        eventId: datos.eventId,
        tienda: datos.tienda,
        fecha: datos.fecha,
        canal: datos.canal,
        estado: datos.estado,
        importeTotal: datos.importeTotal,
        huella: datos.huella,
        ejecucionId: datos.ejecucionId ?? null,
        creadoEn: new Date().toISOString(),
        actualizadoEn: new Date().toISOString(),
      };
      pedidos.push(pedido);
      for (const linea of datos.lineas) {
        lineas.push({
          id: nuevoId(),
          pedidoId: id,
          referencia: linea.referencia,
          unidades: linea.unidades,
          precio: linea.precio,
          descuento: linea.descuento,
        });
      }

      let aprobacion = null;
      if (datos.estado === 'pendiente_aprobacion') {
        aprobacion = {
          id: nuevoId(),
          pedidoId: id,
          importe: Number(datos.importeTotal),
          estado: 'pendiente',
          decisor: null,
          comentario: null,
          creadoEn: new Date().toISOString(),
          resueltoEn: null,
        };
        aprobaciones.push(aprobacion);
      }
      return { pedido: pedidoCompleto(pedido), aprobacion: clonar(aprobacion), duplicado: false };
    },

    async obtenerPedidoPorEventId(eventId) {
      return pedidoCompleto(pedidos.find((pedido) => pedido.eventId === eventId) ?? null);
    },

    async listarPedidos(filtro = {}) {
      return pedidos
        .filter((pedido) => !filtro.estado || pedido.estado === filtro.estado)
        .map(pedidoCompleto);
    },

    async resolverAprobacion(aprobacionId, decision, decisor, comentario) {
      const aprobacion = aprobaciones.find((item) => String(item.id) === String(aprobacionId));
      if (!aprobacion) return { aprobacion: null, pedido: null };
      if (aprobacion.estado !== 'pendiente') {
        return { aprobacion: clonar(aprobacion), pedido: pedidoCompleto(pedidos.find((p) => p.id === aprobacion.pedidoId)), sinCambiar: true };
      }
      aprobacion.estado = decision;
      aprobacion.decisor = decisor;
      aprobacion.comentario = comentario ?? null;
      aprobacion.resueltoEn = new Date().toISOString();
      const pedido = pedidos.find((item) => item.id === aprobacion.pedidoId);
      pedido.estado = decision;
      pedido.actualizadoEn = new Date().toISOString();
      return { aprobacion: clonar(aprobacion), pedido: pedidoCompleto(pedido) };
    },

    async obtenerAprobacionPorPedido(eventId) {
      const pedido = pedidos.find((item) => item.eventId === eventId);
      if (!pedido) return null;
      return clonar(aprobaciones.find((item) => item.pedidoId === pedido.id) ?? null);
    },

    async resolverAprobacionPorPedido(eventId, decision, decisor, comentario) {
      const pedido = pedidos.find((item) => item.eventId === eventId);
      const aprobacion = pedido ? aprobaciones.find((item) => item.pedidoId === pedido.id) : null;
      if (!aprobacion) return { aprobacion: null, pedido: null };
      return this.resolverAprobacion(aprobacion.id, decision, decisor, comentario);
    },

    async listarAprobaciones(filtro = {}) {
      return aprobaciones
        .filter((aprobacion) => !filtro.estado || aprobacion.estado === filtro.estado)
        .map(clonar);
    },

    async crearAviso(datos) {
      const aviso = {
        id: nuevoId(),
        canal: datos.canal,
        destinatario: datos.destinatario,
        asunto: datos.asunto,
        cuerpo: datos.cuerpo,
        eventId: datos.eventId ?? null,
        creadoEn: new Date().toISOString(),
      };
      avisos.push(aviso);
      return clonar(aviso);
    },

    async listarAvisos(filtro = {}) {
      return avisos.filter((aviso) => !filtro.eventId || aviso.eventId === filtro.eventId).map(clonar);
    },

    async crearIncidencia(datos) {
      const incidencia = {
        id: nuevoId(),
        eventId: datos.eventId ?? null,
        workflow: datos.workflow,
        nodo: datos.nodo ?? null,
        mensaje: datos.mensaje,
        codigo: datos.codigo ?? null,
        creadoEn: new Date().toISOString(),
      };
      incidencias.push(incidencia);
      return clonar(incidencia);
    },

    async listarIncidencias(filtro = {}) {
      return incidencias.filter((item) => !filtro.eventId || item.eventId === filtro.eventId).map(clonar);
    },

    async crearConsultaIa(datos) {
      const consulta = {
        id: nuevoId(),
        eventId: datos.eventId ?? null,
        pregunta: datos.pregunta,
        categoria: datos.categoria,
        prioridad: datos.prioridad,
        fuente: datos.fuente ?? null,
        creadoEn: new Date().toISOString(),
      };
      consultas.push(consulta);
      return clonar(consulta);
    },

    async listarConsultasIa(filtro = {}) {
      return consultas.filter((item) => !filtro.eventId || item.eventId === filtro.eventId).map(clonar);
    },

    async contarPedidosPorPrefijo(prefijo) {
      return pedidos.filter((pedido) => pedido.eventId.startsWith(prefijo)).length;
    },

    async importeTotalPorPrefijo(prefijo) {
      return pedidos
        .filter((pedido) => pedido.eventId.startsWith(prefijo))
        .reduce((suma, pedido) => suma + Number(pedido.importeTotal), 0);
    },
  };
}
