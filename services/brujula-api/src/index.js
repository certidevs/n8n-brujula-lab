// Arranque del servicio web del laboratorio de Brújula.
// Lee su configuración del entorno y conecta con PostgreSQL.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crearApp } from './app.js';
import { crearRepositorioPg } from './repositorio-pg.js';

const aqui = dirname(fileURLToPath(import.meta.url));
const raizLaboratorio = join(aqui, '..', '..', '..');

function leerJson(ruta) {
  try {
    return JSON.parse(readFileSync(join(raizLaboratorio, ruta), 'utf8'));
  } catch {
    // Dentro del contenedor los fixtures se copian en /laboratorio.
    return JSON.parse(readFileSync(`/laboratorio/${ruta}`, 'utf8'));
  }
}

export function leerConfiguracion(entorno = process.env) {
  return {
    puerto: Number(entorno.PUERTO ?? 8080),
    umbralAprobacion: Number(entorno.BRUJULA_UMBRAL_APROBACION ?? 500),
    modeloFixture: entorno.AI_MODELO_FIXTURE ?? 'brujula-fixture-1',
    baseUrl: (entorno.AI_BASE_URL ?? '').trim(),
    apiKey: (entorno.AI_API_KEY ?? '').trim(),
    modelo: (entorno.AI_MODEL ?? '').trim(),
    razonamiento: (entorno.AI_RAZONAMIENTO ?? '').trim(),
    baseDatos: {
      host: entorno.BASE_DATOS_HOST ?? 'postgres',
      puerto: Number(entorno.BASE_DATOS_PUERTO ?? 5432),
      nombre: entorno.BASE_DATOS_NOMBRE ?? 'brujula',
      usuario: entorno.BASE_DATOS_USUARIO ?? 'brujula',
      clave: entorno.BASE_DATOS_CLAVE ?? 'brujula-local',
    },
  };
}

const configuracion = leerConfiguracion();
const repositorio = crearRepositorioPg(configuracion);
const app = crearApp({
  repositorio,
  configuracion,
  casosIa: leerJson('fixtures/casos-ia.json'),
  verificaciones: leerJson('fixtures/verificaciones.json'),
});

app.listen(configuracion.puerto, '0.0.0.0', () => {
  const ia = configuracion.baseUrl && configuracion.modelo && configuracion.apiKey ? 'proveedor' : 'fixture';
  console.log(`brujula-api escuchando en el puerto ${configuracion.puerto} (IA en modo ${ia})`);
});

for (const senal of ['SIGINT', 'SIGTERM']) {
  process.on(senal, async () => {
    await repositorio.cerrar?.();
    process.exit(0);
  });
}
