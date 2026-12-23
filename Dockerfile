# Container image of the Factuarea Shopify app.
#
# Two stages, and the split is what makes the promise in `docs/SUBMISSION.md`
# section 4 ("the image contains what it should and nothing else") a property of
# the build rather than a habit. The builder has the TypeScript compiler, the test
# tree and the gate scripts; the runtime stage copies `dist/src` out of it and
# NOTHING else, so there is no way for a fixture, a gate or an environment file to
# reach the published image by being forgotten.
#
# `.dockerignore` is the first line of the same defence and is NOT interchangeable
# with this file: it decides what the daemon can see at all, which keeps the build
# context small and keeps a stray `.env` out of the builder too. This file is the
# load-bearing one, because it decides what leaves the builder.
#
# The base image is Alpine on the Node major this package declares in
# `engines.node`, named by version AND digest, and the workflows run that same
# version. Keeping them aligned matters: an image built on a runtime the package is
# not proven on would be a deployment nobody has tested. Move the version and the
# digest together; `test/runtimeVersion.test.ts` holds the other places to them.

# --------------------------------------------------------------------------
# Stage 1 — build
# --------------------------------------------------------------------------
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build

WORKDIR /app

# The manifest and the lockfile first, so this layer is cached until one of them
# changes. `npm ci` installs the lockfile EXACTLY — never a resolved range — which
# is what makes two builds of the same commit produce the same tree.
COPY package.json package-lock.json ./
# Install scripts do not run: no dependency of this package needs one.
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src

# Compiles `src/` to `dist/src/`. `tsconfig.json` lists `src`, `test` and
# `scripts` under `include`, and TypeScript only errors when the TOTAL input list
# is empty — so this build works with the two directories `.dockerignore` keeps
# out of the context, without a second configuration file that could drift from
# the one the tests use.
RUN npm run build

# --------------------------------------------------------------------------
# Stage 2 — runtime
# --------------------------------------------------------------------------
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS runtime

WORKDIR /app

# `--omit=dev` leaves the compiler, the test runner and everything else that only
# exists to produce the build behind. Today this package has ZERO runtime
# dependencies, so the step installs nothing — and it is here precisely because
# that is a fact about today: the day a dependency is added, this line already
# does the right thing instead of being remembered.
COPY package.json package-lock.json ./
# The security updates of the base packages are applied on top of the base image,
# and the package managers it ships are removed once used: nothing installs
# anything in a running container.
RUN apk upgrade --no-cache \
  && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

# The compiled application, and only that. No `test/`, no `scripts/`, no `docs/`,
# no `tsconfig.json`, no environment file.
COPY --from=build /app/dist/src ./dist/src

# Runs as the unprivileged `node` user the base image already provides, never as
# root. This app writes exactly one thing — the encrypted session files under
# `SESSION_STORE_DIR` — and that directory is supplied by the deployment as a
# durable mount owned by this user; nothing in the image is written to at runtime.
USER node

# Documents the default of `PORT` in `src/config/env.ts`. The deployment may set
# another one; the health check below reads the same variable so the two cannot
# disagree.
EXPOSE 8080

# Liveness only, and it reveals nothing: `/healthz` answers `ok` and never a
# version, a build, a configuration value or a store count. A health endpoint is
# unauthenticated by definition, so everything it says is said to everyone.
#
# Written with the runtime's own `fetch` rather than with `curl` or `wget`: adding
# either to the image would put a general-purpose HTTP client inside a container
# whose whole point is to hold nothing it does not need. `127.0.0.1` and not
# `localhost`, so the check does not depend on name resolution inside the
# container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# Exec form, so the process is PID 1 and receives SIGTERM directly. `src/index.ts`
# closes the listening socket on that signal; through a shell it would never see
# it, and every deployment would end in the runtime's kill timeout.
CMD ["node", "dist/src/index.js"]
