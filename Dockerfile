# One image: server, web app and command line. Holds no data and no secrets: the store, when one is
# configured, lives on a volume mounted at /data, and the server's own clones of repos, when plans
# are drafted on the server (plan.serverDraft), on another at /clones.
#
# Serving several organisations (docs/multi-tenancy.md): set RANGEFINDER_PLATFORM to a platform file
# mounted into the container (for example at /config/platform.yaml) and put store.path under /data.
# The platform store (platform.db), the platform audit log (platform-audit.jsonl), the tenants made
# on the Platform page (tenants/<id>.db) and every tenant's own store then all live on /data.
#
# Base images are pinned by digest so a build today and a build next month start from the same
# bytes (docs/supply-chain.md). The tag stays on the line for people and for Dependabot, which
# proposes a new digest when the tag moves. The line below says the digests have not been put in
# yet: run scripts/pin-base-images once with network access, which fills them in and removes it.
# base-image-pins: pending

FROM node:26-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
# git, for drafting plans on the server: the server clones the repos a plan is drafted from
# (docs/plan-check.md). Nothing else uses it. ca-certificates is what git's https needs to check
# who it is talking to; no ssh client, no git-lfs and nothing git only recommends is installed.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.28.0
# The licence asks that anyone who gets a copy of the software also gets its terms.
COPY --from=build /app/LICENSE ./LICENSE
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/packages ./packages
# The website is a workspace package the lockfile lists; only its manifest is needed for the install to match.
COPY --from=build /app/site/package.json ./site/package.json
COPY --from=build /app/config ./config
# Only what the command line and server need at run time. Source and build leftovers are removed afterwards.
RUN find packages -maxdepth 2 -name node_modules -exec rm -rf {} + \
  && pnpm install --prod --frozen-lockfile --filter "@rangefinder-dev/cli..." \
  && find packages -mindepth 2 -maxdepth 2 \( -name src -o -name '*.tsbuildinfo' -o -name 'tsconfig.json' \) -exec rm -rf {} + \
  && find packages -name node_modules -prune -o -name '*.map' -type f -exec rm -f {} + \
  && rm -rf packages/testing packages/e2e packages/jira-bootstrap packages/web/index.html packages/web/vite.config.ts packages/web/vitest.config.ts \
  && npm uninstall -g pnpm

ARG RANGEFINDER_VERSION=0.0.0-dev
ENV RANGEFINDER_VERSION=${RANGEFINDER_VERSION} \
    RANGEFINDER_STATIC_DIR=/app/packages/web/dist
# The demo config is the default only when nothing else says what to serve (the entrypoint decides).
# It is not set as RANGEFINDER_CONFIG here: a platform deployment gives RANGEFINDER_PLATFORM, and
# giving both a platform file and a config is refused.
COPY --from=build /app/scripts/docker-entrypoint.sh /usr/local/bin/rangefinder-entrypoint
RUN chmod 755 /usr/local/bin/rangefinder-entrypoint
# A named volume takes its owner from the directory it is mounted over: made here, for the user the
# app runs as, so that the store (docs/settings.md) can be made there.
# /clones is kept apart from /data on purpose: what a repo holds never sits beside the store.
RUN mkdir -p /data /clones && chown node:node /data /clones && chmod 700 /data /clones
EXPOSE 4400
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4400/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# /healthz says the process is up: restart the container if it fails. A proxy or orchestrator that
# sends traffic by readiness should call /readyz (docs/operations-multi-tenant.md).
ENTRYPOINT ["/usr/local/bin/rangefinder-entrypoint"]
CMD ["serve"]
