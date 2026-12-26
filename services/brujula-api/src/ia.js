// Endpoint compatible con OpenAI del laboratorio.
//
// Con AI_BASE_URL, AI_MODEL y AI_API_KEY vacías, responde con las respuestas
// fijas de fixtures/casos-ia.json. Si están rellenas, reenvía la petición al
// endpoint compatible y devuelve lo que conteste. Aquí no se descarga ningún
// modelo ni hay clave real.

function ultimaPregunta(mensajes) {
  const ultima = [...mensajes].reverse().find((mensaje) => mensaje?.role === 'user');
  return String(ultima?.content ?? '');
}

export function modoIa(configuracion) {
  const { baseUrl, modelo, apiKey } = configuracion;
  if (baseUrl && modelo && apiKey) {
    return { modo: 'proveedor', baseUrl: baseUrl.replace(/\/$/, ''), modelo, apiKey };
  }
  return { modo: 'fixture', modelo: configuracion.modeloFixture };
}

// Resuelve una pregunta contra las respuestas fijas. El orden del fichero manda:
// gana el primer caso en el que aparece alguna de sus palabras.
export function responderFixture(pregunta, casos, porDefecto) {
  const texto = pregunta.toLowerCase();
  const caso = (casos || []).find((item) =>
    (item.palabras || []).some((palabra) => texto.includes(palabra.toLowerCase())));
  const elegido = caso?.respuesta ?? porDefecto;
  return { ...elegido, caso: caso?.id ?? 'por-defecto' };
}

export function construirRespuestaFixture(pregunta, casos, porDefecto, modelo, fecha = new Date()) {
  const clasificacion = responderFixture(pregunta, casos, porDefecto);
  return {
    id: `chatcmpl-brujula-${fecha.getTime()}`,
    object: 'chat.completion',
    created: Math.floor(fecha.getTime() / 1000),
    model: modelo,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: JSON.stringify({
          categoria: clasificacion.categoria,
          prioridad: clasificacion.prioridad,
          fuente: clasificacion.fuente,
          respuesta: clasificacion.respuesta,
        }),
      },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: Math.ceil(pregunta.length / 4), completion_tokens: 48, total_tokens: Math.ceil(pregunta.length / 4) + 48 },
    brujula: { modo: 'fixture', caso: clasificacion.caso },
  };
}

export async function reenviarAProveedor(configuracion, cuerpo) {
  const modo = modoIa(configuracion);
  if (modo.modo !== 'proveedor') {
    throw new Error('Faltan AI_BASE_URL, AI_MODEL o AI_API_KEY en el .env');
  }
  const respuesta = await fetch(`${modo.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${configuracion.apiKey}`,
    },
    body: JSON.stringify({
      ...cuerpo,
      model: modo.modelo,
      ...(configuracion.razonamiento ? { reasoning_effort: configuracion.razonamiento } : {}),
    }),
  });
  const datos = await respuesta.json().catch(() => null);
  if (!respuesta.ok) {
    const error = new Error((datos && datos.error && datos.error.message) || `El proveedor respondió ${respuesta.status}`);
    error.codigoHttp = respuesta.status;
    throw error;
  }
  return { ...datos, brujula: { modo: 'proveedor', modelo: modo.modelo } };
}

// Un turno de chat completo: valida la entrada, responde y devuelve también la
// clasificación para que el workflow la pueda guardar.
export async function chatCompletions({ configuracion, casosIa, cuerpo }) {
  if (!Array.isArray(cuerpo?.messages) || cuerpo.messages.length === 0) {
    return { codigo: 400, datos: { error: { message: 'Falta el campo messages', type: 'invalid_request_error' } } };
  }
  const pregunta = ultimaPregunta(cuerpo.messages);
  try {
    if (modoIa(configuracion).modo === 'proveedor') {
      return { codigo: 200, datos: await reenviarAProveedor(configuracion, cuerpo), pregunta };
    }
    return {
      codigo: 200,
      datos: construirRespuestaFixture(pregunta, casosIa.casos, casosIa.porDefecto, configuracion.modeloFixture),
      pregunta,
    };
  } catch (error) {
    return {
      codigo: error.codigoHttp || 502,
      datos: { error: { message: error.message, type: 'upstream_error' } },
    };
  }
}
