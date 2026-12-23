#!/usr/bin/env node
// Comprueba los nueve workflows del laboratorio de Brújula contra la instancia
// local que arranca con `docker compose up --build --wait`.
//
// Para cada workflow: lo importa en n8n, lo publica, lo ejecuta de verdad por
// su webhook y comprueba el resultado. Las comprobaciones miran la base de
// datos del laboratorio a través de /__verify/<caso> y la bandeja de Mailpit;
// nunca buscan palabras en el JSON de un workflow.
//
// Uso:
//   node scripts/verify-workflow.mjs            los nueve workflows
//   node scripts/verify-workflow.mjs 04         solo los que contengan «04»

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, '..');

// Contraseña del usuario dueño del n8n del laboratorio. Es la de ficción que
// se documenta en el README; no es una clave real.
const CLAVE_DUEÑO = 'brujula-local';
const ETIQUETA_CLAVE_API = 'laboratorio';
const NOMBRE_CREDENCIAL_SMTP = 'SMTP Mailpit del laboratorio';

function leerFicheroRuta(ruta) {
  try {
    return readFileSync(ruta, 'utf8');
  } catch {
    return '';
  }
}

// Lee el .env del laboratorio sin dependencias. Las variables del entorno del
// proceso mandan sobre el fichero.
function leerEnv() {
  const valores = {};
  for (const linea of leerFicheroRuta(join(RAIZ, '.env')).split('\n')) {
    const sinComentario = linea.replace(/\s+#.*$/, '');
    const posicion = sinComentario.indexOf('=');
    if (posicion <= 0 || sinComentario.trim().startsWith('#')) continue;
    valores[sinComentario.slice(0, posicion).trim()] = sinComentario.slice(posicion + 1).trim();
  }
  const valor = (nombre, porDefecto) => process.env[nombre] ?? valores[nombre] ?? porDefecto;
  return {
    n8n: valor('N8N_URL', `http://127.0.0.1:${valor('PUERTO_N8N', '5678')}`),
    api: valor('BRUJULA_API_URL_HOST', `http://127.0.0.1:${valor('PUERTO_BRUJULA_API', '8090')}`),
    mailpit: valor('MAILPIT_URL_HOST', `http://127.0.0.1:${valor('PUERTO_MAILPIT', '8025')}`),
    correo: valor('N8N_OWNER_EMAIL', 'ana@brujula.example'),
  };
}

const ENTORNO = leerEnv();
const pausar = (milisegundos) => new Promise((resolve) => setTimeout(resolve, milisegundos));

async function pedir(url, opciones = {}) {
  let respuesta;
  try {
    respuesta = await fetch(url, opciones);
  } catch (error) {
    return { codigo: 0, datos: null, error: error.message };
  }
  const texto = await respuesta.text();
  let datos = null;
  try {
    datos = texto ? JSON.parse(texto) : null;
  } catch {
    datos = texto;
  }
  return { codigo: respuesta.status, datos, cabeceras: respuesta.headers };
}

// ---- Acceso a n8n ----------------------------------------------------------

async function esperarN8n(intentos = 60) {
  for (let i = 1; i <= intentos; i++) {
    const respuesta = await pedir(`${ENTORNO.n8n}/healthz`);
    if (respuesta.codigo === 200) return true;
    await pausar(2000);
  }
  return false;
}

// Entra en n8n y devuelve la cookie de sesión. n8n tarda un poco en terminar
// las migraciones del primer arranque, así que se reintenta.
async function entrarEnN8n(intentos = 40) {
  let ultimo = 'sin respuesta';
  for (let i = 1; i <= intentos; i++) {
    const respuesta = await pedir(`${ENTORNO.n8n}/rest/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emailOrLdapLoginId: ENTORNO.correo, password: CLAVE_DUEÑO }),
    });
    const cookies = respuesta.cabeceras?.getSetCookie?.() ?? [];
    const sesion = cookies.map((cookie) => cookie.split(';')[0]).find((cookie) => cookie.startsWith('n8n-auth='));
    if (sesion) return sesion;
    ultimo = `código ${respuesta.codigo}`;
    await pausar(3000);
  }
  throw new Error(`No se pudo entrar en n8n con ${ENTORNO.correo} (${ultimo}). ¿Está levantado el laboratorio?`);
}

// Crea una clave de la API pública del laboratorio. Se borra la anterior para
// no acumular claves en cada ejecución.
async function obtenerClaveApi(sesion) {
  const cabeceras = { cookie: sesion, 'content-type': 'application/json' };
  const previas = await pedir(`${ENTORNO.n8n}/rest/api-keys`, { headers: cabeceras });
  for (const previa of previas.datos?.data?.items ?? []) {
    if (previa.label === ETIQUETA_CLAVE_API) {
      await pedir(`${ENTORNO.n8n}/rest/api-keys/${previa.id}`, { method: 'DELETE', headers: cabeceras });
    }
  }
  const alta = await pedir(`${ENTORNO.n8n}/rest/api-keys`, {
    method: 'POST',
    headers: cabeceras,
    body: JSON.stringify({
      label: ETIQUETA_CLAVE_API,
      scopes: [
        'workflow:list', 'workflow:read', 'workflow:create', 'workflow:update',
        'workflow:delete', 'workflow:activate', 'workflow:deactivate',
        'execution:list', 'execution:read',
      ],
      expiresAt: Date.now() + 3600 * 24 * 365 * 1000,
    }),
  });
  const clave = alta.datos?.data?.rawApiKey;
  if (!clave) throw new Error(`No se pudo crear la clave de la API: ${JSON.stringify(alta.datos)}`);
  return clave;
}

// La credencial SMTP no va en el JSON de los workflows: se crea en la instancia
// y se enlaza al importar. Los valores apuntan a Mailpit dentro de la red.
// n8n no admite crear credenciales con la clave de la API, así que se hace con
// la sesión del usuario dueño del laboratorio.
async function prepararCredencialSmtp(sesion) {
  const cabeceras = { cookie: sesion, 'content-type': 'application/json' };
  const existentes = await pedir(`${ENTORNO.n8n}/api/v1/credentials?limit=250`, { headers: cabeceras });
  const encontrado = (existentes.datos?.data ?? []).find((credencial) => credencial.name === NOMBRE_CREDENCIAL_SMTP);
  if (encontrado) return encontrado.id;

  const alta = await pedir(`${ENTORNO.n8n}/api/v1/credentials`, {
    method: 'POST',
    headers: cabeceras,
    body: JSON.stringify({
      name: NOMBRE_CREDENCIAL_SMTP,
      type: 'smtp',
      data: { user: '', password: '', host: 'mailpit', port: 1025, secure: false },
    }),
  });
  if (alta.codigo >= 400) throw new Error(`No se pudo crear la credencial SMTP: ${JSON.stringify(alta.datos)}`);
  return alta.datos.id;
}

// ---- Importar, publicar y ejecutar ----------------------------------------

function cargarWorkflow(archivo) {
  const workflow = JSON.parse(readFileSync(join(RAIZ, 'workflows', archivo), 'utf8'));
  return {
    nombre: workflow.name,
    cuerpo: JSON.stringify({
      name: workflow.name,
      nodes: workflow.nodes,
      connections: workflow.connections,
      settings: workflow.settings,
    }),
    rutaWebhook: workflow.nodes.find((nodo) => nodo.type === 'n8n-nodes-base.webhook')?.parameters?.path ?? null,
  };
}

async function importarWorkflow(clave, archivo, credencialSmtp) {
  const workflow = cargarWorkflow(archivo);
  const cabeceras = { 'x-n8n-api-key': clave, 'content-type': 'application/json' };
  const lista = await pedir(`${ENTORNO.n8n}/api/v1/workflows?limit=250`, { headers: cabeceras });
  for (const previo of (lista.datos?.data ?? []).filter((item) => item.name === workflow.nombre)) {
    await pedir(`${ENTORNO.n8n}/api/v1/workflows/${previo.id}/deactivate`, { method: 'POST', headers: cabeceras });
    await pedir(`${ENTORNO.n8n}/api/v1/workflows/${previo.id}?forceDelete=true`, { method: 'DELETE', headers: cabeceras });
  }
  if ((lista.datos?.data ?? []).some((item) => item.name === workflow.nombre)) await pausar(800);

  const cuerpo = credencialSmtp
    ? workflow.cuerpo.replaceAll('PLACEHOLDER-CREDENCIAL-SMTP', credencialSmtp)
    : workflow.cuerpo;

  const alta = await pedir(`${ENTORNO.n8n}/api/v1/workflows`, { method: 'POST', headers: cabeceras, body: cuerpo });
  if (alta.codigo >= 400) throw new Error(`No se pudo importar ${archivo}: ${JSON.stringify(alta.datos)}`);

  await pedir(`${ENTORNO.n8n}/api/v1/workflows/${alta.datos.id}/activate`, { method: 'POST', headers: cabeceras });
  for (let i = 0; i < 30; i++) {
    const estado = await pedir(`${ENTORNO.n8n}/api/v1/workflows/${alta.datos.id}/publication-status`, { headers: cabeceras });
    if (estado.datos?.status === 'published') return { ...workflow, id: alta.datos.id };
    if (estado.codigo === 404) break;
    await pausar(500);
  }
  throw new Error(`El workflow ${archivo} no quedó publicado`);
}

async function dispararWebhook(workflow, cuerpo) {
  let ultima = null;
  for (let i = 0; i < 10; i++) {
    ultima = await pedir(`${ENTORNO.n8n}/webhook/${workflow.rutaWebhook}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const texto = typeof ultima.datos === 'string' ? ultima.datos : JSON.stringify(ultima.datos ?? '');
    const reintenta = ultima.codigo === 404 || /not registered|Published version not found|No item to return was found/.test(texto);
    if (!reintenta) break;
    await pausar(1000);
  }
  return ultima;
}

// Arranca el workflow por su trigger programado, como hace «Execute > From …»
// en el editor, y devuelve cómo ha terminado la ejecución.
async function ejecutarDesdeDisparador(sesion, clave, workflow, disparador) {
  const alta = await pedir(`${ENTORNO.n8n}/rest/workflows/${workflow.id}/run`, {
    method: 'POST',
    headers: { cookie: sesion, 'content-type': 'application/json' },
    body: JSON.stringify({ workflowId: workflow.id, startNodes: [], triggerToStartFrom: { name: disparador } }),
  });
  const id = alta.datos?.data?.executionId;
  if (!id) return { estado: `sin ejecución (código ${alta.codigo})` };
  for (let i = 0; i < 30; i++) {
    const respuesta = await pedir(`${ENTORNO.n8n}/api/v1/executions/${id}`, { headers: { 'x-n8n-api-key': clave } });
    if (respuesta.datos?.stoppedAt) return { estado: respuesta.datos.status };
    await pausar(1000);
  }
  return { estado: 'sin terminar' };
}

// ---- Comprobaciones sobre la base y sobre Mailpit --------------------------

async function verificarEnBase(caso, parametros = {}) {
  const consulta = new URLSearchParams({ ...parametros });
  const respuesta = await pedir(`${ENTORNO.api}/__verify/${caso}?${consulta}`);
  return { ok: respuesta.codigo === 200 && respuesta.datos?.ok === true, datos: respuesta.datos };
}

async function obtenerPedido(eventId) {
  const respuesta = await pedir(`${ENTORNO.api}/api/pedidos/${encodeURIComponent(eventId)}`);
  return respuesta.codigo === 200 ? respuesta.datos : null;
}

async function correosEnMailpit(destinatario) {
  const respuesta = await pedir(`${ENTORNO.mailpit}/api/v1/messages?limit=100`);
  const mensajes = respuesta.datos?.messages ?? [];
  const enviados = mensajes.filter((mensaje) => (mensaje.To ?? []).some((destino) => destino.Address === destinatario));
  return Promise.all(enviados.map(async (mensaje) => {
    const detalle = await pedir(`${ENTORNO.mailpit}/api/v1/message/${mensaje.ID}`);
    return { ...mensaje, ...(detalle.datos ?? {}) };
  }));
}

// ---- Plan de comprobación --------------------------------------------------

function construirPlan(run) {
  const pedidos = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'pedidos.json'), 'utf8')).pedidos;
  const lote = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'lote-proveedor.json'), 'utf8'));
  const sustituir = (texto) => JSON.parse(JSON.stringify(texto).replaceAll('{{RUN}}', run));

  const pedidoValido = sustituir(pedidos.find((pedido) => pedido.caso === 'pedido-valido'));
  const pedidoRepetible = sustituir(pedidos.find((pedido) => pedido.caso === 'pedido-valido-repetible'));
  const pedidoInvalido = sustituir(pedidos.find((pedido) => pedido.caso === 'pedido-invalido-sin-lineas'));
  const pedidoAlto = sustituir(pedidos.find((pedido) => pedido.caso === 'pedido-alto-importe'));
  const cuerpoLote = sustituir(lote);

  return [
    {
      archivo: '00-orientar-demanda.json',
      cuerpo: { solicitud: 'Se han roto tres cantimploras en la tienda de Somport y hay urgencia', tienda: 'SOM' },
      comprobar: async (ejecucion) => [
        { nombre: 'el webhook responde 200', ok: ejecucion.codigo === 200 },
        {
          nombre: 'clasifica la demanda como reposicion con prioridad alta',
          ok: ejecucion.datos?.categoria === 'reposicion' && ejecucion.datos?.prioridad === 'alta',
          detalle: JSON.stringify(ejecucion.datos ?? {}).slice(0, 160),
        },
        { nombre: 'devuelve el resumen en español', ok: /^Demanda de SOM/.test(ejecucion.datos?.resumen ?? '') },
      ],
    },
    {
      archivo: '01-recepcion-local.json',
      cuerpo: pedidoValido,
      comprobar: async () => {
        const verificado = await verificarEnBase('pedido-registrado', { eventId: pedidoValido.eventId });
        const pedido = await obtenerPedido(pedidoValido.eventId);
        return [
          { nombre: `el pedido ${pedidoValido.eventId} queda en la base`, ok: verificado.ok, detalle: verificado.datos?.fallos?.join('; ') },
          {
            nombre: 'el importe lo calcula la API (110.01 EUR en 2 líneas)',
            ok: Number(pedido?.importeTotal) === 110.01 && pedido?.lineas?.length === 2,
            detalle: `importeTotal=${pedido?.importeTotal} lineas=${pedido?.lineas?.length}`,
          },
        ];
      },
    },
    {
      archivo: '02-alta-pedido.json',
      cuerpo: pedidoRepetible,
      comprobar: async () => [
        {
          nombre: 'el segundo envío del mismo evento no duplica el pedido',
          ok: (await verificarEnBase('pedido-sin-duplicar', { eventId: pedidoRepetible.eventId })).ok,
        },
        {
          nombre: 'el pedido inválido no se registra',
          ok: (await verificarEnBase('pedido-rechazado', { eventId: pedidoInvalido.eventId })).ok,
        },
      ],
      pasosExtra: [
        {
          etiqueta: 'segundo envío del mismo evento',
          cuerpo: pedidoRepetible,
          comprobar: async (ejecucion) => [{
            nombre: 'la API lo reconoce como duplicado',
            ok: ejecucion.datos?.duplicado === true,
            detalle: `duplicado=${ejecucion.datos?.duplicado}`,
          }],
        },
        {
          etiqueta: 'pedido sin líneas',
          cuerpo: pedidoInvalido,
          comprobar: async (ejecucion) => [{
            nombre: 'el workflow rechaza el pedido sin tocar la base',
            ok: ejecucion.datos?.ok === false && ejecucion.datos?.faltan?.includes('lineas'),
            detalle: JSON.stringify(ejecucion.datos ?? {}).slice(0, 160),
          }],
        },
      ],
    },
    {
      archivo: '03-catalogo-y-aviso.json',
      cuerpo: { eventId: `aviso-${run}` },
      comprobar: async () => {
        const verificado = await verificarEnBase('aviso-registrado', { eventId: `aviso-${run}`, asuntoPrefijo: 'Reposición' });
        const correos = await correosEnMailpit('ops@brujula.example');
        return [
          { nombre: 'el aviso queda registrado en la base', ok: verificado.ok, detalle: verificado.datos?.fallos?.join('; ') },
          {
            nombre: 'el correo llega a Mailpit con la referencia y su umbral',
            ok: correos.some((correo) => String(correo.Subject ?? '').startsWith('Reposición pendiente')
              && String(correo.Text ?? '').includes('101 Botas Aneto: 3 uds. (umbral 5)')),
            detalle: `mensajes a ops@brujula.example: ${correos.length}; cuerpo presente: ${correos.some((correo) => String(correo.Text ?? '').includes('101 Botas Aneto: 3 uds. (umbral 5)'))}`,
          },
        ];
      },
    },
    {
      archivo: '04-normalizar-lote.json',
      cuerpo: cuerpoLote,
      comprobar: async () => {
        const verificado = await verificarEnBase('lote-procesado', { prefijo: `lote-${run}-` });
        return [{
          nombre: 'el lote deja 3 pedidos, 2 incidencias y 852.80 EUR',
          ok: verificado.ok,
          detalle: verificado.datos?.fallos?.join('; ') ?? JSON.stringify(verificado.datos?.obtenido ?? {}),
        }];
      },
    },
    {
      archivo: '05-triaje-ia.json',
      cuerpo: { eventId: `triaje-${run}`, pregunta: '¿Puedo devolver unas botas Aneto después de 40 días?' },
      comprobar: async () => {
        const verificado = await verificarEnBase('consulta-triada', { eventId: `triaje-${run}` });
        return [{
          nombre: 'la consulta queda triada con la política POL-DEV-01 citada',
          ok: verificado.ok,
          detalle: verificado.datos?.fallos?.join('; ') ?? JSON.stringify(verificado.datos?.obtenido ?? {}),
        }];
      },
    },
    {
      archivo: '06-aprobacion-y-errores.json',
      cuerpo: pedidoAlto,
      comprobar: async () => {
        const aprobacion = await verificarEnBase('aprobacion-resuelta', { eventId: pedidoAlto.eventId });
        const incidencia = await verificarEnBase('incidencia-registrada', { prefijo: pedidoAlto.eventId });
        return [
          { nombre: 'el pedido de importe alto queda aprobado', ok: aprobacion.ok, detalle: aprobacion.datos?.fallos?.join('; ') },
          { nombre: 'el fallo del proveedor deja una incidencia con 503', ok: incidencia.ok, detalle: incidencia.datos?.fallos?.join('; ') },
        ];
      },
    },
    {
      archivo: '07-operacion-local.json',
      cuerpo: { eventId: `operacion-${run}` },
      // El resumen de las 08:00 no pasa por el webhook: se comprueba aparte.
      disparadorProgramado: 'Cada mañana entre semana',
      comprobar: async () => {
        const verificado = await verificarEnBase('aviso-registrado', { eventId: `operacion-${run}`, asuntoPrefijo: 'Operación de Brújula' });
        return [{
          nombre: 'el resumen de operación queda registrado',
          ok: verificado.ok,
          detalle: verificado.datos?.fallos?.join('; ') ?? JSON.stringify(verificado.datos?.obtenido ?? {}),
        }];
      },
    },
    {
      archivo: 'pipeline-brujula.json',
      cuerpo: { eventId: `pipeline-${run}-01`, tienda: 'SOM', fecha: '2026-03-02', canal: 'Web', lineas: [{ referencia: '115', unidades: 10, precio: 12.95, descuento: 0 }] },
      comprobar: async () => {
        const bajo = await obtenerPedido(`pipeline-${run}-01`);
        const alto = await obtenerPedido(`pipeline-${run}-02`);
        const aprobacion = await verificarEnBase('aprobacion-resuelta', { eventId: `pipeline-${run}-02` });
        const incidencia = await verificarEnBase('incidencia-registrada-pipeline', { prefijo: `pipeline-${run}-03` });
        return [
          { nombre: 'un pedido normal queda registrado', ok: bajo?.estado === 'registrado' && bajo?.aprobacion === null, detalle: `estado=${bajo?.estado}` },
          { nombre: 'un pedido de importe alto queda aprobado', ok: aprobacion.ok, detalle: aprobacion.datos?.fallos?.join('; ') ?? `estado=${alto?.estado}` },
          { nombre: 'un evento incompleto deja una incidencia', ok: incidencia.ok, detalle: incidencia.datos?.fallos?.join('; ') },
        ];
      },
      pasosExtra: [
        {
          etiqueta: 'pedido de importe alto',
          cuerpo: { eventId: `pipeline-${run}-02`, tienda: 'PIR', fecha: '2026-03-03', canal: 'Tienda', lineas: [{ referencia: '121', unidades: 2, precio: 189, descuento: 0 }, { referencia: '102', unidades: 1, precio: 164.5, descuento: 0 }] },
          comprobar: async (ejecucion) => [{ nombre: 'el pipeline lo registra', ok: ejecucion.codigo === 200 }],
        },
        {
          etiqueta: 'evento incompleto',
          cuerpo: { eventId: `pipeline-${run}-03`, tienda: 'SOM', fecha: '2026-03-04', canal: 'Web', lineas: [] },
          comprobar: async (ejecucion) => [{ nombre: 'el pipeline lo rechaza', ok: typeof ejecucion.datos?.mensaje === 'string' }],
        },
      ],
    },
  ];
}

// ---- Ejecución -------------------------------------------------------------

async function main() {
  const filtro = process.argv[2] ?? '';
  const run = `${Date.now().toString(36)}`;
  console.log(`Laboratorio de Brújula — comprobación de workflows (ronda ${run})`);
  console.log(`n8n: ${ENTORNO.n8n}   API: ${ENTORNO.api}   Mailpit: ${ENTORNO.mailpit}`);

  if (!(await esperarN8n(5))) {
    console.error('n8n no responde en /healthz. Arranca el laboratorio con: docker compose up --build --wait');
    process.exit(1);
  }

  const sesion = await entrarEnN8n();
  const clave = await obtenerClaveApi(sesion);
  const credencialSmtp = await prepararCredencialSmtp(sesion);
  console.log(`Entrado como ${ENTORNO.correo}; credencial SMTP «${NOMBRE_CREDENCIAL_SMTP}» lista\n`);

  const plan = construirPlan(run).filter((paso) => !filtro || paso.archivo.includes(filtro));

  // Todos los JSON de workflows/ tienen que estar en el plan: así no se queda
  // ningún workflow del curso sin comprobar.
  const enDisco = readdirSync(join(RAIZ, 'workflows')).filter((archivo) => archivo.endsWith('.json'));
  const enElPlan = new Set(construirPlan(run).map((paso) => paso.archivo));
  const sinPlan = enDisco.filter((archivo) => !enElPlan.has(archivo));
  if (sinPlan.length > 0) {
    console.error(`Estos workflows no tienen plan de comprobación: ${sinPlan.join(', ')}`);
    process.exit(1);
  }
  let fallidas = 0;
  let comprobaciones = 0;

  for (const paso of plan) {
    const workflow = await importarWorkflow(clave, paso.archivo, credencialSmtp);
    const ejecucion = await dispararWebhook(workflow, paso.cuerpo);
    const resultados = [];

    // Primero los envíos adicionales (por ejemplo, el mismo evento otra vez) y
    // al final las comprobaciones, que miran lo que ha quedado en la base.
    for (const extra of paso.pasosExtra ?? []) {
      const otro = await dispararWebhook(workflow, extra.cuerpo);
      resultados.push(...await extra.comprobar(otro));
    }
    resultados.push(...await paso.comprobar(ejecucion));
    if (paso.disparadorProgramado) {
      const programada = await ejecutarDesdeDisparador(sesion, clave, workflow, paso.disparadorProgramado);
      resultados.push({ nombre: 'también termina bien desde el trigger programado', ok: programada.estado === 'success', detalle: `estado=${programada.estado}` });
    }

    const malas = resultados.filter((resultado) => !resultado.ok);
    fallidas += malas.length;
    comprobaciones += resultados.length;
    console.log(`${malas.length === 0 ? 'OK ' : 'FALLO'} ${paso.archivo} (webhook ${workflow.rutaWebhook})`);
    for (const resultado of resultados) {
      const marca = resultado.ok ? '  ✓' : '  ✗';
      const detalle = !resultado.ok && resultado.detalle ? ` — ${resultado.detalle}` : '';
      console.log(`${marca} ${resultado.nombre}${detalle}`);
    }
  }

  if (fallidas === 0) {
    console.log(`\n${plan.length} de ${plan.length} workflows en verde: ${comprobaciones} comprobaciones correctas.`);
  } else {
    console.log(`\n${plan.length} workflows comprobados: ${fallidas} comprobaciones fallidas de ${comprobaciones}.`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});

