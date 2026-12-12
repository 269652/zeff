# syntax=docker/dockerfile:1
#
# Zeff in a container: the pages, the sync host, the work host (one container: they share the database) and the knowledge servers
# (one container each) — built here from the repository. The AI CLIs the workers run are in it too: Claude Code, GitHub Copilot CLI,
# Codex. The automation browser stays on the host (scripts/chrome-bridge.mjs).
#
#   node scripts/app-docker.mjs --build          (the launcher does it when a service is switched to Docker)
#
# The pages are built the way `npm run build` does it (scripts/build.mjs: webpack, one worker, a heap of 4 GB): 8 GB of memory for
# Docker are enough. (Turbopack's build took more than 16 GB and brought Docker Desktop down.)
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm AS build
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# (the builds' caches are kept for the next image: an update builds only what changed)
RUN --mount=type=cache,id=zeff-next,target=/app/.next/cache node scripts/integrations.mjs && node scripts/build.mjs
RUN --mount=type=cache,id=zeff-next-knowledge,target=/app/knowledge/.next/cache ZEFF_SKIP_TYPECHECK=1 npx next build --webpack knowledge
# The sync host runs from a build folder of its own (what `npm run deploy` does): a copy without the cache.
RUN mkdir .next-sync \
 && for f in $(ls -A .next | grep -v -e '^cache$' -e '^dev$'); do cp -r ".next/$f" ".next-sync/$f"; done
# (and the empty database the build made: a new Zeff starts with none)
RUN rm -rf .next/cache knowledge/.next/cache data knowledge/data

FROM node:${NODE_VERSION}-bookworm AS run
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates curl tini ripgrep python3 \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code @github/copilot @openai/codex
RUN git config --system --add safe.directory '*' \
 && git config --system core.fileMode false \
 && git config --system core.autocrlf input
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data /home/node/.claude && chown -R node:node /app/data /home/node
USER node
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    ZEFF_DOCKER=1 \
    HOME=/home/node
EXPOSE 9333 9555
ENTRYPOINT ["tini", "--"]
CMD ["node", "docker/supervisor.mjs"]
