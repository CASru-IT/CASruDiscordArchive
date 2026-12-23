FROM rust:1.86.0-slim-bookworm AS rust

# Independent of the Node.js stages, so both build at the same time.
FROM rust AS native
WORKDIR /app/packages/zipper
COPY packages/zipper/Cargo.toml packages/zipper/Cargo.lock ./
COPY packages/zipper/src ./src
RUN cargo build --release --locked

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
COPY packages/zipper/package.json packages/zipper/
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile

FROM dependencies AS source
COPY . .

FROM dependencies AS toolchain
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup PATH=/usr/local/cargo/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

FROM toolchain AS development
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client socat sudo \
    && echo 'node ALL=(root) NOPASSWD:ALL' > /etc/sudoers.d/node \
    && rustup component add clippy rustfmt \
    && pnpm exec playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*
ENV CARGO_HOME=/home/node/.cargo CI=false
RUN mkdir -p /home/node/.cargo && chown node:node /home/node/.cargo

FROM toolchain AS check
COPY . .
RUN pnpm check

FROM source AS local
# Set only for the disposable image that measures Gherkin coverage.
ARG COVERAGE=
RUN pnpm build && if [ -n "$COVERAGE" ]; then pnpm build:maps; fi && mkdir /attachments && chown node:node /attachments
COPY --from=native /app/packages/zipper/target/release/zipper packages/zipper/target/release/zipper
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM nginx:1.29.3-alpine AS web
COPY --from=local /app/apps/web/dist /usr/share/nginx/html

FROM local AS bot-release
CMD ["node", "apps/bot/dist/main.js"]

FROM local AS api-release
CMD ["node", "apps/api/dist/main.js"]

FROM web AS web-release
COPY infra/web.conf /etc/nginx/conf.d/default.conf
