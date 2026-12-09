<p align="center"><img src="assets/mokie-mark.svg" width="96" alt="Mokie"></p>

# Mokie モキ

📖 **Documentazione:** https://npcompleto.github.io/mokie/

Mock server per API HTTP con **stato condiviso e persistente**, **proxy passthrough** verso i backend reali,
**ispezione del traffico** e **flussi interattivi** (pagine con CTA che reindirizzano al client).

```
                 ┌─ /_admin/        UI di amministrazione
                 ├─ /_admin/api/*   API REST + eventi live (SSE)
client ──► :8080 ┼─ /__mokie/p/*    pagine interattive dei flussi
                 └─ tutto il resto  motore mock ──(nessun mock attivo)──► backend reale
                                    └─ SQLite: mock, stato, sessioni, traffico
```

Per default tutto passa da **una sola porta**. I prefissi `/_admin/` e `/__mokie/` sono riservati a Mokie e non vengono mai
inoltrati ai backend; ogni altro path (incluso `/api/...`) appartiene alle tue API.
Se l'amministrazione va protetta, può essere spostata su una porta separata: vedi
[Proteggere l'amministrazione](#proteggere-lamministrazione).

## Avvio rapido

Requisiti: Node.js ≥ 24 (usa il modulo integrato `node:sqlite`).

```bash
npm install
npm run dev          # server su :8080 (con watch) + UI Vite su http://localhost:5173/_admin/
```

In produzione:

```bash
npm run build        # compila la UI in packages/ui/dist
npm start            # UI servita su http://localhost:8080/_admin/
```

Con Docker: `docker compose up --build` (dati nel volume `mokie-data`).

L'immagine gira come utente non root (UID 1000, gruppo 0) ed è compatibile con OpenShift, che assegna un UID
arbitrario sempre con GID 0: `/data` è scrivibile dal gruppo 0, il resto di `/app` è in sola lettura.
Se hai un volume creato con un'immagine precedente (che girava come root), correggi i permessi una volta:
`docker run --rm -v mokie_mokie-data:/data busybox sh -c 'chown -R 1000:0 /data && chmod -R g=u /data'`.

L'immagine finale è basata su [distroless](https://github.com/GoogleContainerTools/distroless) (`nodejs26-debian13`,
fissata per digest): contiene solo Node, le librerie di sistema che usa, il server con le sue dipendenze di runtime e la UI
compilata. Niente shell, `apt`, coreutils o `npm`: meno superficie d'attacco e molte meno CVE segnalate dagli scanner.
Per il debug su OpenShift si usa `oc debug` o un container effimero (`oc rsh` non funziona, non c'è una shell).

**CI** (`.github/workflows/ci.yml`): a ogni push e pull request esegue `npm audit` sulle dipendenze di runtime, typecheck,
test e build della UI; poi costruisce l'immagine e la analizza con [Trivy](https://trivy.dev). La build fallisce se ci
sono vulnerabilità HIGH o CRITICAL **con una correzione disponibile**. In *Security → Code scanning* arrivano solo le
vulnerabilità con una correzione disponibile, quindi ogni segnalazione è qualcosa da fare; il report completo (tutte le
severità, anche senza correzione) è scaricabile come artifact `trivy-full-report` di ogni esecuzione. Su `main` e sui tag `v*` l'immagine viene pubblicata su `ghcr.io/npcompleto/mokie`
(tag `sha-…`, `main`, `X.Y.Z`, `X.Y`, e `latest` sull'ultimo tag `v*`) e, se configurato, anche su Docker Hub con gli
stessi tag. Per attivare Docker Hub, in *Settings → Secrets and variables → Actions* del repository:

- variabile `DOCKERHUB_REPO`: il repository su Docker Hub, ad esempio `utente/mokie`;
- secret `DOCKERHUB_USERNAME`: l'utente Docker Hub;
- secret `DOCKERHUB_TOKEN`: un [access token](https://app.docker.com/settings/personal-access-tokens) con permesso
  *Read & Write* (non la password).

Senza la variabile `DOCKERHUB_REPO` la pubblicazione su Docker Hub viene saltata.

**Release.** Sui tag `v*`, quando test, immagine, Trivy e pubblicazione sono tutti verdi, la CI crea la release su
GitHub: i comandi `docker pull` della versione e l'elenco delle PR dall'ultimo tag. Se il tag è annotato, il suo messaggio
apre le note (`git tag -a v0.5.0 -m "…"`); un tag con suffisso (`v1.0.0-rc.1`) diventa una pre-release. Se un job
fallisce la release non viene creata; se esiste già (scritta a mano o rilancio della CI) non viene toccata. Dependabot propone ogni settimana gli aggiornamenti di dipendenze npm, immagine
base e GitHub Actions.

| Variabile | Default | Significato |
|---|---|---|
| `MOKIE_PORT` | `8080` | la porta a cui puntano i client; ospita anche la UI su `/_admin/`, se non è impostata `MOKIE_ADMIN_PORT` |
| `MOKIE_HOST` | `localhost` | interfaccia di ascolto (solo loopback, IPv4 e IPv6); l'immagine Docker usa `0.0.0.0` |
| `MOKIE_DB_PATH` | `data/mokie.db` | file SQLite |
| `MOKIE_PUBLIC_URL` | — | base degli URL delle pagine di flusso (altrimenti viene ricavata dall'header `Host`) |
| `MOKIE_ADMIN_PORT` | — | porta separata per UI e API di amministrazione ([dettagli](#proteggere-lamministrazione)); se non impostata tutto resta su `MOKIE_PORT` |
| `MOKIE_ADMIN_HOST` | `127.0.0.1` | interfaccia di ascolto della porta admin (solo con `MOKIE_ADMIN_PORT`) |
| `MOKIE_ADMIN_ALLOWED_HOSTS` | — | nomi host con cui si può aprire l'amministrazione, oltre a loopback, IP e host dell'URL pubblico ([dettagli](#host-e-origini-ammessi)) |
| `MOKIE_TLS_CERT` | — | certificato in formato PEM (con l'eventuale catena): la porta `MOKIE_PORT` risponde in HTTPS ([dettagli](#https)) |
| `MOKIE_TLS_KEY` | — | chiave privata PEM del certificato; va impostata insieme a `MOKIE_TLS_CERT` |

Per provare subito il flusso di pagamento: **Impostazioni → Importa** `examples/payment-flow.json`.

## Proteggere l'amministrazione

La UI e le API di amministrazione **non hanno autenticazione** e permettono di modificare mock, stato e script
(che girano in `node:vm`, non in una sandbox di sicurezza). Finché Mokie gira in locale non è un problema; quando è
installato su un server o su un cluster condiviso conviene metterlo dietro un proxy di autenticazione, per esempio
un sidecar [`oauth-proxy`](https://github.com/openshift/oauth-proxy) su OpenShift.

Mokie applica sempre due protezioni di base: accetta l'amministrazione solo su
[host e origini ammessi](#host-e-origini-ammessi) e, fuori da un container, ascolta solo su loopback. Non sono però
un'autenticazione: chi raggiunge la porta può usare l'amministrazione.

### Host e origini ammessi

Senza questo controllo un sito malevolo aperto nel browser di chi usa Mokie potrebbe, con il *DNS rebinding*,
far puntare un proprio nome a `127.0.0.1` e usare l'amministrazione (e quindi eseguire script sul PC). Per questo le
richieste a `/_admin/` vengono accettate solo se l'header `Host` è uno di questi:

- `localhost` e i suoi sottodomini (`*.localhost`);
- un indirizzo IP (`127.0.0.1`, `[::1]`, `192.168.1.20`, …): un sito esterno non può far inviare al browser un IP come host;
- l'host di `MOKIE_PUBLIC_URL` o dell'URL pubblico impostato in **Impostazioni** (anche se cambiato a runtime);
- i nomi elencati in `MOKIE_ADMIN_ALLOWED_HOSTS`, separati da virgola o spazio. Un nome che inizia con un punto vale
  anche per i sottodomini (`.apps.example.com`); `*` disattiva il controllo.

Le richieste che modificano dati (`POST`, `PUT`, `PATCH`, `DELETE`) che arrivano da un browser devono inoltre avere un
header `Origin` ammesso con le stesse regole; le richieste senza `Origin` (curl, script di CI) non sono toccate.
Le richieste rifiutate ricevono **403** con un messaggio che indica cosa configurare:

```bash
# Mokie su un server raggiunto come http://mokie-dev:8080
MOKIE_ADMIN_ALLOWED_HOSTS=mokie-dev npm start
```

Le risposte dell'amministrazione hanno anche header di sicurezza: `Content-Security-Policy` (solo risorse dalla
stessa origine, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
`Cross-Origin-Resource-Policy` e `Cross-Origin-Opener-Policy`.

Mock, proxy e pagine di flusso non sono interessati da questi controlli.

### Porta separata

Con una sola porta un proxy di autenticazione si può aggirare: chiunque raggiunga la porta dei mock (un altro pod del cluster,
un `port-forward`, una route configurata male) raggiunge anche `/_admin/`. Per questo l'amministrazione può essere
servita da una **porta separata**, in ascolto per default solo su loopback.

```
                 ┌─ /__mokie/p/*    pagine interattive dei flussi
client ──► :8080 ┼─ /_admin/*       404 (riservato, mai inoltrato ai backend)
                 └─ tutto il resto  motore mock ──► backend reale

auth proxy ──► 127.0.0.1:9090 ─ /_admin/  UI + API + eventi live (SSE)
```

Si attiva con `MOKIE_ADMIN_PORT`:

```bash
MOKIE_ADMIN_PORT=9090 npm start
#   Proxy / mock  → http://localhost:8080
#   Admin UI      → http://127.0.0.1:9090/_admin/   (porta separata: /_admin/ sulla 8080 risponde 404)
```

| Variabile | Default | Significato |
|---|---|---|
| `MOKIE_ADMIN_PORT` | — | attiva la porta separata; deve essere diversa da `MOKIE_PORT` (altrimenti Mokie non si avvia) |
| `MOKIE_ADMIN_HOST` | `127.0.0.1` | interfaccia della porta admin; con `127.0.0.1` è raggiungibile solo da processi nello stesso host o pod |

Senza `MOKIE_ADMIN_PORT` il comportamento è quello di sempre: una sola porta, admin su `/_admin/`.

### Comportamento

| | porta dei mock (`MOKIE_PORT`) | porta admin (`MOKIE_ADMIN_PORT`) |
|---|---|---|
| `/_admin`, `/_admin/*` | **404** con qualsiasi metodo, mai inoltrato ai backend | UI, API REST, eventi SSE |
| `/__mokie/p/*` (pagine di flusso) | servite | 404 |
| `/__mokie/health` | 200 (da usare per le probe) | 404 |
| `/` | motore mock / backend | redirect a `/_admin/` |
| ogni altro path | motore mock / backend | 404, mai inoltrato |

- Il prefisso `/_admin/` è lo stesso su entrambe le configurazioni: la UI non cambia e il proxy di autenticazione
  inoltra i path così come sono.
- Mock, stato e traffico sono condivisi: le richieste che arrivano sulla porta dei mock compaiono in tempo reale nella
  pagina **Traffico** della porta admin.
- Gli URL generati dall'amministrazione (sessioni di prova delle pagine di flusso, pulsante **Chiama**) usano l'host
  della richiesta, sostituendo la porta admin con quella dei mock: aprendo la UI su `localhost:9090` i link puntano a
  `localhost:8080`. Se è impostata `MOKIE_PUBLIC_URL` (o l'URL pubblico in **Impostazioni**), questa ha la precedenza.
- `GET /_admin/api/health` restituisce anche `adminPort`.

### Esempi

**OpenShift con oauth-proxy come sidecar.** Mokie e il proxy stanno nello stesso pod: il Service espone solo la porta
dei mock e quella del proxy, la porta admin resta su loopback. Usa **un hostname dedicato** per l'amministrazione
(es. `mokie-admin.apps.example.com`) e non una route `/_admin` sullo stesso host dei mock: le risposte dei mock e dei
backend sono contenuti arbitrari e, sulla stessa origine, potrebbero usare la sessione dell'amministrazione.

```yaml
containers:
  - name: mokie
    env:
      - { name: MOKIE_ADMIN_PORT, value: "9090" }          # MOKIE_ADMIN_HOST resta 127.0.0.1
      - { name: MOKIE_PUBLIC_URL, value: "https://mokie.apps.example.com" }
      - { name: MOKIE_ADMIN_ALLOWED_HOSTS, value: "mokie-admin.apps.example.com" }
    ports: [{ name: http, containerPort: 8080 }]          # 9090 non va esposta
  - name: oauth-proxy
    # stessa versione minor del cluster (qui OpenShift 4.19): dalla 4.15 l'immagine è la variante -rhel9
    image: registry.redhat.io/openshift4/ose-oauth-proxy-rhel9:v4.19
    args:
      - --provider=openshift
      - --upstream=http://127.0.0.1:9090
      - --proxy-prefix=/_admin/oauth                       # callback OAuth: /_admin/oauth/callback
      - --http-address=:4180
      # ... service account, cookie secret, regole di accesso
    ports: [{ name: proxy, containerPort: 4180 }]
```

Due route: `mokie.apps.example.com` → porta 8080 (mock, proxy, flussi) e `mokie-admin.apps.example.com` → porta 4180
del proxy (amministrazione).

L'immagine di oauth-proxy va tenuta allineata al cluster: la versione minor uguale a quella di OpenShift è l'unica
combinazione supportata da Red Hat, e le versioni vecchie (es. `ose-oauth-proxy:v4.14`) non ricevono più tutte le
correzioni di sicurezza. Il tag `v4.19` segue le z-stream: Red Hat lo ricostruisce con le correzioni, quindi basta un
riavvio del pod (con `imagePullPolicy: Always`) per prendere l'ultima build. Se preferisci fissarla per digest, lo stato
di sicurezza di ogni build è nel [Red Hat Ecosystem Catalog](https://catalog.redhat.com/software/containers/openshift4/ose-oauth-proxy-rhel9/652809b7ad45c632d2163eed).
Quando aggiorni il cluster, aggiorna anche il tag.

**Accesso temporaneo senza proxy.** Con `oc port-forward` (o `kubectl port-forward`) si raggiunge la porta admin
del pod; l'autorizzazione è quella del cluster (`pods/portforward`):

```bash
oc port-forward deploy/mokie 9090:9090
# → http://localhost:9090/_admin/
```

**Docker.** Dentro un container il loopback non è raggiungibile dall'host: la porta admin va messa in ascolto su
`0.0.0.0` e pubblicata solo sul loopback dell'host.

```yaml
services:
  mokie:
    ports:
      - "8080:8080"               # mock/proxy
      - "127.0.0.1:9090:9090"     # admin, solo da questa macchina
    environment:
      - MOKIE_HOST=0.0.0.0
      - MOKIE_ADMIN_PORT=9090
      - MOKIE_ADMIN_HOST=0.0.0.0
```

## HTTPS

Per default Mokie risponde in HTTP e l'HTTPS si termina davanti (Route OpenShift `edge`, ingress, nginx…). Per avere
il traffico cifrato fino a Mokie, ad esempio con una Route `reencrypt` o `passthrough`, basta indicare certificato e chiave:

```bash
MOKIE_TLS_CERT=/etc/tls/tls.crt MOKIE_TLS_KEY=/etc/tls/tls.key npm start
```

- In HTTPS risponde la porta `MOKIE_PORT`, cioè mock, proxy, pagine di flusso e, se non c'è una porta separata,
  l'amministrazione. Sulla stessa porta non si accetta più HTTP in chiaro.
- La porta separata `MOKIE_ADMIN_PORT` resta in HTTP: è pensata per il loopback del pod, dietro oauth-proxy o un
  `port-forward`. Gli URL generati dall'amministrazione (pulsante **Chiama**, sessioni di prova) usano comunque `https://`.
- Certificato e chiave vengono controllati all'avvio: file mancanti, PEM non valido o una chiave che non corrisponde al
  certificato fermano Mokie con un errore.
- **Rinnovo senza riavvio.** Mokie controlla i file ogni minuto e, se cambiano, carica il nuovo certificato per le nuove
  connessioni. Se la nuova coppia non è valida (per esempio è stata letta a metà aggiornamento) resta in uso quella
  precedente e Mokie riprova al controllo successivo.
- Verso i backend non cambia niente: chiamano Mokie in HTTPS, Mokie aggiunge `X-Forwarded-Proto: https`.

**OpenShift con i serving certificate.** OpenShift genera un certificato per il Service, firmato dalla CA del cluster, e
lo rinnova da solo; il router si fida già di quella CA, quindi la Route `reencrypt` non ha bisogno di altro.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: mokie
  annotations:
    service.beta.openshift.io/serving-cert-secret-name: mokie-tls   # crea il Secret con tls.crt e tls.key
spec:
  ports: [{ name: https, port: 8443, targetPort: 8443 }]
---
# nel Deployment
containers:
  - name: mokie
    env:
      - { name: MOKIE_PORT, value: "8443" }
      - { name: MOKIE_TLS_CERT, value: /etc/tls/tls.crt }
      - { name: MOKIE_TLS_KEY, value: /etc/tls/tls.key }
      - { name: MOKIE_PUBLIC_URL, value: "https://mokie.apps.example.com" }
    volumeMounts: [{ name: tls, mountPath: /etc/tls, readOnly: true }]
volumes:
  - { name: tls, secret: { secretName: mokie-tls } }
---
apiVersion: route.openshift.io/v1
kind: Route
metadata:
  name: mokie
spec:
  host: mokie.apps.example.com
  to: { kind: Service, name: mokie }
  port: { targetPort: https }
  tls: { termination: reencrypt, insecureEdgeTerminationPolicy: Redirect }
```

I client esterni vedono il certificato del router; quello del Service serve solo tra router e pod. Con una Route
`passthrough` invece i client vedono direttamente il certificato di Mokie, che deve quindi valere per il nome pubblico.

### Certificato self-signed

Senza un certificato a disposizione, l'HTTPS si attiva dalla console: **Impostazioni → HTTPS**, interruttore
**HTTPS con certificato self-signed**, i nomi con cui i client chiamano Mokie e **Salva**. Non servono variabili
d'ambiente né riavvii.

- Mokie genera una chiave EC P-256 e un certificato valido 825 giorni per `localhost`, `127.0.0.1`, `::1` e i nomi
  indicati (anche IP e wildcard come `*.apps.example.com`). Li salva in `tls/` accanto al database (`/data/tls`
  nell'immagine), insieme all'impostazione: con un volume persistente sopravvivono ai riavvii.
- La porta risponde **sia in HTTPS sia in HTTP**: Mokie riconosce il protocollo dal primo byte della connessione. I client
  che non usano HTTPS continuano a funzionare e la console resta raggiungibile anche se il browser non si fida ancora del
  certificato.
- Il certificato cambia solo se modifichi i nomi, se premi **Rigenera certificato** (nuova chiave) o, da solo, 30 giorni
  prima della scadenza: in questi casi i client devono scaricarlo di nuovo. Disattivando l'HTTPS il certificato resta
  salvato e viene riusato alla riattivazione.
- Nella stessa sezione si vedono nomi, scadenza e impronta SHA-256 e si scarica il certificato, in PEM (`.crt`) o DER
  (`.cer`). Lo stesso file è su `GET /_admin/api/tls/certificate` (`?format=der` per il DER). La chiave privata non si
  scarica mai.
- I client non si fidano di un certificato self-signed finché non lo importano: `curl --cacert mokie.crt`,
  `keytool -importcert -alias mokie -file mokie.crt -keystore truststore.jks`, `NODE_EXTRA_CA_CERTS=mokie.crt`, oppure il
  portachiavi del sistema.
- Con `MOKIE_TLS_CERT`/`MOKIE_TLS_KEY` impostate vale il certificato da file: la sezione lo mostra e lo fa scaricare, ma
  non si modifica dalla console.

Su OpenShift, con una Route `reencrypt` il router deve fidarsi del certificato di Mokie: tra i nomi metti quello del
Service (es. `mokie.mio-namespace.svc`) e incolla il certificato scaricato nella Route.

```yaml
apiVersion: route.openshift.io/v1
kind: Route
metadata:
  name: mokie
spec:
  to: { kind: Service, name: mokie }
  port: { targetPort: http }
  tls:
    termination: reencrypt
    destinationCACertificate: |
      -----BEGIN CERTIFICATE-----
      ...contenuto di mokie.crt scaricato da Impostazioni → HTTPS...
      -----END CERTIFICATE-----
```

Con una Route `passthrough` i client vedono direttamente questo certificato: tra i nomi va quello pubblico della Route.

## Concetti

### Backend
Ogni richiesta senza un mock attivo viene inoltrata così com'è al backend corrispondente: prima per header `Host`,
poi per prefisso di path più lungo (con rimozione del prefisso opzionale). Se nessun backend corrisponde si risponde 404 o 502
(configurabile).

I backend `https://` vengono verificati come in un browser: un certificato self-signed, scaduto o di un altro host
fa rispondere 502 con un suggerimento. Per un ambiente di test si può attivare **Ignora gli errori del certificato TLS**
sul backend (`insecureTls` nelle API e nell'export): la connessione resta cifrata, ma non si verifica più con chi si parla.
Se il backend usa una CA interna, l'alternativa più sicura è farla conoscere a Mokie con la variabile standard di Node
`NODE_EXTRA_CA_CERTS=/percorso/ca.pem`, che vale per tutti i backend e lascia attiva la verifica.

### Mock
Un mock è definito da **metodo + path** (`/orders/:id`, `/files/*`, oppure una regex che inizia con `^`), da
**condizioni** di attivazione (tutte in AND oppure almeno una in OR) e da una **risposta**.
I mock sono valutati in ordine di priorità: vince il primo che corrisponde; se nessuno corrisponde la richiesta va al backend.

Condizioni disponibili: `header`, `query`, `cookie`, `param`, `body` (JSONPath, es. `$.user.id`), `state` (percorso nello
stato condiviso, es. `orders.{{params.id}}.status`) e `script` (espressione JS). Operatori: `equals`, `notEquals`,
`contains`, `notContains`, `regex`, `exists`, `notExists`, `gt`, `lt`, `hasItem`, `notHasItem`. Chiavi e valori accettano template.
`hasItem` è vero se il valore è una lista (o un oggetto di record) con un elemento che corrisponde al criterio,
es. `state` · `pagamenti.{{headers.personid}}` · `hasItem` · `{"titleid":"{{body.titleid}}"}`.

#### Modalità "arricchisci"
Di default un mock **sostituisce** la risposta. In modalità **arricchisci** la richiesta va comunque al backend e il mock
modifica la sua risposta:

- **Unisci** (default): il body del mock è un JSON unito a quello del backend, campo per campo negli oggetti (liste e
  valori vengono sostituiti); `"$remove"` cancella un campo. Con il body vuoto la risposta del backend resta invariata.
- **Sostituisci**: il body del mock diventa la risposta e usa i dati del backend, es. `{"data": {{json backend.body}}}`.
- Gli header del mock vengono aggiunti o sovrascritti (valore vuoto = rimuovi). Gli altri header e lo status restano
  quelli del backend, salvo disattivare *Mantieni lo status del backend*.
- Template, effetti e script vedono `backend.status`, `backend.headers`, `backend.body`. Uno script può modificare
  `backend.body` direttamente e non restituire nulla.
- Se il backend risponde 4xx/5xx la sua risposta passa invariata e gli effetti non vengono applicati (disattivabile con
  *Non arricchire gli errori*).

```json
{ "label": "{{backend.body.name}} ({{headers.personid}})", "promo": {"active": true}, "internalId": "$remove" }
```

Le **collection** raggruppano i mock in scenari attivabili/disattivabili in blocco.

### Stato condiviso
Un unico documento JSON, persistito su SQLite e condiviso da tutti i mock e dalle pagine di flusso. Si modifica con gli
**effetti** dichiarativi del mock, dagli script o a mano dalla UI:

| Effetto | Percorso | Valore |
|---|---|---|
| `set` / `merge` | chiave | valore JSON / oggetto da unire |
| `incr` | chiave numerica | incremento (default 1) |
| `push` | lista | elemento da aggiungere |
| `remove` | chiave | — |
| `pull` | lista | criterio: toglie gli elementi che corrispondono, es. `{"titleid":"{{body.titleid}}"}` |
| `update` | lista | criterio (campo *dove*) + modifiche da unire agli elementi che corrispondono, es. `{"status":"PAID"}` |

Un criterio oggetto corrisponde agli elementi che contengono tutti i suoi campi (`{"titleid":"1"}`); i valori sono
confrontati come stringhe, quindi `"123"` corrisponde a `123`.

Gli effetti vengono applicati *prima* di generare la risposta, che vede quindi lo stato aggiornato.
Gli snapshot permettono di salvare e ripristinare lo stato (es. prima di una suite di test).

I segmenti `__proto__`, `constructor` e `prototype` sono riservati nei percorsi di stato: i percorsi sono spesso
template con dati della richiesta (`orders.{{params.id}}.status`) e una richiesta come `PUT /orders/__proto__`
risponde **400** invece di modificare lo stato. In lettura (condizioni `state`, helper `get`) si seguono solo le chiavi
dello stato, mai proprietà ereditate come `constructor` o `toString`.

### Test Data
I *dataset* sono i dati di partenza dello stato: un JSON oppure una **tabella** (modificabile come un foglio, con import
da CSV o JSON) legata a un percorso dello stato, es. `pagamenti`. Caricare un dataset scrive il suo contenuto in
`state.pagamenti`; da lì i mock lo leggono e lo modificano come il resto dello stato, e **Ripristina** lo riporta al
contenuto originale. Ogni dataset mostra se lo stato è *caricato*, *modificato* dalle richieste o *non caricato*.

Una tabella finisce nello stato come lista di record, come oggetto indicizzato da una colonna chiave, oppure come liste
raggruppate per chiave (es. i pagamenti di ogni codice fiscale). Le colonne hanno un tipo (`string`, `number`,
`boolean`, `json`).

Un dataset si carica: a mano (o tutti con **Ripristina tutti**), all'avvio del server se ha *Carica all'avvio*, e
quando si attiva la **collection** a cui è associato. Esempio, con una tabella raggruppata per `cf`:

```
GET  /payments      → {{#with (get state.pagamenti headers.personid)}}{{json this}}{{else}}[]{{/with}}
POST /payments/pay  → condizione state · pagamenti.{{headers.personid}} · hasItem · {"titleid":"{{body.titleid}}"}
                      effetto   pull  · pagamenti.{{headers.personid}} · {"titleid":"{{body.titleid}}"}
```

#### Oggetti

Per dati con una struttura che si ripete (polizze, persone, sinistri), in **Test Data → Oggetti** si definisce un
**tipo** e se ne creano le **istanze**:

- **Campi.** Un campo può essere scritto a mano (testo, numero, sì/no, data), casuale o un riferimento. I campi casuali
  sono: schema (`POL-######`: `#` cifra, `?` lettera, `*` lettera o cifra), valore da un elenco, numero o data in un
  intervallo (`-1y`, `oggi`, `+30d`, `2025-01-01`), UUID e codice fiscale valido, calcolato da cognome, nome, data di
  nascita e sesso di altri campi oppure casuale.
- **Valori fissi.** I valori casuali vengono generati quando crei l'istanza, diversi da quelli delle altre istanze, e poi
  restano fissi: ricaricare un'istanza riporta sempre lo stato agli stessi dati. **Rigenera** crea nuovi valori quando
  serve, e un valore casuale si può anche scrivere a mano.
- **Riferimenti.** Un campo *riferimento* punta a un'istanza di un altro tipo. Nel JSON se ne leggono i valori, ad esempio
  il sinistro che riporta il numero della polizza: `{{polizza.numero}}`.
- **JSON.** Il JSON di ogni istanza è un template Handlebars, con gli stessi helper dei mock (`{{json campo}}` scrive il
  valore con le virgolette giuste). L'anteprima mostra il risultato su un'istanza.
- **Stato.** Le istanze diventano gli elementi di un array a un percorso, es. `rinnovi.polizze`. **Carica tutte** riscrive
  l'array; **Carica** su una riga riscrive solo l'elemento di quell'istanza, riconosciuto dal *campo chiave* (es.
  `numero`), lasciando gli altri come sono.
- **Come i dataset.** Si caricano anche con **Ripristina tutti**, all'avvio con *Carica all'avvio* e attivando la loro
  collection. Tipi e istanze sono inclusi in export e import, con i riferimenti per nome.

```
Tipo Polizza   percorso rinnovi.polizze, chiave numero
  numero      schema POL-######
  prodotto    elenco AUTO01, CASA02
  contraente  riferimento a Persona
  JSON        { "numero": {{json numero}}, "prodotto": {{json prodotto}}, "cf": {{json contraente.cf}} }
```

### Template di risposta (Handlebars, senza escaping HTML)

| | |
|---|---|
| Richiesta | `{{params.id}}` `{{query.page}}` `{{headers.authorization}}` `{{cookies.sid}}` `{{body.user.name}}` |
| Stato | `{{state.cart.total}}` · `{{json state.cart}}` · `{{get state (concat 'orders.' params.id)}}` |
| Utility | `{{uuid}}` `{{id 'order'}}` (uuid stabile per tutta la richiesta: effetti + risposta) `{{now 'iso'\|'epoch'\|'date'}}` `{{randomInt 1 100}}` `{{default x 0}}` |
| Liste | `{{json (find list 'cf' x)}}` `{{json (filter list 'cf' x)}}` `{{json (filter list '{"a":1}')}}` `{{json (pluck list 'id')}}` `{{sum list 'amount'}}` `{{json (array)}}` |
| Logica | `{{#if (eq a b)}}…{{else}}…{{/if}}` `{{#each state.items}}…{{/each}}` `and` `or` `not` `gt` `lt` `add` `sub` `mul` `length` |
| Flussi | `{{flowUrl 'payment' redirectUrl=body.redirect_url orderId=body.orderId}}` |

`{"a": {{x}}}` funziona: le graffe triple vengono gestite automaticamente.

### Script (opzionale)
Per i casi complessi un mock può avere uno script JavaScript (supporta `await`):

```js
const n = state.incr('attempts.' + params.id);
if (n < 3) return respond(503, { error: 'retry later', attempt: n });

const res = await forward();          // chiama il backend reale
res.body.mocked = true;               // ...e modifica la sua risposta
return res;
```

API: `req params query headers cookies body vars`, `state.get/set/merge/incr/push/remove/all`,
`state.find/filter(path, criterio)`, `state.pull(path, criterio)`, `state.update(path, criterio, modifiche)`,
`respond(status, body, headers?)`, `forward({method?, path?, headers?, body?})`, `pass()` (rinuncia al mock e va al backend),
`flow.url(slug, ctx)`, `template(str)`, `uuid()`, `sleep(ms)`, `console.log`.
Se lo script non restituisce nulla viene usata la risposta definita nella tab "Risposta".

I nomi degli header di mock e script arrivano al client esattamente come scritti (`personId` resta `personId`); gli
header restituiti da `forward()` hanno i nomi del backend e si leggono senza badare a maiuscole/minuscole.

> Gli script girano in `node:vm` con timeout: **non** è una sandbox di sicurezza. Mokie è uno strumento di sviluppo,
> da non esporre su reti non fidate; se deve stare su un server condiviso, vedi
> [Proteggere l'amministrazione](#proteggere-lamministrazione).

### Traffico
Tutte le richieste che transitano (mock, proxy, flussi, errori) sono registrate e visibili in tempo reale.

I valori degli header con credenziali (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`,
`Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Amz-Security-Token`) vengono salvati come `***`, mantenendo la forma dove
aiuta (`Bearer ***`, `sid=***; Path=/`). Solo il log è mascherato: richieste e risposte passano invariate. La lista si
cambia da **Impostazioni** (vuota = nessun mascheramento); le richieste già registrate restano come sono. I body non
vengono mascherati.

Con l'interruttore **raw** nel dettaglio di una richiesta si vedono i messaggi esattamente come sono passati sulla rete:
la richiesta ricevuta dal client, quella inviata al backend, la risposta del backend e quella inviata al client. Ogni
messaggio ha la riga iniziale e gli header con i nomi, l'ordine e i duplicati originali, e il body non riformattato né
decompresso. Per le richieste al backend e la risposta al client c'è l'elenco di cosa ha cambiato Mokie: header aggiunti,
rimossi, modificati o con le maiuscole diverse, e se il body è cambiato. In un inoltro normale Mokie cambia solo `Host`,
aggiunge `X-Forwarded-For`/`-Host`/`-Proto`, toglie gli header hop-by-hop (`Connection`, `Keep-Alive`, `Transfer-Encoding`…)
e, se il client non l'ha indicato, manda `Content-Length` (anche `0` per una POST/PUT/PATCH senza body). Il confronto usa i
valori reali, quindi anche un header mascherato risulta *modificato* se il valore è diverso. Valgono il mascheramento e il
limite sulla dimensione dei body delle Impostazioni.

Da **Impostazioni → Path esclusi dal log del traffico** si possono escludere dal log i path che non interessano, ad
esempio i controlli di salute (`/__mokie/health`). Si usa la stessa sintassi dei path dei mock (`/orders/:id`,
`/static/*`, `^/metrics`); la query string non conta. Le richieste escluse vengono servite normalmente, solo non vengono
registrate né mostrate. Per default la lista è vuota.
Da qualunque richiesta si può fare **"Crea mock"**: l'editor si apre precompilato con metodo, path (gli id diventano
parametri, es. `/orders/123` → `/orders/:orderId`), risposta reale del backend e condizioni suggerite
(parametri, query, header rilevanti, campi del body) da aggiungere con un clic.

La tab **Prova** dell'editor ha due pulsanti:
- **Valuta**: mostra quale mock risponderebbe e l'esito di ogni condizione, senza effetti collaterali;
- **Chiama**: invia davvero la richiesta come un client sulla porta proxy (`POST /_admin/api/mocks/call`) e mostra la risposta.
  Gli effetti sullo stato vengono applicati, la richiesta compare nel Traffico e, se nessun mock corrisponde, arriva al backend.

### Flussi interattivi
Una *pagina di flusso* è una pagina web servita da Mokie con un pulsante per ogni esito (CTA). Esempio di pagamento:

1. il client chiama `POST /payments` con `{"redirect_url": "https://shop/done", "orderId": "A1"}`;
2. il mock risponde con `{"paymentUrl": "{{flowUrl 'payment' redirectUrl=body.redirect_url orderId=body.orderId}}"}`,
   che crea una sessione e restituisce `http://<mokie>:8080/__mokie/p/<token>`;
3. l'utente apre la pagina e sceglie **Paga ora**, **Fondi insufficienti**, **Carta scaduta**, …;
4. la CTA applica i suoi effetti sullo stato (es. `payments.A1.status = FAILED`) e reindirizza (303) a
   `https://shop/done?status=KO&code=INSUFFICIENT_FUNDS&orderId=A1`;
5. le chiamate successive (es. `GET /payments/A1`) rispondono in modo coerente leggendo lo stato.

Il contesto della sessione (`ctx.*`) contiene i parametri passati a `flowUrl`. Il redirect è un template
(default `{{ctx.redirectUrl}}`) e ogni CTA aggiunge i propri parametri di query. Le sessioni sono monouso e scadono
dopo un TTL configurabile.

Il redirect accetta `http`, `https` e gli schemi delle app (deep link come `myapp://pagamento/esito`); gli schemi che
eseguono o incorporano contenuto nel browser (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, `about:`) vengono
rifiutati e la pagina mostra l'errore invece di reindirizzare.

Per i test automatici si può saltare la pagina: `GET /__mokie/p/<token>?choose=<ctaId>`.

### Import / Export
Backend, collection, mock, pagine e dataset (ed eventualmente lo stato) si esportano in un JSON versionabile in git e si
reimportano da **Impostazioni** o via `POST /_admin/api/import`.

## Sviluppo

```
packages/shared   tipi e schemi zod condivisi
packages/server   Fastify: motore (engine/), stato (state/), flussi (flows/), traffico (traffic/), API admin (admin/)
packages/ui       React + Mantine + CodeMirror
examples/         bundle importabili
```

```bash
npm test             # vitest: unit + integrazione (backend finto, flusso di pagamento end-to-end, persistenza, porta admin separata, sicurezza)
npm run typecheck
```
