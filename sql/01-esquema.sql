-- Esquema del laboratorio de Brújula.
-- Se aplica una sola vez, a la base «brujula», al arrancar PostgreSQL por
-- primera vez (ver sql/00-inicializar.sh).
--
-- Todas las cifras son de ficción. Las referencias de producto son las mismas
-- que trae el CSV del alumno (datos/productos.csv del brujula.zip).

BEGIN;

-- Tiendas de Brújula. Un pedido siempre pertenece a una tienda conocida.
CREATE TABLE IF NOT EXISTS tienda (
  codigo  text PRIMARY KEY,
  nombre  text NOT NULL,
  ciudad  text NOT NULL
);

-- Catálogo. El importe de una línea es unidades * precio * (1 - descuento).
CREATE TABLE IF NOT EXISTS producto (
  referencia text PRIMARY KEY,
  nombre     text NOT NULL,
  categoria  text NOT NULL,
  precio     numeric(8,2) NOT NULL CHECK (precio > 0),
  coste      numeric(8,2) NOT NULL CHECK (coste >= 0),
  stock      integer      NOT NULL DEFAULT 0 CHECK (stock >= 0),
  umbral_reposicion integer NOT NULL DEFAULT 5 CHECK (umbral_reposicion >= 0)
);

-- Políticas de la tienda. El modo fixture del endpoint /v1 las cita por id.
CREATE TABLE IF NOT EXISTS politica (
  id      text PRIMARY KEY,
  titulo  text NOT NULL,
  texto   text NOT NULL,
  vigente boolean NOT NULL DEFAULT true
);

-- Pedidos de reposición que dan de alta los workflows.
-- event_id es la clave de idempotencia: nunca se repite un pedido.
CREATE TABLE IF NOT EXISTS pedido (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id    text NOT NULL UNIQUE CHECK (event_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  tienda      text NOT NULL REFERENCES tienda(codigo),
  fecha       date NOT NULL,
  canal       text NOT NULL CHECK (canal IN ('Web', 'App', 'Tienda')),
  estado      text NOT NULL DEFAULT 'registrado'
              CHECK (estado IN ('registrado', 'pendiente_aprobacion', 'aprobado', 'rechazado')),
  importe_total numeric(10,2) NOT NULL CHECK (importe_total >= 0),
  -- Huella del contenido, para distinguir un reenvío del mismo evento de un
  -- eventId reutilizado con otros datos.
  huella        text NOT NULL DEFAULT '',
  ejecucion_id  text,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pedido_estado_idx ON pedido(estado);
CREATE INDEX IF NOT EXISTS pedido_fecha_idx ON pedido(fecha);

CREATE TABLE IF NOT EXISTS linea_pedido (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pedido_id  bigint NOT NULL REFERENCES pedido(id) ON DELETE CASCADE,
  referencia text NOT NULL REFERENCES producto(referencia),
  unidades   integer     NOT NULL CHECK (unidades > 0),
  precio     numeric(8,2) NOT NULL CHECK (precio > 0),
  descuento  numeric(4,3) NOT NULL DEFAULT 0 CHECK (descuento BETWEEN 0 AND 1)
);

CREATE INDEX IF NOT EXISTS linea_pedido_pedido_idx ON linea_pedido(pedido_id);

-- Aprobación humana de los pedidos de importe alto.
CREATE TABLE IF NOT EXISTS aprobacion (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pedido_id   bigint NOT NULL REFERENCES pedido(id) ON DELETE CASCADE,
  importe     numeric(10,2) NOT NULL,
  estado      text NOT NULL DEFAULT 'pendiente'
              CHECK (estado IN ('pendiente', 'aprobado', 'rechazado')),
  decisor     text,
  comentario  text,
  creado_en   timestamptz NOT NULL DEFAULT now(),
  resuelto_en timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS aprobacion_pedido_uidx ON aprobacion(pedido_id);

-- Avisos que registran los workflows. El correo real se ve en Mailpit.
CREATE TABLE IF NOT EXISTS aviso (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  canal       text NOT NULL CHECK (canal IN ('correo', 'api')),
  destinatario text NOT NULL,
  asunto      text NOT NULL,
  cuerpo      text NOT NULL,
  event_id    text,
  creado_en   timestamptz NOT NULL DEFAULT now()
);

-- Incidencias: filas que no se pudieron procesar y fallos de servicios.
CREATE TABLE IF NOT EXISTS incidencia (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id   text,
  workflow   text NOT NULL,
  nodo       text,
  mensaje    text NOT NULL,
  codigo     integer,
  creado_en  timestamptz NOT NULL DEFAULT now()
);

-- Registro del triaje de consultas hecho por el endpoint compatible con OpenAI.
CREATE TABLE IF NOT EXISTS consulta_ia (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id  text,
  pregunta  text NOT NULL,
  categoria text NOT NULL,
  prioridad text NOT NULL CHECK (prioridad IN ('alta', 'media', 'baja')),
  fuente    text,
  creado_en timestamptz NOT NULL DEFAULT now()
);

COMMIT;
