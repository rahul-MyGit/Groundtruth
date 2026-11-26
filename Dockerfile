FROM node:22.23.2-bookworm-slim AS workspace
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.23.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY tests/integration/package.json tests/integration/
RUN pnpm install --frozen-lockfile
COPY . .

FROM workspace AS services
RUN pnpm --filter '@lomi/api...' --filter '@lomi/worker...' build

FROM services AS init
CMD ["sh", "-c", "pnpm migrate && pnpm --filter @lomi/db seed"]

FROM services AS api
ENV API_HOST=0.0.0.0
EXPOSE 3001
CMD ["node", "apps/api/dist/index.js"]

FROM services AS worker
CMD ["node", "apps/worker/dist/index.js"]

FROM workspace AS web
ENV API_ORIGIN=http://api:3001 NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter '@lomi/web...' build
EXPOSE 3000
CMD ["node", "apps/web/node_modules/next/dist/bin/next", "start", "apps/web", "--hostname", "0.0.0.0"]
