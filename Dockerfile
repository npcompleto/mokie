# syntax=docker/dockerfile:1

# ---------- build: compila la UI (servono le devDependencies) ----------
# Immagine base fissata per digest (build riproducibili): Dependabot apre una PR quando ne esce una nuova.
FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
RUN npm ci
COPY . .
RUN npm run build
# /data dell'immagine finale (che non ha una shell per crearla): vuota, la proprietà e i permessi li dà la COPY
RUN mkdir /data-empty

# ---------- deps: solo le dipendenze di runtime del server (+ @mokie/shared) ----------
FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
RUN npm ci --omit=dev -w @mokie/server --ignore-scripts && npm cache clean --force

# ---------- runtime ----------
# Distroless: solo Node e le librerie di sistema che usa (libc, libstdc++, libgcc), senza shell, apt, coreutils o npm.
# Molte meno CVE da scanner e superficie d'attacco minima; le correzioni arrivano con i rilasci dell'immagine
# (Dependabot propone il nuovo digest). Per il debug: `oc debug` o un container effimero, non `oc rsh`.
FROM gcr.io/distroless/nodejs26-debian13@sha256:a307edfda334371b461bf80568737212ebe54ce19db8d52a258b97b89d9350ed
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

# OpenShift esegue il container con un UID arbitrario ma sempre con GID 0: /app serve solo in lettura,
# /data (SQLite + WAL) deve essere scrivibile dal gruppo 0; la cache di tsx finisce in /tmp (1777).
COPY --from=build --chown=1000:0 --chmod=775 /data-empty /data

# utente non root numerico; su OpenShift viene sostituito dall'UID del namespace
USER 1000
VOLUME /data
EXPOSE 8080
# l'entrypoint dell'immagine è /nodejs/bin/node
CMD ["--import", "tsx", "packages/server/src/index.ts"]
