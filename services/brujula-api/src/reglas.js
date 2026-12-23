// Reglas del laboratorio de Brújula.
//
// Todo lo que aquí hay es puro: recibe datos, devuelve datos y no toca la base
// ni la red. Así se puede probar sin PostgreSQL.

const PATRON_EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CANALES = new Set(['Web', 'App', 'Tienda']);
const PATRON_FECHA = /^\d{4}-\d{2}-\d{2}$/;

function esNumeroFinito(valor) {
  return typeof valor === 'number' && Number.isFinite(valor);
}

function redondearDos(valor) {
  return Math.round((valor + Number.EPSILON) * 100) / 100;
}

// Importe de una línea: unidades * precio * (1 - descuento), redondeado a
// céntimos. El redondeo por línea es el que usa la tienda.
export function importeLinea(linea) {
  const unidades = Number(linea?.unidades);
  const precio = Number(linea?.precio);
  const descuento = linea?.descuento === undefined || linea?.descuento === null ? 0 : Number(linea.descuento);
  if (!esNumeroFinito(unidades) || !esNumeroFinito(precio) || !esNumeroFinito(descuento)) return NaN;
  return redondearDos(unidades * precio * (1 - descuento));
}

export function importeTotal(lineas) {
  const importes = (lineas || []).map(importeLinea);
  if (importes.some(Number.isNaN)) return NaN;
  return redondearDos(importes.reduce((suma, importe) => suma + importe, 0));
}

// Normaliza un pedido recebido por un workflow: quita espacios, deja números y
// ordena las líneas por referencia para que el huella sea siempre la misma.
export function normalizarPedido(cuerpo) {
  const lineasEntrada = Array.isArray(cuerpo?.lineas) ? cuerpo.lineas : [];
  const lineas = lineasEntrada
    .map((linea) => ({
      referencia: String(linea?.referencia ?? '').trim(),
      unidades: linea?.unidades === undefined || linea?.unidades === null ? NaN : Number(linea.unidades),
      precio: linea?.precio === undefined || linea?.precio === null ? NaN : Number(linea.precio),
      descuento: linea?.descuento === undefined || linea?.descuento === null ? 0 : Number(linea.descuento),
    }))
    .sort((a, b) => a.referencia.localeCompare(b.referencia));

  return {
    eventId: String(cuerpo?.eventId ?? '').trim(),
    tienda: String(cuerpo?.tienda ?? '').trim(),
    fecha: String(cuerpo?.fecha ?? '').trim(),
    canal: String(cuerpo?.canal ?? '').trim(),    ejecucionId: cuerpo?.ejecucionId ? String(cuerpo.ejecucionId).trim() : null,
    lineas,
  };
}

// Huella del contenido del pedido, sin el identificador de ejecución. Sirve
// para distinguir «el mismo evento reenviado» de «el mismo eventId con otros
// datos», que es un conflicto y no una idempotencia.
export function huellaPedido(pedido) {
  return JSON.stringify({
    tienda: pedido.tienda,
    fecha: pedido.fecha,
    canal: pedido.canal,
    lineas: pedido.lineas.map((linea) => [linea.referencia, linea.unidades, linea.precio, linea.descuento]),
  });
}

// Devuelve la lista de problemas del pedido. Vacía significa que se puede dar
// de alta. `catalogo` es un mapa referencia -> producto de la base.
export function validarPedido(pedido, catalogo) {
  const fallos = [];

  if (!PATRON_EVENT_ID.test(pedido.eventId)) {
    fallos.push('eventId: obligatorio, con letras, números, punto, guion, dos puntos o guion bajo (máximo 128)');
  }
  if (!pedido.tienda) {
    fallos.push('tienda: obligatoria');
  } else if (!catalogo.tiendas.has(pedido.tienda)) {
    fallos.push(`tienda: «${pedido.tienda}» no existe en el laboratorio`);
  }
  if (!PATRON_FECHA.test(pedido.fecha) || Number.isNaN(Date.parse(pedido.fecha))) {
    fallos.push('fecha: se espera una fecha ISO yyyy-mm-dd');
  }
  if (!CANALES.has(pedido.canal)) {
    fallos.push('canal: debe ser Web, App o Tienda');
  }
  if (!Array.isArray(pedido.lineas) || pedido.lineas.length === 0) {
    fallos.push('lineas: al menos una línea con referencia, unidades y precio');
  }

  const vistos = new Set();
  for (const [indice, linea] of pedido.lineas.entries()) {
    const donde = `lineas[${indice}]`;
    if (!linea.referencia) {
      fallos.push(`${donde}.referencia: obligatoria`);
    } else if (!catalogo.productos.has(linea.referencia)) {
      fallos.push(`${donde}.referencia: «${linea.referencia}» no está en el catálogo`);
    } else if (vistos.has(linea.referencia)) {
      fallos.push(`${donde}.referencia: «${linea.referencia}» está repetida en el mismo pedido`);
    } else {
      vistos.add(linea.referencia);
    }
    if (!esNumeroFinito(linea.unidades) || !Number.isInteger(linea.unidades) || linea.unidades <= 0) {
      fallos.push(`${donde}.unidades: se espera un entero mayor que cero`);
    }
    if (!esNumeroFinito(linea.precio) || linea.precio <= 0) {
      fallos.push(`${donde}.precio: se espera un número mayor que cero`);
    }
    if (!esNumeroFinito(linea.descuento) || linea.descuento < 0 || linea.descuento > 1) {
      fallos.push(`${donde}.descuento: se espera un número entre 0 y 1`);
    }
  }

  const importe = importeTotal(pedido.lineas);
  if (Number.isNaN(importe)) {
    fallos.push('lineas: hay algún valor numérico que no se puede leer');
  }

  return fallos;
}

// Un pedido de importe alto no se registra: queda esperando a una persona.
export function decidirEstado(importe, umbralAprobacion) {
  return importe >= umbralAprobacion ? 'pendiente_aprobacion' : 'registrado';
}

const DECISIONES = new Map([['aprobar', 'aprobado'], ['rechazar', 'rechazado']]);

export function validarDecision(decision) {
  return DECISIONES.get(String(decision ?? '').trim().toLowerCase()) ?? null;
}

// Compara lo que hay en la base con lo que espera el caso de verificación.
// Devuelve { ok, fallos } con fallos en español y legibles.
export function compararVerificacion(esperado, obtenido) {
  const fallos = [];
  const comprobar = (campo, esperadoValor, obtenidoValor) => {
    const iguales = typeof esperadoValor === 'number' && typeof obtenidoValor === 'number'
      ? Math.abs(esperadoValor - obtenidoValor) < 0.005
      : esperadoValor === obtenidoValor;
    if (!iguales) {
      fallos.push(`${campo}: se esperaba ${JSON.stringify(esperadoValor)} y hay ${JSON.stringify(obtenidoValor)}`);
    }
  };

  for (const [campo, valor] of Object.entries(esperado ?? {})) {
    comprobar(campo, valor, obtenido?.[campo]);
  }
  return { ok: fallos.length === 0, fallos };
}
