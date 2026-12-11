FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=7777 \
    PARLEY_DATA=/data/rooms.json

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY bin ./bin
COPY src ./src
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 7777
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:7777/health || exit 1
CMD ["node", "bin/parley.js", "serve"]
