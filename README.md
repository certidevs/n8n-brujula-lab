# Laboratorio local de Brújula con n8n

`n8n-brujula-lab` es un laboratorio que se levanta en un ordenador con Docker y
trae a n8n el caso de **Brújula**, una tienda de material de montaña que no
existe. Sirve para practicar n8n de extremo a extremo sin cuentas externas, sin
claves reales y sin datos personales. Acompaña al curso de n8n del itinerario
[IA para Profesionales](https://campus.certidevs.com/careers/carrera-ia-profesionales)
de [CertiDevs](https://certidevs.com): las explicaciones, las capturas y las
prácticas evaluables están en el campus.

Brújula vende catálogo, pedidos, aprobaciones, avisos e incidencias. Aquí todo
eso está simulado por `services/brujula-api`, una API pequeña con sus pruebas, y
los datos son los mismos del `brujula.zip` con el que trabajan las prácticas de
datos del alumno.

## Qué hay dentro

| Ruta | Qué es |
|---|---|
| `compose.yaml` | n8n, PostgreSQL, Mailpit y la API de Brújula. Un solo arranque. |
| `compose.queue.yaml` | Perfil opcional con Redis y un worker, para la práctica de escalado. |
| `.env.example` | Puertos, credenciales de laboratorio y modo de la IA. |
| `services/brujula-api/` | El servicio web del laboratorio, con sus pruebas. |
| `sql/` | Esquema y datos sintéticos de la base `brujula`. |
| `fixtures/` | Pedidos, lote de proveedor, casos de IA y lo que espera cada comprobación. |
| `workflows/` | Los nueve workflows del laboratorio, importables y ejecutables. |
| `workflows/lecciones/` | Los workflows que cada lección da para copiar. |
| `scripts/verify-workflow.mjs` | Importa, ejecuta y comprueba los nueve workflows. |
| `docs/arquitectura.excalidraw` | El plano del laboratorio, en Excalidraw. |

## Cómo se arranca

Hace falta Docker con Compose v2. La imagen de n8n es `n8nio/n8n:3.7.4`, la
última versión estable comprobada el 23 de diciembre de 2026 en los releases
oficiales de n8n; la 3.8.0 era pre-release ese día.

```bash
git clone https://github.com/certidevs/n8n-brujula-lab.git
cd n8n-brujula-lab
cp .env.example .env
docker compose up --build --wait
```

Si no usas Git, descarga el
[ZIP del repositorio](https://github.com/certidevs/n8n-brujula-lab/archive/refs/heads/main.zip),
descomprímelo y sigue desde `cp`. En PowerShell, `cp` funciona igual.

`--wait` espera a que todos los servicios estén sanos. Cuando termina:

| Servicio | Dirección | Para qué |
|---|---|---|
| n8n | <http://localhost:5678> | El editor de workflows. |
| API de Brújula | <http://localhost:8090> | Catálogo, pedidos, avisos, incidencias, `/v1` y `/mcp`. |
| Mailpit | <http://localhost:8025> | La bandeja de correo local, en vez de Gmail. |

Los tres puertos salen solo en `127.0.0.1` y se cambian en `.env`
(`PUERTO_N8N`, `PUERTO_BRUJULA_API`, `PUERTO_MAILPIT`). PostgreSQL no se publica
nunca. Si un puerto ya lo usa otra cosa en tu máquina, cámbialo en `.env`; el
verificador lee esos mismos valores. Si cambias el de n8n, cambia también
`N8N_PUBLIC_URL`, que es la dirección que n8n enseña en sus webhooks.

### El usuario de n8n ya existe

El laboratorio crea al arrancar al usuario dueño, así que no hay que registrarse.
Entra con estos datos:

| Campo | Valor |
|---|---|
| Correo | `ana@brujula.example` |
| Contraseña | `brujula-local` |

La contraseña se guarda en `compose.yaml` como hash bcrypt (`N8N_INSTANCE_OWNER_PASSWORD_HASH`), porque n8n no admite texto plano y Compose interpreta el `$` de los valores del `.env`. Para cambiarla:

```bash
htpasswd -bnBC 10 "" tu-clave | tr -d ':\n'
```

y pega el resultado en esa variable de `compose.yaml`.

## Cómo se para

```bash
docker compose -p brujula-n8n down
```

Los datos se quedan en los volúmenes `brujula-n8n_postgres_data` y
`brujula-n8n_n8n_data`. Para empezar de cero, con la base vacía:

```bash
docker compose -p brujula-n8n down -v
```

## Cómo se comprueba

Con el laboratorio levantado:

```bash
node scripts/verify-workflow.mjs
```

El script entra en n8n con el usuario del laboratorio, importa los nueve
workflows, los publica, los ejecuta por su webhook y comprueba lo que ha
quedado. Para comprobar solo uno: `node scripts/verify-workflow.mjs 04`.

Al final debe salir algo así:

```
9 de 9 workflows en verde: 22 comprobaciones correctas.
```

Las pruebas del servicio, que no necesitan Docker, se ejecutan aparte:

```bash
cd services/brujula-api && npm test
```

## Los nueve workflows

| Archivo | Webhook | Qué hace |
|---|---|---|
| `00-orientar-demanda.json` | `POST /webhook/orientar-demanda` | Clasifica una solicitud de una tienda y devuelve el resumen. También tiene disparador manual para el editor. |
| `01-recepcion-local.json` | `POST /webhook/recepcion-local` | Registra un pedido en la API y confirma qué quedó en la base. |
| `02-alta-pedido.json` | `POST /webhook/alta-pedido` | Normaliza, valida con IF y da de alta de forma idempotente por `eventId`. |
| `03-catalogo-y-aviso.json` | `POST /webhook/catalogo-y-aviso` | Consulta el catálogo, detecta el stock bajo, manda el correo a Mailpit y guarda el aviso. |
| `04-normalizar-lote.json` | `POST /webhook/normalizar-lote` | Procesa un lote con `$input.all()`, corrige decimales y fechas y separa lo válido de las incidencias. |
| `05-triaje-ia.json` | `POST /webhook/triaje-ia` | Pregunta al endpoint compatible con OpenAI, valida la clasificación y registra la consulta. |
| `06-aprobacion-y-errores.json` | `POST /webhook/aprobacion-y-errores` | Aprueba un pedido de importe alto y registra la incidencia del proveedor que cae con 503. |
| `07-operacion-local.json` | `POST /webhook/operacion-local` | Resumen diario de operación; además tiene un disparador programado a las 08:00 entre semana. |
| `pipeline-brujula.json` | `POST /webhook/pipeline-brujula` | La integración final: valida, registra, aprueba o avisa, y registra incidencias. |

Ninguno lleva secretos. El único dato que depende de la instancia es el
identificador de la credencial SMTP del workflow `03`; el JSON trae un marcador
(`PLACEHOLDER-CREDENCIAL-SMTP`) y el verificador lo sustituye al importar. Si
importas a mano, elige en el nodo «Send Email» la credencial que apunte a
`mailpit:1025` sin cifrado.

## La API del laboratorio

| Ruta | Qué hace |
|---|---|
| `GET /api/salud` | Estado del servicio y de la base, y en qué modo está la IA. |
| `GET /api/catalogo`, `/api/catalogo/:referencia` | Catálogo de Brújula. |
| `GET /api/tiendas`, `GET /api/politicas` | Tiendas y políticas vigentes. |
| `POST /api/pedidos` | Alta idempotente por `eventId`: 201 la primera vez, 200 si el evento ya estaba, 409 si el mismo `eventId` viene con otros datos y 422 si el pedido está incompleto. |
| `GET /api/pedidos`, `GET /api/pedidos/:eventId` | Listado y detalle, con su aprobación. |
| `GET /api/aprobaciones`, `POST /api/aprobaciones/:id/decision` | Aprobaciones y su resolución. |
| `POST /api/pedidos/:eventId/aprobacion` | La misma decisión, pero por `eventId`. |
| `GET`/`POST /api/avisos` | Avisos que registran los workflows. |
| `GET`/`POST /api/incidencias` | Filas y fallos que quedan anotados. |
| `GET`/`POST /api/consultas-ia` | Registro del triaje de consultas. |
| `GET /api/proveedor/inventario` | Proveedor de existencias, de mentira. |
| `GET /api/proveedor/inventario/caido` | Siempre 503, para practicar reintentos e incidencias. |
| `POST /v1/chat/completions` | Compatible con OpenAI: respuestas fijas o reenvío. |
| `POST /mcp` | Servidor MCP de solo lectura. |
| `GET /__verify/<caso>` | Comprobación de efectos en la base. |

Un pedido de importe igual o superior a `BRUJULA_UMBRAL_APROBACION` (500 EUR por
defecto) no se registra: queda en `pendiente_aprobacion` y crea una fila en
`aprobacion` hasta que alguien la resuelve.

### Las comprobaciones `/__verify/<caso>`

Comparan **valores y efectos en la base**, nunca palabras del código de un
workflow. Lo que esperan cada caso está en `fixtures/verificaciones.json` y el
identificador de evento se pasa por consulta:

```bash
curl "http://localhost:8090/__verify/pedido-registrado?eventId=ped-demo-01"
```

Casos: `pedido-registrado`, `pedido-sin-duplicar`, `pedido-rechazado`,
`lote-procesado` (con `prefijo=`), `aprobacion-resuelta`, `incidencia-registrada`,
`incidencia-registrada-pipeline`, `aviso-registrado` (con `asuntoPrefijo=`),
`consulta-triada`, `resumen-pedidos` y `lead-registrado`. Devuelven 200 si todo
cuadra y 409 con el detalle de lo que falta.

Los dos últimos son de los retos de código: el workflow guarda lo que ha
calculado como aviso, con el resultado en JSON en `cuerpo` y el mismo `eventId`
que se pasa a la comprobación, y se compara campo a campo el último aviso.

### El modo de la IA

Con `AI_BASE_URL`, `AI_MODEL` y `AI_API_KEY` vacías en `.env`, el endpoint
`/v1/chat/completions` responde con las respuestas fijas de
`fixtures/casos-ia.json` y en la respuesta viene `brujula.modo = "fixture"`. No
se descarga ningún modelo ni hace falta cuenta ni pago.

Si rellenas las tres variables, el servicio reenvía la petición a ese endpoint
compatible y sustituye el modelo por `AI_MODEL`. La clave se queda en `.env` y
fuera de Git: ningún workflow la lleva en su JSON.

Algunos modelos razonan antes de contestar y, en un equipo lento, pasan de los
cinco minutos que espera n8n. Con `AI_RAZONAMIENTO=none` contestan directamente.

Para el nodo «Custom Endpoint Chat Model» del curso, la URL base es
`http://brujula-api:8080/v1` desde dentro de la red de Compose y
`http://localhost:8090/v1` desde el anfitrión.

### El servidor MCP

`POST /mcp` habla JSON-RPC 2.0 y expone tres herramientas, todas de lectura:
`listar_catalogo`, `consultar_pedido` y `listar_politicas`. No hay ninguna
herramienta que escriba en la base.

```bash
curl -s http://localhost:8090/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Perfil de cola

Para la práctica de escalado del módulo 8:

```bash
docker compose -f compose.yaml -f compose.queue.yaml up --build --wait
```

Añade Redis y un worker. La instancia principal deja de ejecutar y manda las
ejecuciones a la cola; el worker las ejecuta. En los registros se ve el reparto:

```
n8n-1        | Enqueued execution 120 (job 1)
n8n-worker-1 | Worker started execution 120 (job 1)
n8n-worker-1 | Worker finished execution 120 (job 1)
```

Se para igual que siempre: `docker compose -p brujula-n8n down`.

## Datos de prueba

`fixtures/pedidos.json` trae pedidos válidos, uno de importe alto y dos
inválidos. `fixtures/lote-proveedor.json` es una exportación sucia a propósito
(decimales con coma, fechas mezcladas, una referencia que no está en el
catálogo y una línea sin unidades), con la forma que trae `exportacion_pedidos.csv`
en el `brujula.zip` del alumno. `fixtures/catalogo.csv` usa las mismas
referencias y precios que `datos/productos.csv`.

El verificador sustituye `{{RUN}}` por un identificador de ronda, así que puedes
ejecutarlo varias veces sin que los `eventId` choquen.

## Qué no hace este laboratorio

- No hay cuentas externas: ni Gmail, ni Slack, ni Sheets, ni Discord. Los avisos
  van a Mailpit y a la propia API.
- No hay claves reales ni datos personales. Todo lo que ves es inventado.
- No hay modelo local ni descarga de modelos: o usas las respuestas fijas o
  apuntas a un endpoint que tú traigas.
- No es un despliegue real: faltan TLS, secretos gestionados, copias de
  seguridad y task runners externos.
