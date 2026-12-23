// PostgreSQL corta las conexiones ociosas al pararse; sin un manejador, ese
// aviso del pool tira el proceso entero de la API.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { crearRepositorioPg } from '../src/repositorio-pg.js';

test('que PostgreSQL corte una conexión ociosa no tira la API', () => {
  let pool;
  class PoolFalso extends EventEmitter {
    constructor() {
      super();
      pool = this;
    }
  }
  crearRepositorioPg({ baseDatos: {} }, PoolFalso);

  assert.doesNotThrow(() => pool.emit('error', new Error('terminating connection due to administrator command')));
});
