// Comprueba que cada workflow de workflows/ se puede importar: JSON válido, con nodos,
// conexiones a nodos que existen y sin claves escritas dentro.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const CLAVE = /sk-[\w-]{16,}|ghp_\w{20,}|AIza[\w-]{30,}|Bearer [\w.-]{20,}/;
const ficheros = (carpeta) =>
  readdirSync(carpeta, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? ficheros(join(carpeta, e.name)) : e.name.endsWith('.json') ? [join(carpeta, e.name)] : [],
  );

const fallos = [];
const todos = ficheros('workflows');
for (const fichero of todos) {
  const texto = readFileSync(fichero, 'utf8');
  if (CLAVE.test(texto)) fallos.push(`${fichero}: lleva una clave`);
  const flujo = JSON.parse(texto);
  const nombres = new Set((flujo.nodes ?? []).map((n) => n.name));
  if (nombres.size === 0) fallos.push(`${fichero}: no tiene nodos`);
  for (const [origen, salidas] of Object.entries(flujo.connections ?? {})) {
    if (!nombres.has(origen)) fallos.push(`${fichero}: conexión desde un nodo que no existe, ${origen}`);
    for (const destino of Object.values(salidas).flat(2)) {
      if (destino && !nombres.has(destino.node)) fallos.push(`${fichero}: conexión a un nodo que no existe, ${destino.node}`);
    }
  }
}

console.log(fallos.length ? fallos.join('\n') : `${todos.length} workflows revisados, todos bien.`);
process.exit(fallos.length ? 1 : 0);
