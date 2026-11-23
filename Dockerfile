# One image: server, web app and command line. Holds no data and no secrets: the store, when one is
# configured, lives on a volume mounted at /data.
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:${NODE_VERSION}-slim
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g pnpm@10.28.0
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/config ./config
# Only what the command line and server need at run time. Source and build leftovers are removed afterwards.
RUN find packages -maxdepth 2 -name node_modules -exec rm -rf {} + \
  && pnpm install --prod --frozen-lockfile --filter "@rangefinder-dev/cli..." \
  && find packages -mindepth 2 -maxdepth 2 \( -name src -o -name '*.tsbuildinfo' -o -name 'tsconfig.json' \) -exec rm -rf {} + \
  && rm -rf packages/testing packages/web/index.html packages/web/vite.config.ts packages/web/vitest.config.ts \
  && npm uninstall -g pnpm

ARG RANGEFINDER_VERSION=0.0.0-dev
ENV RANGEFINDER_VERSION=${RANGEFINDER_VERSION} \
    RANGEFINDER_CONFIG=/app/config/demo.docker.yaml \
    RANGEFINDER_STATIC_DIR=/app/packages/web/dist
# A named volume takes its owner from the directory it is mounted over: made here, for the user the
# app runs as, so that the store (docs/settings.md) can be made there.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
EXPOSE 4400
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4400/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "/app/packages/cli/dist/bin.js"]
CMD ["serve"]
