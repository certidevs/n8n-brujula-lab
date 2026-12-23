// Repositorio del laboratorio sobre PostgreSQL.
// Aquí está todo el SQL del servicio. No lleva reglas de negocio: las trae
// reglas.js y las decide app.js.

import pg from 'pg';

const PEDIDO_SELECCION = `
  SELECT p.id, p.event_id AS "eventId", p.tienda, to_char(p.fecha, 'YYYY-MM-DD') AS fecha,
         p.canal, p.estado, p.importe_total::float8 AS "importeTotal", p.huella,
         p.ejecucion_id AS "ejecucionId", p.creado_en AS "creadoEn", p.actualizado_en AS "actualizadoEn"
  FROM pedido p`;

function pedidoConLineas(pool, fila) {
  if (!fila) return null;
  return pool.query(
    `SELECT referencia, unidades, precio::float8 AS precio, descuento::float8 AS descuento
       FROM linea_pedido WHERE pedido_id = $1 ORDER BY referencia`,
    [fila.id],
  ).then((resultado) => ({ ...fila, lineas: resultado.rows }));
}

export function crearRepositorioPg(configuracion, Pool = pg.Pool) {
  const pool = new Pool({
    host: configuracion.baseDatos.host,
    port: configuracion.baseDatos.puerto,
    database: configuracion.baseDatos.nombre,
    user: configuracion.baseDatos.usuario,
    password: configuracion.baseDatos.clave,
    max: 5,
  });
  // Si PostgreSQL se para, avisa por las conexiones ociosas: se anota y se
  // sigue en pie. /api/salud dirá que la base no está conectada.
  pool.on('error', (error) => console.error(`PostgreSQL: ${error.message}`));

  const consulta = (sql, params = []) => pool.query(sql, params).then((r) => r.rows);

  return {
    nombre: 'postgres',

    async salud() {
      try {
        await pool.query('SELECT 1');
        return { conectado: true, nombre: 'postgres' };
      } catch (error) {
        return { conectado: false, nombre: 'postgres', error: error.message };
      }
    },

    async mapaProductos() {
      const filas = await consulta('SELECT referencia FROM producto');
      return new Map(filas.map((fila) => [fila.referencia, { referencia: fila.referencia }]));
    },

    async conjuntoTiendas() {
      const filas = await consulta('SELECT codigo FROM tienda');
      return new Set(filas.map((fila) => fila.codigo));
    },

    async listarCatalogo() {
      const filas = await consulta(
        `SELECT referencia, nombre, categoria, precio::float8 AS precio, coste::float8 AS coste,
                stock, umbral_reposicion AS "umbralReposicion"
           FROM producto ORDER BY referencia`);
      return filas;
    },

    async obtenerProducto(referencia) {
      const filas = await consulta(
        `SELECT referencia, nombre, categoria, precio::float8 AS precio, coste::float8 AS coste,
                stock, umbral_reposicion AS "umbralReposicion"
           FROM producto WHERE referencia = $1`, [referencia]);
      return filas[0] ?? null;
    },

    async listarPoliticas() {
      return consulta(
        `SELECT id, titulo, texto, vigente FROM politica ORDER BY id`);
    },

    async crearPedido(datos) {
      // La unicidad la pone la base: si el eventId ya existe no se inserta nada
      // y devolvemos la fila que ya estaba.
      const insertado = await pool.query(
        `INSERT INTO pedido (event_id, tienda, fecha, canal, estado, importe_total, huella, ejecucion_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING id`,
        [datos.eventId, datos.tienda, datos.fecha, datos.canal, datos.estado,
          datos.importeTotal, datos.huella, datos.ejecucionId]);

      if (insertado.rowCount === 0) {
        const filas = await consulta(`${PEDIDO_SELECCION} WHERE event_id = $1`, [datos.eventId]);
        return { pedido: await pedidoConLineas(pool, filas[0]), aprobacion: null, duplicado: true };
      }

      const pedidoId = insertado.rows[0].id;
      for (const linea of datos.lineas) {
        await pool.query(
          `INSERT INTO linea_pedido (pedido_id, referencia, unidades, precio, descuento)
           VALUES ($1, $2, $3, $4, $5)`,
          [pedidoId, linea.referencia, linea.unidades, linea.precio, linea.descuento]);
      }

      let aprobacion = null;
      if (datos.estado === 'pendiente_aprobacion') {
        const creada = await pool.query(
          `INSERT INTO aprobacion (pedido_id, importe) VALUES ($1, $2) RETURNING id`,
          [pedidoId, datos.importeTotal]);
        aprobacion = (await consulta(
          `SELECT id, pedido_id AS "pedidoId", importe::float8 AS importe, estado, decisor, comentario,
                  creado_en AS "creadoEn", resuelto_en AS "resueltoEn"
             FROM aprobacion WHERE id = $1`, [creada.rows[0].id]))[0];
      }

      const filas = await consulta(`${PEDIDO_SELECCION} WHERE id = $1`, [pedidoId]);
      return { pedido: await pedidoConLineas(pool, filas[0]), aprobacion, duplicado: false };
    },

    async obtenerPedidoPorEventId(eventId) {
      const filas = await consulta(`${PEDIDO_SELECCION} WHERE event_id = $1`, [eventId]);
      return pedidoConLineas(pool, filas[0]);
    },

    async listarPedidos(filtro = {}) {
      const sql = `${PEDIDO_SELECCION}${filtro.estado ? ' WHERE estado = $1' : ''} ORDER BY p.id DESC LIMIT 200`;
      const filas = filtro.estado ? await consulta(sql, [filtro.estado]) : await consulta(sql);
      return Promise.all(filas.map((fila) => pedidoConLineas(pool, fila)));
    },

    async resolverAprobacion(aprobacionId, decision, decisor, comentario) {
      const actualizada = await pool.query(
        `UPDATE aprobacion
            SET estado = $2, decisor = $3, comentario = $4, resuelto_en = now()
          WHERE id = $1 AND estado = 'pendiente'
          RETURNING id`, [aprobacionId, decision, decisor, comentario ?? null]);

      const filas = await consulta(
        `SELECT id, pedido_id AS "pedidoId", importe::float8 AS importe, estado, decisor, comentario,
                creado_en AS "creadoEn", resuelto_en AS "resueltoEn"
           FROM aprobacion WHERE id = $1`, [aprobacionId]);
      const aprobacion = filas[0] ?? null;
      if (!aprobacion) return { aprobacion: null, pedido: null };

      if (actualizada.rowCount === 0) {
        const pedido = await consulta(`${PEDIDO_SELECCION} WHERE id = $1`, [aprobacion.pedidoId]);
        return { aprobacion, pedido: await pedidoConLineas(pool, pedido[0]), sinCambiar: true };
      }

      await pool.query(
        `UPDATE pedido SET estado = $2, actualizado_en = now() WHERE id = $1`,
        [aprobacion.pedidoId, decision]);
      const pedido = await consulta(`${PEDIDO_SELECCION} WHERE id = $1`, [aprobacion.pedidoId]);
      return { aprobacion, pedido: await pedidoConLineas(pool, pedido[0]) };
    },

    async obtenerAprobacionPorPedido(eventId) {
      const filas = await consulta(
        `SELECT a.id, a.pedido_id AS "pedidoId", a.importe::float8 AS importe, a.estado, a.decisor,
                a.comentario, a.creado_en AS "creadoEn", a.resuelto_en AS "resueltoEn"
           FROM aprobacion a JOIN pedido p ON p.id = a.pedido_id
          WHERE p.event_id = $1`, [eventId]);
      return filas[0] ?? null;
    },

    async resolverAprobacionPorPedido(eventId, decision, decisor, comentario) {
      const actualizada = await pool.query(
        `UPDATE aprobacion a
            SET estado = $2, decisor = $3, comentario = $4, resuelto_en = now()
           FROM pedido p
          WHERE a.pedido_id = p.id AND p.event_id = $1 AND a.estado = 'pendiente'
          RETURNING a.id`, [eventId, decision, decisor, comentario ?? null]);

      const aprobacion = await this.obtenerAprobacionPorPedido(eventId);
      if (!aprobacion) return { aprobacion: null, pedido: null };

      if (actualizada.rowCount === 0) {
        const pedido = await consulta(`${PEDIDO_SELECCION} WHERE id = $1`, [aprobacion.pedidoId]);
        return { aprobacion, pedido: await pedidoConLineas(pool, pedido[0]), sinCambiar: true };
      }

      await pool.query(`UPDATE pedido SET estado = $2, actualizado_en = now() WHERE id = $1`, [aprobacion.pedidoId, decision]);
      const pedido = await consulta(`${PEDIDO_SELECCION} WHERE id = $1`, [aprobacion.pedidoId]);
      return { aprobacion, pedido: await pedidoConLineas(pool, pedido[0]) };
    },

    async listarAprobaciones(filtro = {}) {
      const sql = `SELECT a.id, a.pedido_id AS "pedidoId", a.importe::float8 AS importe, a.estado,
                          a.decisor, a.comentario, a.creado_en AS "creadoEn", a.resuelto_en AS "resueltoEn"
                     FROM aprobacion a${filtro.estado ? ' WHERE a.estado = $1' : ''}
                  ORDER BY a.id DESC LIMIT 200`;
      return filtro.estado ? consulta(sql, [filtro.estado]) : consulta(sql);
    },

    async crearAviso(datos) {
      const filas = await consulta(
        `INSERT INTO aviso (canal, destinatario, asunto, cuerpo, event_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, canal, destinatario, asunto, cuerpo, event_id AS "eventId", creado_en AS "creadoEn"`,
        [datos.canal, datos.destinatario, datos.asunto, datos.cuerpo, datos.eventId ?? null]);
      return filas[0];
    },

    async listarAvisos(filtro = {}) {
      const sql = `SELECT id, canal, destinatario, asunto, cuerpo, event_id AS "eventId", creado_en AS "creadoEn"
                     FROM aviso${filtro.eventId ? ' WHERE event_id = $1' : ''}
                  ORDER BY id DESC LIMIT 200`;
      return filtro.eventId ? consulta(sql, [filtro.eventId]) : consulta(sql);
    },

    async crearIncidencia(datos) {
      const filas = await consulta(
        `INSERT INTO incidencia (event_id, workflow, nodo, mensaje, codigo)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, event_id AS "eventId", workflow, nodo, mensaje, codigo, creado_en AS "creadoEn"`,
        [datos.eventId ?? null, datos.workflow, datos.nodo ?? null, datos.mensaje, datos.codigo ?? null]);
      return filas[0];
    },

    async listarIncidencias(filtro = {}) {
      const sql = `SELECT id, event_id AS "eventId", workflow, nodo, mensaje, codigo, creado_en AS "creadoEn"
                     FROM incidencia${filtro.eventId ? ' WHERE event_id = $1' : ''}
                  ORDER BY id DESC LIMIT 200`;
      return filtro.eventId ? consulta(sql, [filtro.eventId]) : consulta(sql);
    },

    async crearConsultaIa(datos) {
      const filas = await consulta(
        `INSERT INTO consulta_ia (event_id, pregunta, categoria, prioridad, fuente)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, event_id AS "eventId", pregunta, categoria, prioridad, fuente, creado_en AS "creadoEn"`,
        [datos.eventId ?? null, datos.pregunta, datos.categoria, datos.prioridad, datos.fuente ?? null]);
      return filas[0];
    },

    async listarConsultasIa(filtro = {}) {
      const sql = `SELECT id, event_id AS "eventId", pregunta, categoria, prioridad, fuente, creado_en AS "creadoEn"
                     FROM consulta_ia${filtro.eventId ? ' WHERE event_id = $1' : ''}
                  ORDER BY id DESC LIMIT 200`;
      return filtro.eventId ? consulta(sql, [filtro.eventId]) : consulta(sql);
    },

    async contarPedidosPorPrefijo(prefijo) {
      const filas = await consulta('SELECT count(*)::int AS total FROM pedido WHERE event_id LIKE $1',
        [`${prefijo}%`]);
      return filas[0].total;
    },

    async importeTotalPorPrefijo(prefijo) {
      const filas = await consulta('SELECT coalesce(sum(importe_total), 0)::float8 AS total FROM pedido WHERE event_id LIKE $1',
        [`${prefijo}%`]);
      return Number(filas[0].total);
    },

    async cerrar() {
      await pool.end();
    },
  };
}
