// Pruebas del servicio web con el repositorio en memoria: levantan el mismo
// servidor que el del Compose, pero sin PostgreSQL.
// Ejecutar con:  npm test  (dentro de services/brujula-api)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { crearApp } from '../src/app.js';
import { reenviarAProveedor } from '../src/ia.js';
import { crearRepositorioMemoria } from '../src/repositorio-memoria.js';

const aqui = dirname(fileURLToPath(import.meta.url));
const leerFixture = (nombre) => JSON.parse(readFileSync(join(aqui, '..', '..', '..', 'fixtures', nombre), 'utf8'));

const semilla = {
  tiendas: ['SOM', 'PIR', 'CAN'],
  productos: {
    '131': { referencia: '131', nombre: 'Bastones Veleta', categoria: 'Accesorios', precio: 46.5, coste: 21.86, stock: 27, umbralReposicion: 10 },
    '132': { referencia: '132', nombre: 'Cantimplora Cinca', categoria: 'Accesorios', precio: 18.9, coste: 7.18, stock: 9, umbralReposicion: 12 },
    '121': { referencia: '121', nombre: 'Tienda Cabrales 2P', categoria: 'Acampada', precio: 189, coste: 111.51, stock: 2, umbralReposicion: 3 },
    '102': { referencia: '102', nombre: 'Botas Teide', categoria: 'Calzado', precio: 164.5, coste: 92.12, stock: 18, umbralReposicion: 5 },
  },
  politicas: [{ id: 'POL-DEV-01', titulo: 'Devoluciones', texto: 'Treinta días.', vigente: true }],
};

async function levantarServidor(opciones = {}) {
  const repositorio = crearRepositorioMemoria(semilla);
  const configuracion = {
    umbralAprobacion: 500,
    modeloFixture: 'brujula-fixture-1',
    baseUrl: '',
    apiKey: '',
    modelo: '',
    ...opciones.configuracion,
  };
  const servidor = crearApp({ repositorio, configuracion, casosIa: leerFixture('casos-ia.json'), verificaciones: leerFixture('verificaciones.json') });
  await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${servidor.address().port}`;
  return {
    base,
    repositorio,
    cerrar: () => new Promise((resolve) => servidor.close(resolve)),
    pedir: async (ruta, opcionesPeticion) => {
      const respuesta = await fetch(base + ruta, opcionesPeticion);
      const texto = await respuesta.text();
      return { codigo: respuesta.status, datos: texto ? JSON.parse(texto) : null };
    },
   _json: (ruta, cuerpo) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cuerpo),
    }),
  };
}

const pedidoValido = {
  eventId: 'ped-01',
  tienda: 'SOM',
  fecha: '2026-03-02',
  canal: 'Web',
  lineas: [
    { referencia: '131', unidades: 2, precio: 46.5, descuento: 0 },
    { referencia: '132', unidades: 1, precio: 18.9, descuento: 0.1 },
  ],
};

test('la salud responde y dice en qué modo está la IA', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const { codigo, datos } = await lab.pedir('/api/salud');
  assert.equal(codigo, 200);
  assert.equal(datos.estado, 'ok');
  assert.equal(datos.ia.modo, 'fixture');
  assert.equal(datos.base.conectado, true);
});

test('un pedido nuevo se da de alta con 201 y su importe calculado', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const { codigo, datos } = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', pedidoValido));
  assert.equal(codigo, 201);
  assert.equal(datos.duplicado, false);
  assert.equal(datos.pedido.importeTotal, 110.01);
  assert.equal(datos.pedido.estado, 'registrado');
  assert.equal(datos.pedido.lineas.length, 2);
});

test('el mismo evento reenviado no duplica el pedido', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  await lab.pedir('/api/pedidos', lab._json('/api/pedidos', pedidoValido));
  const segunda = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', { ...pedidoValido, ejecucionId: 'ejec-2' }));
  assert.equal(segunda.codigo, 200);
  assert.equal(segunda.datos.duplicado, true);
  const lista = await lab.pedir('/api/pedidos');
  assert.equal(lista.datos.pedidos.length, 1);
  assert.equal(lista.datos.pedidos[0].lineas.length, 2);
});

test('el mismo eventId con otros datos es un conflicto', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  await lab.pedir('/api/pedidos', lab._json('/api/pedidos', pedidoValido));
  const otro = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', {
    ...pedidoValido,
    lineas: [{ referencia: '131', unidades: 9, precio: 46.5, descuento: 0 }],
  }));
  assert.equal(otro.codigo, 409);
  assert.equal(otro.datos.error, 'eventId_en_conflicto');
});

test('un pedido inválido devuelve 422 con el detalle', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const { codigo, datos } = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', {
    eventId: 'ped-02', tienda: 'SOM', fecha: '2026-03-02', canal: 'Web', lineas: [],
  }));
  assert.equal(codigo, 422);
  assert.equal(datos.error, 'pedido_invalido');
  assert.ok(datos.detalles.some((detalle) => detalle.startsWith('lineas')));
});

test('un pedido de importe alto queda pendiente de aprobación y se puede resolver', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const alto = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', {
    eventId: 'ped-alto',
    tienda: 'PIR',
    fecha: '2026-03-03',
    canal: 'Tienda',
    lineas: [
      { referencia: '121', unidades: 2, precio: 189, descuento: 0 },
      { referencia: '102', unidades: 1, precio: 164.5, descuento: 0 },
    ],
  }));
  assert.equal(alto.codigo, 201);
  assert.equal(alto.datos.pedido.estado, 'pendiente_aprobacion');
  assert.equal(alto.datos.aprobacion.estado, 'pendiente');

  const id = alto.datos.aprobacion.id;
  const resuelta = await lab.pedir(`/api/aprobaciones/${id}/decision`, lab._json('/api/aprobaciones', { decision: 'aprobar', decisor: 'Ana Brújula' }));
  assert.equal(resuelta.codigo, 200);
  assert.equal(resuelta.datos.pedido.estado, 'aprobado');

  const repetida = await lab.pedir(`/api/aprobaciones/${id}/decision`, lab._json('/api/aprobaciones', { decision: 'aprobar', decisor: 'Ana Brújula' }));
  assert.equal(repetida.codigo, 200);
  assert.equal(repetida.datos.duplicado, true);

  const contraria = await lab.pedir(`/api/aprobaciones/${id}/decision`, lab._json('/api/aprobaciones', { decision: 'rechazar', decisor: 'Otra persona' }));
  assert.equal(contraria.codigo, 409);
});

test('una decisión que no es aprobar ni rechazar se rechaza', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const alta = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', {
    eventId: 'ped-alto-2', tienda: 'PIR', fecha: '2026-03-03', canal: 'Tienda',
    lineas: [{ referencia: '121', unidades: 3, precio: 189, descuento: 0 }],
  }));
  const mala = await lab.pedir(`/api/aprobaciones/${alta.datos.aprobacion.id}/decision`, lab._json('/api/aprobaciones', { decision: 'lo_paso' }));
  assert.equal(mala.codigo, 400);
  const sinAprobacion = await lab.pedir('/api/aprobaciones/9999/decision', lab._json('/api/aprobaciones', { decision: 'aprobar' }));
  assert.equal(sinAprobacion.codigo, 404);
});

test('el catálogo, las tiendas y las políticas se consultan sin escribir', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const catalogo = await lab.pedir('/api/catalogo');
  assert.equal(catalogo.datos.productos.length, 4);
  const uno = await lab.pedir('/api/catalogo/131');
  assert.equal(uno.codigo, 200);
  const fuera = await lab.pedir('/api/catalogo/999');
  assert.equal(fuera.codigo, 404);
  const tiendas = await lab.pedir('/api/tiendas');
  assert.deepEqual(tiendas.datos.tiendas, ['CAN', 'PIR', 'SOM']);
  const politicas = await lab.pedir('/api/politicas');
  assert.equal(politicas.datos.politicas[0].id, 'POL-DEV-01');
});

test('el proveedor de existencias tiene una ruta que siempre cae con 503', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const bien = await lab.pedir('/api/proveedor/inventario?referencia=131');
  assert.equal(bien.codigo, 200);
  assert.equal(bien.datos.stockProveedor, 51);
  const caido = await lab.pedir('/api/proveedor/inventario/caido');
  assert.equal(caido.codigo, 503);
  assert.equal(caido.datos.error, 'proveedor_no_disponible');
});

test('el endpoint compatible con OpenAI responde con el fixture', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const { codigo, datos } = await lab.pedir('/v1/chat/completions', lab._json('/v1/chat/completions', {
    model: 'lo-que-sea',
    messages: [{ role: 'user', content: '¿Puedo devolver unas botas después de 40 días?' }],
  }));
  assert.equal(codigo, 200);
  assert.equal(datos.model, 'brujula-fixture-1');
  const clasificacion = JSON.parse(datos.choices[0].message.content);
  assert.equal(clasificacion.categoria, 'devoluciones');
  assert.equal(clasificacion.fuente, 'POL-DEV-01');
  assert.equal(datos.brujula.modo, 'fixture');

  const sinMensajes = await lab.pedir('/v1/chat/completions', lab._json('/v1/chat/completions', { model: 'x' }));
  assert.equal(sinMensajes.codigo, 400);
});

test('con proveedor, el nivel de razonamiento solo se envía si está configurado', async (t) => {
  const recibidos = [];
  const proveedor = createServer(async (peticion, respuesta) => {
    let texto = '';
    for await (const trozo of peticion) texto += trozo;
    recibidos.push(JSON.parse(texto));
    respuesta.setHeader('content-type', 'application/json').end('{"choices":[]}');
  });
  await new Promise((listo) => proveedor.listen(0, '127.0.0.1', listo));
  t.after(() => proveedor.close());
  const configuracion = { baseUrl: `http://127.0.0.1:${proveedor.address().port}/v1`, modelo: 'local', apiKey: 'x' };
  await reenviarAProveedor(configuracion, { model: 'otro', messages: [] });
  await reenviarAProveedor({ ...configuracion, razonamiento: 'none' }, { model: 'otro', messages: [] });
  assert.deepEqual(recibidos, [
    { model: 'local', messages: [] },
    { model: 'local', messages: [], reasoning_effort: 'none' },
  ]);
});

test('el servidor MCP solo expone herramientas de lectura', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const inicio = await lab.pedir('/mcp', lab._json('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' }));
  assert.equal(inicio.datos.result.serverInfo.name, 'brujula-mcp');

  const lista = await lab.pedir('/mcp', lab._json('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  const nombres = lista.datos.result.tools.map((herramienta) => herramienta.name);
  assert.deepEqual(nombres.sort(), ['consultar_pedido', 'listar_catalogo', 'listar_politicas']);

  const lectura = await lab.pedir('/mcp', lab._json('/mcp', {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'listar_catalogo', arguments: { categoria: 'Accesorios' } },
  }));
  assert.ok(lectura.datos.result.content[0].text.includes('Cantimplora'));

  const inexistente = await lab.pedir('/mcp', lab._json('/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'borrar_todo' } }));
  assert.equal(inexistente.datos.result.isError, true);

  const metodo = await lab.pedir('/mcp');
  assert.equal(metodo.codigo, 405);
});

test('las comprobaciones /__verify miran la base y no el código', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  await lab.pedir('/api/pedidos', lab._json('/api/pedidos', pedidoValido));

  const bien = await lab.pedir('/__verify/pedido-registrado?eventId=ped-01');
  assert.equal(bien.codigo, 200);
  assert.equal(bien.datos.ok, true);

  const sinDuplicar = await lab.pedir('/__verify/pedido-sin-duplicar?eventId=ped-01');
  assert.equal(sinDuplicar.codigo, 200);

  const mal = await lab.pedir('/__verify/pedido-registrado?eventId=ped-otro');
  assert.equal(mal.codigo, 409);
  assert.equal(mal.datos.ok, false);
  assert.ok(mal.datos.fallos.length > 0);

  const rechazado = await lab.pedir('/__verify/pedido-rechazado?eventId=ped-nunca');
  assert.equal(rechazado.codigo, 200);

  const desconocido = await lab.pedir('/__verify/caso-que-no-existe');
  assert.equal(desconocido.codigo, 404);
});

test('avisos e incidencias quedan registrados y se pueden comprobar', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const aviso = await lab.pedir('/api/avisos', lab._json('/api/avisos', {
    canal: 'api', destinatario: 'ops@brujula.example', asunto: 'Reposición de Accesorios', cuerpo: 'Falta stock', eventId: 'ped-01',
  }));
  assert.equal(aviso.codigo, 201);
  const verificado = await lab.pedir('/__verify/aviso-registrado?eventId=ped-01&asuntoPrefijo=Reposición');
  assert.equal(verificado.codigo, 200);

  const incompleto = await lab.pedir('/api/avisos', lab._json('/api/avisos', { asunto: 'sin destinatario' }));
  assert.equal(incompleto.codigo, 422);

  const incidencia = await lab.pedir('/api/incidencias', lab._json('/api/incidencias', {
    eventId: 'lote-01-04', workflow: '04-normalizar-lote', mensaje: 'referencia 999 no está en el catálogo', codigo: 422,
  }));
  assert.equal(incidencia.codigo, 201);
  const lista = await lab.pedir('/api/incidencias');
  assert.equal(lista.datos.incidencias.length, 1);
});

test('la consulta triada se guarda y /__verify la encuentra', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const ia = await lab.pedir('/v1/chat/completions', lab._json('/v1/chat/completions', {
    messages: [{ role: 'user', content: '¿Puedo devolver unas botas Aneto después de 40 días?' }],
  }));
  const clasificacion = JSON.parse(ia.datos.choices[0].message.content);
  const consulta = await lab.pedir('/api/consultas-ia', lab._json('/api/consultas-ia', {
    eventId: 'ped-01', pregunta: '¿Puedo devolver unas botas Aneto después de 40 días?', ...clasificacion,
  }));
  assert.equal(consulta.codigo, 201);
  const verificado = await lab.pedir('/__verify/consulta-triada?eventId=ped-01');
  assert.equal(verificado.codigo, 200);
  assert.equal(verificado.datos.obtenido.fuente, 'POL-DEV-01');
});

test('la aprobación también se resuelve por el eventId del pedido', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const alta = await lab.pedir('/api/pedidos', lab._json('/api/pedidos', {
    eventId: 'ped-por-evento', tienda: 'PIR', fecha: '2026-03-03', canal: 'Tienda',
    lineas: [{ referencia: '121', unidades: 3, precio: 189, descuento: 0 }],
  }));
  assert.equal(alta.datos.pedido.estado, 'pendiente_aprobacion');

  const resuelta = await lab.pedir('/api/pedidos/ped-por-evento/aprobacion', lab._json('/api/aprobaciones', {
    decision: 'aprobar', decisor: 'Ana Brújula',
  }));
  assert.equal(resuelta.codigo, 200);
  assert.equal(resuelta.datos.pedido.estado, 'aprobado');

  const repetida = await lab.pedir('/api/pedidos/ped-por-evento/aprobacion', lab._json('/api/aprobaciones', { decision: 'aprobar', decisor: 'Ana Brújula' }));
  assert.equal(repetida.codigo, 200);
  assert.equal(repetida.datos.duplicado, true);

  const contraria = await lab.pedir('/api/pedidos/ped-por-evento/aprobacion', lab._json('/api/aprobaciones', { decision: 'rechazar' }));
  assert.equal(contraria.codigo, 409);

  const sinAprobacion = await lab.pedir('/api/pedidos/ped-01/aprobacion', lab._json('/api/aprobaciones', { decision: 'aprobar' }));
  assert.equal(sinAprobacion.codigo, 404);
});

test('una ruta que no existe responde 404 y un cuerpo roto responde 400', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const fuera = await lab.pedir('/api/nada');
  assert.equal(fuera.codigo, 404);
  const roto = await fetch(lab.base + '/api/pedidos', { method: 'POST', body: '{no es json' });
  assert.equal(roto.status, 400);
});

test('el resultado que un reto guarda como aviso se compara campo a campo', async (t) => {
  const lab = await levantarServidor();
  t.after(lab.cerrar);
  const guardar = (cuerpo) => lab.pedir('/api/avisos', lab._json('/api/avisos', {
    eventId: 'lead-01', destinatario: 'ops@brujula.example', asunto: 'Lead', cuerpo,
  }));

  const sinAviso = await lab.pedir('/__verify/lead-registrado?eventId=lead-01');
  assert.equal(sinAviso.codigo, 409);
  assert.deepEqual(sinAviso.datos.obtenido, { avisoRegistrado: false });

  await guardar('esto no es JSON');
  const sinJson = await lab.pedir('/__verify/lead-registrado?eventId=lead-01');
  assert.equal(sinJson.codigo, 409);
  assert.equal(sinJson.datos.obtenido.cuerpoEsJson, false);

  const bueno = { nombre_completo: 'Marta Vidal', dominio_email: 'clubibon.example', puntuacion: 60, origen: 'feria' };
  await guardar(JSON.stringify({ ...bueno, puntuacion: '60' }));
  const conTexto = await lab.pedir('/__verify/lead-registrado?eventId=lead-01');
  assert.equal(conTexto.codigo, 409);
  assert.deepEqual(conTexto.datos.fallos, ['puntuacion: se esperaba 60 y hay "60"']);

  await guardar(JSON.stringify(bueno));
  const correcto = await lab.pedir('/__verify/lead-registrado?eventId=lead-01');
  assert.equal(correcto.codigo, 200, 'cuenta el último aviso');
});

