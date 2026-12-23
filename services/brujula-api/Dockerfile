FROM node:22-alpine

# El contexto de construcción es la raíz del laboratorio, para poder copiar
# también los fixtures. Ver el bloque build de compose.yaml.

WORKDIR /app

COPY services/brujula-api/package.json services/brujula-api/package-lock.json ./
RUN npm ci --omit=dev

COPY services/brujula-api/src ./src

# Los fixtures del laboratorio se usan para las comprobaciones /__verify y para
# las respuestas fijas del endpoint /v1.
COPY fixtures /laboratorio/fixtures

ENV PUERTO=8080
EXPOSE 8080

USER node
CMD ["node", "src/index.js"]
