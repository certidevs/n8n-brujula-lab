// Pruebas de las reglas del laboratorio: no necesitan base de datos.
// Ejecutar con:  npm test  (dentro de services/brujula-api)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  importeLinea,
  importeTotal,
  normalizarPedido,
  huellaPedido,
  validarPedido,
  decidirEstado,
  validarDecision,
  compararVerificacion,
} from '../src/reglas.js';

const aqui = dirname(fileURLToPath(import.meta.url));
const catalogo = {
  productos: new Map([['131', { referencia: '131' }], ['132', { referencia: '132' }]]),
  tiendas: new Set(['SOM', 'PIR']),
};

function pedidoValido(extra = {}) {
  return normalizarPedido({
    eventId: 'ped-01',
    tienda: 'SOM',
    fecha: '2026-03-02',
    canal: 'Web',
    lineas: [{ referencia: '131', unidades: 2, precio: 46.5, descuento: 0 }],
    ...extra,
  });
}

test('el importe de una línea es unidades por precio por (1 - descuento)', () => {
  assert.equal(importeLinea({ unidades: 2, precio: 46.5, descuento: 0 }), 93);
  assert.equal(importeLinea({ unidades: 1, precio: 18.9, descuento: 0.1 }), 17.01);
  assert.equal(importeLinea({ unidades: 3, precio: 12.95 }), 38.85);
  assert.ok(Number.isNaN(importeLinea({ unidades: 'dos', precio: 1 })));
});

test('el importe total se redondea a céntimos y no admite valores raros', () => {
  assert.equal(importeTotal([
    { unidades: 2, precio: 46.5, descuento: 0 },
    { unidades: 1, precio: 18.9, descuento: 0.1 },
  ]), 110.01);
  assert.equal(importeTotal([]), 0);
  assert.ok(Number.isNaN(importeTotal([{ unidades: 1, precio: 'x' }])));
});

test('normalizar pedido quita espacios, ordena las líneas y deja los números', () => {
  const pedido = normalizarPedido({
    eventId: '  ped-02 ',
    tienda: 'SOM',
    fecha: '2026-03-02',
    canal: ' Web ',
    lineas: [
      { referencia: ' 132 ', unidades: '1', precio: '18,9', descuento: null },
      { referencia: '131', unidades: 2, precio: 46.5, descuento: 0 },
    ],
  });
  assert.equal(pedido.eventId, 'ped-02');
  assert.deepEqual(pedido.lineas.map((linea) => linea.referencia), ['131', '132']);
  assert.equal(pedido.canal, 'Web');
});

test('la huella cambia si cambian los datos y no si cambia la ejecución', () => {
  const uno = normalizarPedido({ ...pedidoValido(), ejecucionId: 'ejec-1' });
  const dos = normalizarPedido({ ...pedidoValido(), ejecucionId: 'ejec-2' });
  const otro = normalizarPedido({ ...pedidoValido(), lineas: [{ referencia: '132', unidades: 1, precio: 18.9 }] });
  assert.equal(huellaPedido(uno), huellaPedido(dos));
  assert.notEqual(huellaPedido(uno), huellaPedido(otro));
});

test('un pedido completo no tiene fallos', () => {
  assert.deepEqual(validarPedido(pedidoValido(), catalogo), []);
});

test('un pedido sin líneas, sin tienda o con referencia desconocida se rechaza', () => {
  const sinLineas = validarPedido(normalizarPedido({ ...pedidoValido(), lineas: [] }), catalogo);
  assert.equal(sinLineas.length, 1);
  assert.match(sinLineas[0], /lineas/);

  const tiendaMala = validarPedido(pedidoValido({ tienda: 'XXX' }), catalogo);
  assert.match(tiendaMala.join(' '), /no existe/);

  const referenciaMala = validarPedido(
    normalizarPedido({ ...pedidoValido(), lineas: [{ referencia: '999', unidades: 1, precio: 5 }] }), catalogo);
  assert.match(referenciaMala.join(' '), /no está en el catálogo/);
});

test('se rechazan fechas, canales, unidades y descuentos fuera de rango', () => {
  const fecha = validarPedido(pedidoValido({ fecha: '02/03/2026' }), catalogo);
  assert.match(fecha.join(' '), /fecha/);

  const canal = validarPedido(pedidoValido({ canal: 'Correo' }), catalogo);
  assert.match(canal.join(' '), /canal/);

  const unidades = validarPedido(
    normalizarPedido({ ...pedidoValido(), lineas: [{ referencia: '131', unidades: 0, precio: 5 }] }), catalogo);
  assert.match(unidades.join(' '), /unidades/);

  const descuento = validarPedido(
    normalizarPedido({ ...pedidoValido(), lineas: [{ referencia: '131', unidades: 1, precio: 5, descuento: 1.5 }] }), catalogo);
  assert.match(descuento.join(' '), /descuento/);
});

test('un eventId vacío o con caracteres raros se rechaza', () => {
  assert.match(validarPedido(pedidoValido({ eventId: '' }), catalogo).join(' '), /eventId/);
  assert.match(validarPedido(pedidoValido({ eventId: 'ped 01!' }), catalogo).join(' '), /eventId/);
});

test('por debajo del umbral el pedido se registra y por encima espera aprobación', () => {
  assert.equal(decidirEstado(110.01, 500), 'registrado');
  assert.equal(decidirEstado(500, 500), 'pendiente_aprobacion');
  assert.equal(decidirEstado(542.5, 500), 'pendiente_aprobacion');
});

test('solo se aceptan las decisiones aprobar y rechazar', () => {
  assert.equal(validarDecision('aprobar'), 'aprobado');
  assert.equal(validarDecision('RECHAZAR'), 'rechazado');
  assert.equal(validarDecision('quizas'), null);
});

test('compararVerificacion compara números con tolerancia y devuelve los fallos', () => {
  const bien = compararVerificacion({ importeTotal: 110.01, numeroLineas: 2 }, { importeTotal: 110.0101, numeroLineas: 2 });
  assert.equal(bien.ok, true);

  const mal = compararVerificacion({ importeTotal: 110.01, estado: 'registrado' }, { importeTotal: 93, estado: 'pendiente_aprobacion' });
  assert.equal(mal.ok, false);
  assert.equal(mal.fallos.length, 2);
  assert.match(mal.fallos[0], /importeTotal/);
});

test('los fixtures de pedidos cuadran con el importe esperado', () => {
  const pedidos = JSON.parse(readFileSync(join(aqui, '..', '..', '..', 'fixtures', 'pedidos.json'), 'utf8'));
  for (const pedido of pedidos.pedidos) {
    const importe = importeTotal(pedido.lineas);
    if (pedido.resultadoEsperado.importeTotal === null) continue;
    assert.equal(importe, pedido.resultadoEsperado.importeTotal, `importe de ${pedido.caso}`);
  }
});

test('el lote de proveedor deja tres líneas válidas y dos incidencias', () => {
  const lote = JSON.parse(readFileSync(join(aqui, '..', '..', '..', 'fixtures', 'lote-proveedor.json'), 'utf8'));
  assert.equal(lote.filas.length, 5);
  const referenciaValida = new Set(['115', '133', '135']);
  const validas = lote.filas.filter((fila) => referenciaValida.has(fila.referencia) && fila.unidades !== '');
  assert.equal(validas.length, 3);
  const total = validas.reduce((suma, fila) => {
    const unidades = Number(String(fila.unidades).replace(',', '.'));
    const precio = Number(String(fila.precio).replace(',', '.'));
    const descuento = Number(String(fila.descuento).replace(',', '.'));
    return suma + unidades * precio * (1 - descuento);
  }, 0);
  const verificaciones = JSON.parse(readFileSync(join(aqui, '..', '..', '..', 'fixtures', 'verificaciones.json'), 'utf8'));
  assert.equal(Math.round(total * 100) / 100, verificaciones['lote-procesado'].importeTotal);
});
