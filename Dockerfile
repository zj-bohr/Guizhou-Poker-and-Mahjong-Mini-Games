# 微信云托管源码部署默认读取仓库根目录 Dockerfile；构建上下文为仓库根目录。
FROM node:20-bookworm-slim AS deps
WORKDIR /app
ENV PRISMA_CLI_BINARY_TARGETS="native,debian-openssl-1.1.x,debian-openssl-3.0.x"
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/miniprogram/package.json apps/miniprogram/package.json
COPY apps/server/prisma apps/server/prisma
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY apps/server apps/server
RUN npm run build -w apps/server

FROM node:20-bookworm-slim AS prod-deps
WORKDIR /app
ENV PRISMA_CLI_BINARY_TARGETS="native,debian-openssl-1.1.x,debian-openssl-3.0.x"
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/miniprogram/package.json apps/miniprogram/package.json
COPY apps/server/prisma apps/server/prisma
RUN npm ci --omit=dev --no-audit --no-fund && npm run db:generate -w apps/server

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=node:node /app/apps/server/prisma ./apps/server/prisma
COPY --from=build --chown=node:node /app/apps/server/package.json ./apps/server/package.json

USER node
WORKDIR /app/apps/server
EXPOSE 3000
ENV PORT=3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "set -e; if [ \"$RUN_MIGRATIONS_ON_START\" = \"true\" ]; then npm run db:migrate:deploy; fi; exec node dist/main.js"]
