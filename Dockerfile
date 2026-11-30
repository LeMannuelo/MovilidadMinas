# Imagen para llevar el servidor a una VM sin cambiar código (ver "Hosting" en CLAUDE.md).
#   docker build -t intercampus .
#   docker run -p 3000:3000 -v intercampus-logs:/app/logs -e UMBRAL_ALERTA_S=30 intercampus
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Primero solo las dependencias: Docker reutiliza esta capa mientras package*.json no cambie.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public
COPY data ./data

ENV PORT=3000 \
    LOG_DIR=/app/logs
RUN mkdir -p /app/logs && chown node:node /app/logs
VOLUME ["/app/logs"]
EXPOSE 3000

USER node
CMD ["node", "server/index.js"]
