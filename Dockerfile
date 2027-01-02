FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000

FROM deps AS production-deps

RUN npm prune --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM deps AS builder

COPY tsconfig.docker.json tsconfig.webui.json vite.config.ts ./
COPY src ./src
RUN npm run build:docker

FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV TZ=Asia/Shanghai
ENV WEB_PORT=51417

COPY --from=production-deps /app/package.json /app/package-lock.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=builder /app/build/docker ./dist/

RUN mkdir -p /app/config

EXPOSE 51417

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD ["node", "-e", "const http=require('node:http');const req=http.get('http://127.0.0.1:'+(process.env.WEB_PORT||'51417')+'/api/auth/status',res=>process.exit(res.statusCode===200?0:1));req.setTimeout(2500,()=>{req.destroy();process.exit(1);});req.on('error',()=>process.exit(1));"]

CMD ["node", "dist/docker/index.js"]
