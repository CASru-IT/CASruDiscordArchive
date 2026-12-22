FROM node:24.24.0-bookworm-slim AS dependencies
WORKDIR /app
ENV CI=true TURBO_TELEMETRY_DISABLED=1
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/bot/package.json apps/bot/
COPY apps/web/package.json apps/web/
COPY packages/api-client/package.json packages/api-client/
COPY packages/archive/package.json packages/archive/
COPY packages/backfill/package.json packages/backfill/
COPY packages/db/package.json packages/db/
COPY packages/scope/package.json packages/scope/
COPY packages/search/package.json packages/search/
COPY packages/simulator/package.json packages/simulator/
COPY packages/tsconfig/package.json packages/tsconfig/
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile

FROM dependencies AS source
COPY . .

FROM source AS check
RUN pnpm check

FROM source AS local
# Set only for the disposable image that measures Gherkin coverage.
ARG COVERAGE=
RUN pnpm build && if [ -n "$COVERAGE" ]; then pnpm build:maps; fi && mkdir /attachments && chown node:node /attachments
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM nginx:1.29.3-alpine AS web
COPY --from=local /app/apps/web/dist /usr/share/nginx/html
