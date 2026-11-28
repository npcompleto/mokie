# syntax=docker/dockerfile:1

# ---------- build: compila la UI (servono le devDependencies) ----------
# Immagine base fissata per digest (build riproducibili): Dependabot apre una PR quando ne esce una nuova.
FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
RUN npm ci
COPY . .
RUN npm run build

# ---------- deps: solo le dipendenze di runtime del server (+ @mokie/shared) ----------
FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
RUN npm ci --omit=dev -w @mokie/server --ignore-scripts && npm cache clean --force

# ---------- runtime ----------
FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
LABEL org.opencontainers.image.title="Mokie" \
      org.opencontainers.image.description="Mock server con stato condiviso, proxy passthrough e flussi interattivi" \
      org.opencontainers.image.source="https://github.com/npcompleto/mokie" \
      io.k8s.display-name="Mokie" \
      io.k8s.description="Mock server con stato condiviso, proxy passthrough e flussi interattivi" \
      io.openshift.expose-services="8080:http"

WORKDIR /app
ENV NODE_ENV=production \
    MOKIE_HOST=0.0.0.0 \
    MOKIE_PORT=8080 \
    MOKIE_DB_PATH=/data/mokie.db \
    HOME=/tmp

COPY --from=deps  --chown=1000:0 /app/package.json ./
COPY --from=deps  --chown=1000:0 /app/node_modules ./node_modules
COPY --from=build --chown=1000:0 /app/packages/shared/package.json ./packages/shared/
COPY --from=build --chown=1000:0 /app/packages/shared/src ./packages/shared/src
COPY --from=build --chown=1000:0 /app/packages/server/package.json ./packages/server/
COPY --from=build --chown=1000:0 /app/packages/server/src ./packages/server/src
COPY --from=build --chown=1000:0 /app/packages/ui/dist ./packages/ui/dist

# - correzioni di sicurezza Debian uscite dopo la build dell'immagine base (la build fallisce se i mirror non rispondono);
# - OpenShift esegue il container con un UID arbitrario ma sempre con GID 0: /app serve solo in lettura,
#   /data (SQLite + WAL) deve essere scrivibile dal gruppo 0; la cache di tsx finisce in /tmp;
# - npm/npx non servono a runtime: rimuoverli riduce la superficie d'attacco e le CVE segnalate dagli scanner.
RUN apt-get update --error-on=any \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data \
 && chown 1000:0 /data \
 && chmod 2775 /data \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm

# utente non root numerico (l'utente "node" dell'immagine base); su OpenShift viene sostituito dall'UID del namespace
USER 1000
VOLUME /data
EXPOSE 8080
CMD ["node", "--import", "tsx", "packages/server/src/index.ts"]
