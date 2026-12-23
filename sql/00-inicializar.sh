#!/bin/bash
# Se ejecuta una sola vez, en el primer arranque del contenedor de PostgreSQL.
# Crea la base «brujula» (la de n8n ya la crea la imagen con POSTGRES_DB) y
# le aplica el esquema y los datos del laboratorio.
set -euo pipefail

BASE_BRUJULA="${POSTGRES_DB_BRUJULA:-brujula}"

if psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres -tAc \
     "SELECT 1 FROM pg_database WHERE datname = '$BASE_BRUJULA'" | grep -q 1; then
  echo "El laboratorio ya existe: base $BASE_BRUJULA"
else
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
       -c "CREATE DATABASE $BASE_BRUJULA"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$BASE_BRUJULA" \
       -f /sql/01-esquema.sql
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$BASE_BRUJULA" \
       -f /sql/02-datos.sql
  echo "Laboratorio Brújula preparado en la base $BASE_BRUJULA"
fi
