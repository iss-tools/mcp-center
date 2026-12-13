# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.12.3 --activate

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/electron/package.json apps/electron/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/plugin-sdk/package.json packages/plugin-sdk/package.json
COPY packages/mcp-kit/package.json packages/mcp-kit/package.json
COPY packages/core/package.json packages/core/package.json
COPY mcps/files/package.json mcps/files/package.json
COPY mcps/git/package.json mcps/git/package.json
COPY mcps/shell/package.json mcps/shell/package.json
COPY plugins/policy-guard/package.json plugins/policy-guard/package.json

RUN pnpm install --frozen-lockfile --ignore-scripts

COPY apps/server apps/server
COPY apps/web apps/web
COPY apps/worker apps/worker
COPY packages packages
COPY mcps mcps
COPY plugins plugins

RUN pnpm --filter '!@iss-ai/mcp-center-electron' -r build

FROM base AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git tini \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/electron/package.json apps/electron/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/plugin-sdk/package.json packages/plugin-sdk/package.json
COPY packages/mcp-kit/package.json packages/mcp-kit/package.json
COPY packages/core/package.json packages/core/package.json
COPY mcps/files/package.json mcps/files/package.json
COPY mcps/git/package.json mcps/git/package.json
COPY mcps/shell/package.json mcps/shell/package.json
COPY plugins/policy-guard/package.json plugins/policy-guard/package.json

RUN pnpm install --prod --frozen-lockfile --ignore-scripts

COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/plugin-sdk/dist packages/plugin-sdk/dist
COPY --from=builder /app/packages/mcp-kit/dist packages/mcp-kit/dist
COPY --from=builder /app/packages/core/dist packages/core/dist
COPY --from=builder /app/mcps/files/dist mcps/files/dist
COPY --from=builder /app/mcps/git/dist mcps/git/dist
COPY --from=builder /app/mcps/shell/dist mcps/shell/dist
COPY --from=builder /app/plugins/policy-guard/dist plugins/policy-guard/dist
COPY --from=builder /app/apps/server/dist apps/server/dist
COPY --from=builder /app/apps/worker/dist apps/worker/dist
COPY --from=builder /app/apps/web/dist apps/web/dist

RUN mkdir -p /data/mcp-center /workspace \
  && chown -R node:node /app /data/mcp-center /workspace

USER node

ENV NODE_ENV=production
ENV MCP_CENTER_HOME=/data/mcp-center
ENV MCP_CENTER_WORKSPACE=/workspace
ENV MCP_CENTER_UI_HOST=0.0.0.0
ENV MCP_CENTER_UI_PORT=8899
ENV MCP_CENTER_RELAY_HOST=0.0.0.0
ENV MCP_CENTER_RELAY_PORT=8787
ENV MCP_CENTER_UI_DIST=/app/apps/web/dist
ENV MCP_CENTER_RELAY_ENTRY=/app/apps/worker/dist/index.js

EXPOSE 8899 8787

VOLUME ["/data/mcp-center", "/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "import('node:http').then(({default:h})=>h.get({host:'127.0.0.1',port:process.env.MCP_CENTER_UI_PORT||8899,path:'/api/health'},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1)))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/dist/index.js", "--no-stdio"]
