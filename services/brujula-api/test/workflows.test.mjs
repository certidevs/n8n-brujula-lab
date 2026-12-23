// Pruebas del código de los nodos Code de los workflows: no necesitan n8n ni Docker.
// Ejecutar con:  npm test  (dentro de services/brujula-api)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));

function cargarWorkflow(archivo) {
  return JSON.parse(readFileSync(join(aqui, '..', '..', '..', 'workflows', archivo), 'utf8'));
}

// Ejecuta un nodo Code en modo «Run Once for All Items» con un $input de mentira.
function ejecutarCode(workflow, nombre, items) {
  const nodo = workflow.nodes.find((candidato) => candidato.name === nombre);
  const entrada = { first: () => items[0], all: () => items };
  return new Function('$input', nodo.parameters.jsCode)(entrada);
}

function orientar(cuerpo) {
  const workflow = cargarWorkflow('00-orientar-demanda.json');
  const clasificado = ejecutarCode(workflow, 'Clasificar demanda', [{ json: cuerpo }]);
  return ejecutarCode(workflow, 'Resumen de Brújula', clasificado)[0].json;
}

test('00: al ejecutarlo a mano usa la solicitud de muestra', () => {
  const resultado = orientar({});
  assert.equal(resultado.categoria, 'reposicion');
  assert.equal(resultado.prioridad, 'alta');
  assert.match(resultado.solicitud, /cantimploras/);
});

test('00: por webhook usa la solicitud del cuerpo, con tildes incluidas', () => {
  const resultado = orientar({ body: { solicitud: 'Quiero una devolución del saco', tienda: 'pir' } });
  assert.equal(resultado.categoria, 'devoluciones');
  assert.equal(resultado.tienda, 'PIR');
  assert.equal(resultado.solicitud, 'Quiero una devolución del saco');
});

test('00: una incidencia de transporte pide el parte, en singular', () => {
  const resultado = orientar({ body: { solicitud: 'Falta el albarán del transportista', tienda: 'SOM' } });
  assert.equal(resultado.categoria, 'incidencia');
  assert.equal(resultado.siguientePaso, 'abrir una incidencia con el parte del transporte');
});
