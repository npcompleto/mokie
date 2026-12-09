"""Generates the static GitHub Pages site in docs/ (shared layout + per-page content).

Usage: python3 scripts/build-docs.py   (writes docs/*.html; style.css, favicon.svg and img/ are not touched)
Page bodies are f-strings: write Handlebars as {{{{x}}}} in the HTML parts, as {{x}} inside code()/table() arguments.
"""
import html, re, sys, pathlib

OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parent.parent / 'docs'
REPO = 'https://github.com/npcompleto/mokie'

MARK = '''<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M6 22 Q50 12 94 22 L92 31 Q50 23 8 31 Z" fill="#E03131"/><g fill="currentColor"><rect x="16" y="40" width="68" height="8" rx="2"/><rect x="46" y="28" width="8" height="12"/><rect x="24" y="28" width="10" height="62" rx="2"/><rect x="66" y="28" width="10" height="62" rx="2"/></g><path d="M34 48 L50 70 L66 48" fill="none" stroke="currentColor" stroke-width="9" stroke-linejoin="round"/></svg>'''
GH = '''<svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>'''

# (file, title, nav group, card icon, card description)
PAGES = [
    ('index.html', 'Panoramica', 'Introduzione', '', ''),
    ('installazione.html', 'Installazione e avvio', 'Introduzione', '', ''),
    ('proxy.html', 'Proxy e backend', 'Funzionalità', '⇄', 'Le richieste senza mock arrivano al backend reale esattamente come sono partite.'),
    ('traffico.html', 'Traffico', 'Funzionalità', '≡', 'Tutte le richieste in tempo reale, con dettaglio, cURL e "Crea mock".'),
    ('mock.html', 'Mock e condizioni', 'Funzionalità', '◎', 'Metodo, path e condizioni decidono quando un mock risponde al posto del backend.'),
    ('risposte.html', 'Risposte e template', 'Funzionalità', '{}', 'Risposte dinamiche con template Handlebars: richiesta, stato, id, date, liste.'),
    ('arricchimento.html', 'Arricchimento delle risposte', 'Funzionalità', '+', 'Il backend risponde, il mock aggiunge, modifica o rimuove campi e header.'),
    ('stato.html', 'Stato condiviso ed effetti', 'Funzionalità', '◫', 'Un documento JSON persistente, condiviso tra tutti i mock e le pagine di flusso.'),
    ('test-data.html', 'Test Data', 'Funzionalità', '▦', 'Dataset in JSON o tabella che inizializzano lo stato e si ripristinano con un clic.'),
    ('flussi.html', 'Flussi interattivi', 'Funzionalità', '↪', 'Pagine con pulsanti di esito (OK / KO) che reindirizzano al client.'),
    ('script.html', 'Script', 'Funzionalità', 'JS', 'JavaScript per i casi complessi: logica, chiamate al backend, stato.'),
    ('import-export.html', 'Import, export e API', 'Riferimento', '', ''),
]

def esc(s): return html.escape(s, quote=False)

def code(text, title=None, lang=None):
    text = text.strip('\n')
    body = esc(text)
    if lang == 'sh':
        body = re.sub(r'(?m)^(#.*)$', r'<span class="c">\1</span>', body)
    t = f'<div class="codetitle">{esc(title)}</div>' if title else ''
    return f'{t}<pre><code>{body}</code></pre>'

def fig(src, caption, narrow=False):
    cls = ' class="narrow"' if narrow else ''
    return f'<figure{cls}><img src="img/{src}" alt="{html.escape(caption)}" loading="lazy"><figcaption>{caption}</figcaption></figure>'

def table(head, rows, wrap=False):
    th = ''.join(f'<th>{h}</th>' for h in head)
    cls = ' class="wrap"' if wrap else ''
    trs = ''.join('<tr>' + ''.join(f'<td{cls}>{c}</td>' for c in r) + '</tr>' for r in rows)
    return f'<div class="table-wrap"><table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table></div>'

def h2(id_, text): return f'<h2 id="{id_}">{text}<a class="anchor" href="#{id_}">#</a></h2>'
def h3(id_, text): return f'<h3 id="{id_}">{text}<a class="anchor" href="#{id_}">#</a></h3>'
def note(inner, kind=''): return f'<div class="callout {kind}">{inner}</div>'
def c(s): return f'<code>{esc(s)}</code>'

def toc(content):
    items = re.findall(r'<h2 id="([^"]+)">(.*?)<a class="anchor"', content)
    if len(items) < 3: return ''
    lis = ''.join(f'<li><a href="#{i}">{re.sub("<[^>]+>", "", t)}</a></li>' for i, t in items)
    return f'<nav class="toc"><b>In questa pagina</b><ul>{lis}</ul></nav>'

def layout(idx, content, wide=False, with_toc=True, head_extra=''):
    file, title = PAGES[idx][0], PAGES[idx][1]
    nav, group = '', None
    for f, t, g, *_ in PAGES:
        if g != group:
            nav += f'<h4>{g}</h4>'
            group = g
        nav += f'<a href="{f}"{" class=\"active\"" if f == file else ""}>{t}</a>'
    prev = PAGES[idx - 1] if idx > 0 else None
    nxt = PAGES[idx + 1] if idx + 1 < len(PAGES) else None
    pager = '<nav class="pager">'
    if prev: pager += f'<a class="prev" href="{prev[0]}"><small>← Precedente</small>{prev[1]}</a>'
    if nxt: pager += f'<a class="next" href="{nxt[0]}"><small>Successiva →</small>{nxt[1]}</a>'
    pager += '</nav>'
    full_title = 'Mokie · mock server per API con stato e flussi interattivi' if idx == 0 else f'{title} · Mokie'
    desc = PAGES[idx][4] or 'Mokie è un mock server per API HTTP con stato condiviso e persistente, proxy verso i backend reali, ispezione del traffico e flussi interattivi.'
    return f'''<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(full_title)}</title>
<meta name="description" content="{html.escape(desc)}">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="stylesheet" href="style.css">
{head_extra}</head>
<body>
<header class="topbar">
  <button class="menu-toggle" aria-label="Menu" onclick="document.body.classList.toggle('nav-open')">☰</button>
  <a class="brand" href="index.html">{MARK}<b>Mokie</b><span>モキ</span></a>
  <div class="spacer"></div>
  <a class="gh" href="{REPO}">{GH}GitHub</a>
</header>
<div class="layout">
<aside class="sidebar">{nav}</aside>
<main>
<article class="content{' wide' if wide else ''}">
{(toc(content) if with_toc else '').join(content.split('<!--TOC-->', 1)) if '<!--TOC-->' in content else content}
{pager}
<footer class="site">Mokie è uno strumento di sviluppo e test: non esporlo su reti non fidate.</footer>
</article>
</main>
</div>
</body>
</html>
'''

def page(idx, eyebrow, lead, body, **kw):
    title = PAGES[idx][1]
    content = f'<div class="eyebrow">{eyebrow}</div><h1>{title}</h1><p class="lead">{lead}</p><!--TOC-->{body}'
    (OUT / PAGES[idx][0]).write_text(layout(idx, content, **kw))

# =====================================================================================================
# Overview
# =====================================================================================================

DIAGRAM = '''<div class="diagram"><svg viewBox="0 0 860 300" role="img" aria-label="Schema: i client chiamano Mokie, che risponde con un mock oppure inoltra al backend reale">
<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="arrow"/></marker></defs>
<rect class="box" x="10" y="112" width="140" height="64" rx="10"/>
<text x="80" y="140" text-anchor="middle" font-weight="650" font-size="15">App / test</text>
<text x="80" y="160" text-anchor="middle" class="muted" font-size="12.5">client HTTP</text>
<path class="line" d="M150 144 H232" marker-end="url(#ar)"/>
<rect class="box accent" x="236" y="20" width="350" height="260" rx="14"/>
<text x="258" y="50" font-weight="700" font-size="16">Mokie</text><text x="320" y="50" class="muted mono" font-size="13">:8080</text>
<rect class="box" x="256" y="66" width="310" height="40" rx="8"/><text x="270" y="91" class="mono" font-size="13">/_admin/</text><text x="370" y="91" class="muted" font-size="13">UI e API di amministrazione</text>
<rect class="box" x="256" y="114" width="310" height="40" rx="8"/><text x="270" y="139" class="mono" font-size="13">/__mokie/p/…</text><text x="390" y="139" class="muted" font-size="13">pagine dei flussi</text>
<rect class="box" x="256" y="162" width="310" height="62" rx="8"/><text x="270" y="186" class="mono" font-size="13">tutto il resto</text><text x="390" y="186" class="muted" font-size="13">motore dei mock:</text>
<text x="270" y="208" class="muted" font-size="12.5">mock attivo? → risposta del mock (o arricchita)</text>
<rect class="box" x="256" y="232" width="310" height="34" rx="8"/><text x="270" y="254" class="muted" font-size="12.5">SQLite · mock, stato, dataset, sessioni, traffico</text>
<path class="line" d="M566 193 H700" marker-end="url(#ar)"/>
<text x="580" y="183" class="muted" font-size="12">nessun mock attivo</text>
<rect class="box" x="704" y="160" width="146" height="66" rx="10"/>
<text x="777" y="189" text-anchor="middle" font-weight="650" font-size="15">Backend reale</text>
<text x="777" y="209" text-anchor="middle" class="muted" font-size="12.5">dev · staging · terzi</text>
<rect class="box" x="704" y="56" width="146" height="66" rx="10"/>
<text x="777" y="85" text-anchor="middle" font-weight="650" font-size="15">Browser</text>
<text x="777" y="105" text-anchor="middle" class="muted" font-size="12.5">tu, nella UI</text>
<path class="line dashed" d="M700 89 H570" marker-end="url(#ar)"/>
</svg></div>'''

cards = ''.join(
    f'<a class="card" href="{f}"><h3><span class="ico">{ico}</span>{t}</h3><p>{d}</p></a>'
    for f, t, g, ico, d in PAGES if g == 'Funzionalità'
)

overview = f'''
<section class="hero">
  <div>
    <h1>Mokie</h1>
    <div class="jp">モキ</div>
    <p class="lead">Un mock server per API HTTP che si mette tra la tua applicazione e il backend reale: risponde con i mock
    dove servono e inoltra tutto il resto, senza modificarlo. Ha uno stato condiviso e persistente, mostra il traffico in
    tempo reale e simula flussi interattivi come i pagamenti con redirect.</p>
    <div class="cta-row">
      <a class="button primary" href="installazione.html">Inizia in 2 minuti →</a>
      <a class="button" href="{REPO}">{GH} Codice su GitHub</a>
    </div>
  </div>
  <div class="mark">{MARK}</div>
</section>

{h2('cos-e', "Cos'è")}
<p>Mokie funziona come <strong>reverse proxy</strong>. Punti la tua app (o i tuoi test) a Mokie invece che al backend; per ogni
richiesta Mokie controlla se c'è un <strong>mock attivo</strong>:</p>
<ul>
  <li><strong>sì</strong> → risponde il mock, con una risposta fissa, generata da un template o da uno script, oppure con la risposta del backend <em>arricchita</em>;</li>
  <li><strong>no</strong> → la richiesta va al backend configurato <strong>così com'è</strong> e la sua risposta torna al client invariata.</li>
</ul>
<p>Così puoi simulare solo quello che ti serve (un errore, un caso limite, un servizio non ancora pronto) e lasciare il resto
dell'API reale. Tutto avviene su <strong>una sola porta</strong>: la UI di amministrazione è sotto <code>/_admin/</code>.</p>
{DIAGRAM}

{h2('perche', 'A cosa serve')}
<ul>
  <li><strong>Riprodurre scenari difficili</strong>: errori 5xx, timeout, utenti in stati particolari, esiti di pagamento KO.</li>
  <li><strong>Sviluppare il frontend prima del backend</strong>, o quando un servizio di terze parti non è disponibile in test.</li>
  <li><strong>Test automatici stabili</strong>: dati di partenza ripristinabili, stato prevedibile, flussi senza interazione umana.</li>
  <li><strong>Capire cosa succede</strong>: ogni richiesta è visibile, con header e body, e può diventare un mock con un clic.</li>
</ul>

{h2('funzionalita', 'Funzionalità')}
<div class="cards">{cards}</div>

{h2('richiesta', 'Il percorso di una richiesta')}
<ol class="steps">
  <li><strong>Path riservati.</strong> <code>/_admin/…</code> è l'amministrazione, <code>/__mokie/…</code> sono le pagine dei flussi: non arrivano mai ai backend.</li>
  <li><strong>Ricerca del mock.</strong> I mock attivi sono valutati in ordine di priorità: vince il primo che corrisponde per metodo, path e condizioni.</li>
  <li><strong>Risposta del mock.</strong> Se c'è uno script viene eseguito; poi si applicano gli effetti sullo stato e si genera la risposta dal template. In modalità <em>arricchisci</em> prima si chiama il backend e poi si modifica la sua risposta.</li>
  <li><strong>Altrimenti, il backend.</strong> La richiesta viene inoltrata al backend scelto per host o prefisso di path, senza modifiche.</li>
  <li><strong>Traffico.</strong> Richiesta e risposta vengono registrate e compaiono in tempo reale nella UI.</li>
</ol>

{h2('esempio', 'Un esempio completo: il pagamento con redirect')}
<p>Il repository include <code>examples/payment-flow.json</code>. Importalo da <strong>Impostazioni → Importa</strong>, poi:</p>
{code("""# 1. il client crea un pagamento e passa l'URL a cui tornare
curl -s -X POST http://localhost:8080/payments \\
  -H 'content-type: application/json' \\
  -d '{"redirect_url": "https://shop.example.com/done", "orderId": "A1", "amount": 25}'

{"orderId":"A1","status":"PENDING","paymentUrl":"http://localhost:8080/__mokie/p/wLRTYBxkKM67v1rQ"}""", lang='sh')}
<p>Apri <code>paymentUrl</code> nel browser: è una pagina servita da Mokie con un pulsante per ogni esito.</p>
{fig('pagina-flusso.png', 'La pagina di esito: ogni pulsante applica i suoi effetti sullo stato e reindirizza al client.', narrow=True)}
<p>Scegliendo <em>Fondi insufficienti</em> il browser torna a
<code>https://shop.example.com/done?status=KO&amp;code=INSUFFICIENT_FUNDS&amp;orderId=A1</code>, e da quel momento
<code>GET /payments/A1</code> risponde <code>{{"status": "FAILED", "reason": "INSUFFICIENT_FUNDS"}}</code>, perché la scelta è
stata salvata nello stato condiviso. Il dettaglio è in <a href="flussi.html">Flussi interattivi</a>.</p>

{h2('concetti', 'Concetti in breve')}
{table(['Termine', 'Significato'], [
    ['<a href="proxy.html">Backend</a>', 'Il server reale a cui vanno le richieste senza mock. Scelto per header <code>Host</code> o prefisso di path.'],
    ['<a href="mock.html">Mock</a>', 'Metodo + path + condizioni → risposta. Sostituisce la risposta del backend o la arricchisce.'],
    ['<a href="mock.html#collection">Collection</a>', 'Un gruppo di mock (e dataset) che si attiva e disattiva insieme: uno <em>scenario</em>.'],
    ['<a href="stato.html">Stato</a>', 'Un documento JSON condiviso e persistente, letto e modificato da mock, script e pagine di flusso.'],
    ['<a href="stato.html#effetti">Effetto</a>', 'Una modifica dichiarativa dello stato: <code>set</code>, <code>merge</code>, <code>push</code>, <code>pull</code>, …'],
    ['<a href="test-data.html">Dataset</a>', 'Dati di partenza di una parte dello stato, ripristinabili in qualsiasi momento.'],
    ['<a href="flussi.html">Pagina di flusso</a>', 'Una pagina web servita da Mokie con pulsanti di esito che reindirizzano al client.'],
])}
{fig('traffico.png', 'La pagina Traffico: richieste servite dai mock, dal backend (proxy) e dalle pagine di flusso.')}
'''
(OUT / 'index.html').write_text(layout(0, overview, with_toc=False))

# =====================================================================================================
# Installazione
# =====================================================================================================

page(1, 'Introduzione', 'Requisiti, avvio da sorgente o con Docker, configurazione e primi passi.', f'''
{h2('requisiti', 'Requisiti')}
<ul>
  <li><strong>Node.js 24 o superiore</strong>: Mokie usa il modulo integrato <code>node:sqlite</code>, quindi non servono database esterni né dipendenze native.</li>
  <li>In alternativa, <strong>Docker</strong>.</li>
</ul>

{h2('sorgente', 'Avvio da sorgente')}
{code("""git clone https://github.com/npcompleto/mokie.git
cd mokie
npm install
npm run build     # compila la UI
npm start         # avvia Mokie su http://localhost:8080""", lang='sh')}
<p>Apri <strong><a href="http://localhost:8080/_admin/">http://localhost:8080/_admin/</a></strong> per la UI di amministrazione.
La stessa porta riceve le chiamate dei tuoi client.</p>

{h2('docker', 'Con Docker')}
{code("""docker compose up --build""", lang='sh')}
<p>Il <code>docker-compose.yml</code> espone la porta <code>8080</code> e salva il database nel volume <code>mokie-data</code>,
così mock e stato sopravvivono ai riavvii del container.</p>
<p>L'immagine gira come utente non root (UID 1000, gruppo 0) ed è compatibile con OpenShift, che assegna un UID arbitrario
sempre con GID 0. Dentro il container Mokie ascolta su <code>0.0.0.0</code>.</p>
<p>Le immagini pronte sono pubblicate su <code>ghcr.io/npcompleto/mokie</code> (tag <code>main</code>, <code>X.Y.Z</code> per i
rilasci, <code>sha-…</code> per ogni commit). Ogni immagine viene analizzata con <a href="https://trivy.dev">Trivy</a> prima
della pubblicazione. È basata su <em>distroless</em>: contiene solo Node, il server con le dipendenze di runtime e la UI
compilata, senza shell né gestore di pacchetti. Per il debug su OpenShift usa <code>oc debug</code> o un container
effimero.</p>

{h2('sviluppo', 'In sviluppo')}
{code("""npm run dev""", lang='sh')}
<p>Avvia il server con ricarica automatica sulla porta 8080 e la UI con Vite su
<a href="http://localhost:5173/_admin/">http://localhost:5173/_admin/</a> (le chiamate alle API vengono girate al server).</p>
{code("""npm test          # test unitari e di integrazione (vitest)
npm run typecheck""", lang='sh')}

{h2('configurazione', 'Configurazione')}
<p>Si configura con variabili d'ambiente; tutto il resto si imposta dalla UI.</p>
{table(['Variabile', 'Default', 'Significato'], [
    ['<code>MOKIE_PORT</code>', '<code>8080</code>', "La porta a cui puntano i client. Ospita anche la UI su <code>/_admin/</code>, se non è impostata <code>MOKIE_ADMIN_PORT</code>."],
    ['<code>MOKIE_HOST</code>', '<code>localhost</code>', "Interfaccia di ascolto: per default solo loopback (IPv4 e IPv6). Usa <code>0.0.0.0</code> per accettare connessioni da altre macchine; l'immagine Docker lo fa già."],
    ['<code>MOKIE_DB_PATH</code>', '<code>data/mokie.db</code>', 'File SQLite con mock, stato, dataset, sessioni e traffico.'],
    ['<code>MOKIE_PUBLIC_URL</code>', '—', "Base degli URL delle pagine di flusso, es. <code>https://mokie.test.example.com</code>. Se vuota viene ricavata dall'header <code>Host</code> della richiesta."],
    ['<code>MOKIE_ADMIN_PORT</code>', '—', 'Porta separata per la UI e le API di amministrazione. Vedi <a href="#porta-admin">Porta di amministrazione separata</a>.'],
    ['<code>MOKIE_ADMIN_HOST</code>', '<code>127.0.0.1</code>', 'Interfaccia della porta di amministrazione (solo con <code>MOKIE_ADMIN_PORT</code>).'],
    ['<code>MOKIE_ADMIN_ALLOWED_HOSTS</code>', '—', "Nomi host con cui si può aprire l'amministrazione, oltre a loopback, indirizzi IP e host dell'URL pubblico. Vedi <a href=\"#host-ammessi\">Host ammessi</a>."],
    ['<code>MOKIE_TLS_CERT</code>', '—', 'Certificato PEM (con l\'eventuale catena): la porta <code>MOKIE_PORT</code> risponde in HTTPS. Vedi <a href="#https">HTTPS</a>.'],
    ['<code>MOKIE_TLS_KEY</code>', '—', 'Chiave privata PEM del certificato; va impostata insieme a <code>MOKIE_TLS_CERT</code>.'],
])}
<p>Da <strong>Impostazioni</strong> nella UI si regolano anche il numero di richieste conservate nel traffico, la dimensione
massima dei body salvati, gli <a href="traffico.html#header-mascherati">header mascherati</a> nel log, i
<a href="traffico.html#path-esclusi">path esclusi</a> dal log e cosa rispondere
quando né un mock né un backend corrispondono (404 o 502).</p>
{fig('impostazioni.png', 'Impostazioni: URL pubblico, conservazione del traffico, fallback, import ed export.')}

{h2('primi-passi', 'Primi passi')}
<ol class="steps">
  <li><strong>Aggiungi un backend</strong> in <a href="proxy.html">Backend</a>: ad esempio <code>https://api.staging.example.com</code> con prefisso <code>/</code>.</li>
  <li><strong>Punta il client a Mokie</strong>: nell'app o nei test sostituisci l'URL del backend con <code>http://localhost:8080</code>. Tutto continua a funzionare come prima, passando da Mokie.</li>
  <li><strong>Guarda il <a href="traffico.html">Traffico</a></strong>: vedi ogni richiesta con header, body e risposta.</li>
  <li><strong>Crea un mock</strong> da una richiesta con <em>Crea mock</em>, modifica la risposta, aggiungi una condizione e salva. Da quel momento quella chiamata risponde il mock.</li>
</ol>

{h2('path-riservati', 'Path riservati')}
{table(['Path', 'Uso'], [
    ['<code>/_admin/</code>', 'UI di amministrazione (<code>/_admin</code> reindirizza qui). Con <code>MOKIE_ADMIN_PORT</code> qui risponde 404 e la UI è sulla <a href="#porta-admin">porta di amministrazione</a>.'],
    ['<code>/_admin/api/…</code>', 'API REST di amministrazione ed eventi live. Vedi <a href="import-export.html#api">API</a>.'],
    ['<code>/__mokie/p/…</code>', 'Pagine dei <a href="flussi.html">flussi interattivi</a>.'],
    ['tutto il resto', 'Le tue API: mock oppure inoltro al backend. Anche <code>/api/…</code> appartiene alle tue API.'],
])}

{h2('dati', 'Dove sono i dati')}
<p>Tutto è in un file SQLite (<code>MOKIE_DB_PATH</code>). Per un backup basta copiarlo a server fermo; per condividere la
configurazione con il team è più comodo l'<a href="import-export.html">export JSON</a>, che si può versionare in git.</p>

{h2('sicurezza', 'Sicurezza')}
{note('''<b>Mokie è uno strumento di sviluppo e test.</b>
<p>La UI e le API di amministrazione non hanno autenticazione e gli script dei mock girano in <code>node:vm</code> con un
timeout, che <strong>non</strong> è una sandbox di sicurezza: chi può usare l'amministrazione può eseguire codice sul
server. Usa Mokie in locale o in ambienti di test raggiungibili solo da persone fidate; non esporlo su Internet.</p>''', 'warn')}
<p>Mokie applica comunque alcune protezioni di base:</p>
<ul>
  <li>fuori da un container ascolta solo su <strong>loopback</strong> (<code>MOKIE_HOST=localhost</code>), quindi non è raggiungibile dagli altri dispositivi della rete;</li>
  <li>l'amministrazione risponde solo agli <a href="#host-ammessi">host ammessi</a> e rifiuta le modifiche che arrivano da altri siti;</li>
  <li>le risposte dell'amministrazione hanno header di sicurezza: <code>Content-Security-Policy</code> (solo risorse della stessa origine, nessun iframe), <code>X-Frame-Options: DENY</code>, <code>X-Content-Type-Options: nosniff</code>, <code>Cross-Origin-Resource-Policy</code> e <code>Cross-Origin-Opener-Policy</code>;</li>
  <li>nei percorsi dello stato i segmenti <code>__proto__</code>, <code>constructor</code> e <code>prototype</code> sono <a href="stato.html#percorsi">riservati</a>.</li>
</ul>
<p>Per installarlo su un server o un cluster condiviso metti l'amministrazione dietro un proxy di autenticazione, su una
<a href="#porta-admin">porta separata</a>.</p>

{h3('host-ammessi', 'Host ammessi')}
<p>Senza questo controllo un sito malevolo aperto nel browser potrebbe, con il <em>DNS rebinding</em>, far puntare un
proprio nome a <code>127.0.0.1</code> e usare l'amministrazione del Mokie locale. Per questo le richieste a <code>/_admin/</code>
vengono accettate solo se l'header <code>Host</code> è:</p>
<ul>
  <li><code>localhost</code> o un suo sottodominio (<code>*.localhost</code>);</li>
  <li>un indirizzo IP, es. <code>127.0.0.1</code>, <code>[::1]</code>, <code>192.168.1.20</code> (un sito esterno non può far inviare al browser un IP come host);</li>
  <li>l'host di <code>MOKIE_PUBLIC_URL</code> o dell'URL pubblico impostato in <strong>Impostazioni</strong>;</li>
  <li>uno dei nomi in <code>MOKIE_ADMIN_ALLOWED_HOSTS</code>, separati da virgola o spazio. Un nome che inizia con un punto vale anche per i sottodomini (<code>.apps.example.com</code>); <code>*</code> disattiva il controllo.</li>
</ul>
<p>Le richieste che modificano dati (<code>POST</code>, <code>PUT</code>, <code>PATCH</code>, <code>DELETE</code>) inviate da un
browser devono avere anche un header <code>Origin</code> ammesso con le stesse regole; quelle senza <code>Origin</code>
(curl, script di CI) passano. Le richieste rifiutate ricevono <strong>403</strong> con l'indicazione di cosa configurare.</p>
{code("""# Mokie su un server raggiunto come http://mokie-dev:8080
MOKIE_HOST=0.0.0.0 MOKIE_ADMIN_ALLOWED_HOSTS=mokie-dev npm start""", lang='sh')}

{h3('porta-admin', 'Porta di amministrazione separata')}
<p>Con una sola porta un proxy di autenticazione si può aggirare: chiunque raggiunga la porta dei mock (un altro pod del
cluster, un <code>port-forward</code>) raggiunge anche <code>/_admin/</code>. Con <code>MOKIE_ADMIN_PORT</code> l'amministrazione
viene servita da una porta a parte, per default solo su loopback:</p>
{code("""MOKIE_ADMIN_PORT=9090 npm start
#   Proxy / mock  → http://localhost:8080          (/_admin/ qui risponde 404)
#   Admin UI      → http://127.0.0.1:9090/_admin/""", lang='sh')}
{table(['', 'Porta dei mock', 'Porta di amministrazione'], [
    ['<code>/_admin/…</code>', '404, mai inoltrato ai backend', 'UI, API ed eventi live'],
    ['<code>/__mokie/…</code>', 'pagine di flusso e <code>/__mokie/health</code>', '404'],
    ['<code>/</code>', 'mock o backend', 'reindirizza a <code>/_admin/</code>'],
    ['altri path', 'mock o backend', '404, mai inoltrato'],
])}
<p>Il prefisso <code>/_admin/</code> resta lo stesso, quindi il proxy inoltra i path così come sono. Gli URL generati
dall'amministrazione (sessioni di prova dei flussi, pulsante <em>Chiama</em>) usano la porta dei mock al posto di quella di
amministrazione; <code>MOKIE_PUBLIC_URL</code>, se impostata, ha la precedenza.</p>

{h3('openshift', 'Esempio: OpenShift con oauth-proxy')}
<p>Mokie e un <a href="https://github.com/openshift/oauth-proxy">oauth-proxy</a> stanno nello stesso pod: il Service espone
solo la porta dei mock e quella del proxy, la porta di amministrazione resta su loopback. Usa <strong>un hostname dedicato</strong>
per l'amministrazione e non una route <code>/_admin</code> sullo stesso host dei mock: le risposte dei mock e dei backend
sono contenuti arbitrari e, sulla stessa origine, potrebbero usare la sessione dell'amministrazione.</p>
{code("""containers:
  - name: mokie
    env:
      - { name: MOKIE_ADMIN_PORT, value: "9090" }               # MOKIE_ADMIN_HOST resta 127.0.0.1
      - { name: MOKIE_PUBLIC_URL, value: "https://mokie.apps.example.com" }
      - { name: MOKIE_ADMIN_ALLOWED_HOSTS, value: "mokie-admin.apps.example.com" }
    ports: [{ name: http, containerPort: 8080 }]               # 9090 non va esposta
  - name: oauth-proxy
    image: registry.redhat.io/openshift4/ose-oauth-proxy-rhel9:v4.19   # stessa minor del cluster
    args:
      - --provider=openshift
      - --upstream=http://127.0.0.1:9090
      - --proxy-prefix=/_admin/oauth
      - --http-address=:4180
      # ... service account, cookie secret, regole di accesso
    ports: [{ name: proxy, containerPort: 4180 }]""", title='deployment.yaml (estratto)')}
<p>Due route: <code>mokie.apps.example.com</code> → porta 8080 (mock, proxy, flussi) e
<code>mokie-admin.apps.example.com</code> → porta 4180 del proxy.</p>
<p>L'immagine di oauth-proxy va tenuta allineata al cluster (qui OpenShift 4.19; dalla 4.15 è la variante
<code>-rhel9</code>): la versione minor uguale a quella di OpenShift è l'unica combinazione supportata da Red Hat, e le
versioni vecchie come <code>ose-oauth-proxy:v4.14</code> non ricevono più tutte le correzioni di sicurezza. Il tag segue le
z-stream, quindi un riavvio del pod con <code>imagePullPolicy: Always</code> prende l'ultima build; lo stato di sicurezza di
ogni build è nel <a href="https://catalog.redhat.com/software/containers/openshift4/ose-oauth-proxy-rhel9/652809b7ad45c632d2163eed">Red Hat
Ecosystem Catalog</a>. Quando aggiorni il cluster, aggiorna anche il tag.</p>
<p>Per un accesso occasionale senza proxy basta
<code>oc port-forward deploy/mokie 9090:9090</code> e aprire <code>http://localhost:9090/_admin/</code>.</p>
{h2('https', 'HTTPS')}
<p>Per default Mokie risponde in HTTP e l'HTTPS si termina davanti (Route OpenShift <code>edge</code>, ingress, nginx…).
Per avere il traffico cifrato fino a Mokie, ad esempio con una Route <code>reencrypt</code> o <code>passthrough</code>, basta
indicare certificato e chiave in formato PEM:</p>
{code("MOKIE_TLS_CERT=/etc/tls/tls.crt MOKIE_TLS_KEY=/etc/tls/tls.key npm start", title='shell')}
<ul>
  <li>In HTTPS risponde la porta <code>MOKIE_PORT</code>: mock, proxy, pagine di flusso e, se non c'è una porta separata,
  l'amministrazione. Sulla stessa porta non si accetta più HTTP in chiaro.</li>
  <li>La porta separata <code>MOKIE_ADMIN_PORT</code> resta in HTTP: è pensata per il loopback del pod, dietro oauth-proxy o
  un <code>port-forward</code>. Gli URL generati dall'amministrazione usano comunque <code>https://</code>.</li>
  <li>Certificato e chiave vengono controllati all'avvio: file mancanti, PEM non valido o una chiave che non corrisponde
  al certificato fermano Mokie con un errore.</li>
  <li><strong>Rinnovo senza riavvio.</strong> Mokie controlla i file ogni minuto e, se cambiano, usa il nuovo certificato
  per le nuove connessioni. Se la nuova coppia non è valida (letta a metà aggiornamento) resta in uso quella precedente.</li>
  <li>Verso i backend non cambia niente, a parte <code>X-Forwarded-Proto: https</code>.</li>
</ul>
{h3('https-openshift', 'OpenShift con i serving certificate')}
<p>OpenShift genera un certificato per il Service, firmato dalla CA del cluster, e lo rinnova da solo. Il router si fida
già di quella CA, quindi la Route <code>reencrypt</code> non ha bisogno di altro.</p>
{code("""apiVersion: v1
kind: Service
metadata:
  name: mokie
  annotations:
    service.beta.openshift.io/serving-cert-secret-name: mokie-tls   # Secret con tls.crt e tls.key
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
  tls: { termination: reencrypt, insecureEdgeTerminationPolicy: Redirect }""", title='service, deployment, route')}
<p>I client esterni vedono il certificato del router; quello del Service serve solo tra router e pod. Con una Route
<code>passthrough</code> i client vedono direttamente il certificato di Mokie, che deve quindi valere per il nome pubblico.</p>
<h3 id="self-signed">Certificato self-signed<a class="anchor" href="#self-signed">#</a></h3>
<p>Senza un certificato a disposizione, l'HTTPS si attiva dalla console: <strong>Impostazioni → HTTPS</strong>, interruttore
<strong>HTTPS con certificato self-signed</strong>, i nomi con cui i client chiamano Mokie e <strong>Salva</strong>. Non
servono variabili d'ambiente né riavvii.</p>
<ul>
  <li>Mokie genera una chiave EC P-256 e un certificato valido 825 giorni per <code>localhost</code>, <code>127.0.0.1</code>,
  <code>::1</code> e i nomi indicati (anche IP e wildcard come <code>*.apps.example.com</code>). Li salva in <code>tls/</code>
  accanto al database (<code>/data/tls</code> nell'immagine), insieme all'impostazione: con un volume persistente
  sopravvivono ai riavvii.</li>
  <li>La porta risponde <strong>sia in HTTPS sia in HTTP</strong>: Mokie riconosce il protocollo dal primo byte della
  connessione. I client che non usano HTTPS continuano a funzionare e la console resta raggiungibile anche se il browser non
  si fida ancora del certificato.</li>
  <li>Il certificato cambia solo se modifichi i nomi, se premi <strong>Rigenera certificato</strong> (nuova chiave) o, da
  solo, 30 giorni prima della scadenza: in questi casi i client devono scaricarlo di nuovo. Disattivando l'HTTPS il
  certificato resta salvato e viene riusato alla riattivazione.</li>
  <li>Nella stessa sezione si vedono nomi, scadenza e impronta SHA-256 e si scarica il certificato, in PEM (<code>.crt</code>)
  o DER (<code>.cer</code>). Lo stesso file è su <code>GET /_admin/api/tls/certificate</code> (<code>?format=der</code> per il
  DER). La chiave privata non si scarica mai.</li>
  <li>I client non si fidano di un certificato self-signed finché non lo importano: <code>curl --cacert mokie.crt</code>,
  <code>keytool -importcert -alias mokie -file mokie.crt -keystore truststore.jks</code>,
  <code>NODE_EXTRA_CA_CERTS=mokie.crt</code>, oppure il portachiavi del sistema.</li>
  <li>Con <code>MOKIE_TLS_CERT</code>/<code>MOKIE_TLS_KEY</code> impostate vale il certificato da file: la sezione lo mostra e
  lo fa scaricare, ma non si modifica dalla console.</li>
</ul>
<p>Su OpenShift, con una Route <code>reencrypt</code> il router deve fidarsi del certificato di Mokie: tra i nomi metti quello
del Service (es. <code>mokie.mio-namespace.svc</code>) e incolla il certificato scaricato nella Route.</p>
{code("""apiVersion: route.openshift.io/v1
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
      -----END CERTIFICATE-----""", title='route')}
<p>Con una Route <code>passthrough</code> i client vedono direttamente questo certificato: tra i nomi va quello pubblico della
Route.</p>
''')

# =====================================================================================================
# Proxy
# =====================================================================================================

page(2, 'Funzionalità', "Ogni richiesta senza un mock attivo va al backend reale e torna indietro senza modifiche: header, path, query e body restano identici byte per byte.", f'''
{h2('backend', 'I backend')}
<p>Un backend è un server reale verso cui inoltrare le richieste. Se ne possono configurare più di uno, ad esempio il
backend principale e un servizio esterno su un altro prefisso.</p>
{table(['Campo', 'Significato'], [
    ['<strong>URL base</strong>', 'Es. <code>https://api.staging.example.com</code> o <code>http://localhost:3000/v2</code>. Il path della richiesta viene aggiunto in coda.'],
    ['<strong>Corrispondenza</strong>', '<em>Prefisso di path</em> (<code>/</code> = tutto, <code>/payments</code>, …) oppure <em>Host</em> (valore dell\'header <code>Host</code>, es. <code>payments.local:8080</code>).'],
    ['<strong>Rimuovi prefisso</strong>', 'Con prefisso <code>/api</code>, <code>/api/users</code> diventa <code>/users</code> verso il backend.'],
    ['<strong>Priorità</strong>', 'A parità di corrispondenza vince il backend con priorità più alta.'],
    ['<strong>Header aggiuntivi</strong>', 'Aggiunti o sovrascritti su ogni richiesta inoltrata, es. un token di servizio.'],
    ['<strong>Ignora gli errori del certificato TLS</strong>', 'Solo per backend <code>https://</code>: accetta certificati self-signed, scaduti o di un altro host. Da usare solo in test: la connessione resta cifrata ma non è verificata. Con una CA interna è meglio <code>NODE_EXTRA_CA_CERTS=/percorso/ca.pem</code>, che lascia attiva la verifica. Senza l\'opzione, un certificato non valido dà 502 con un suggerimento.'],
    ['<strong>Attivo</strong>', 'Un backend disattivato viene ignorato.'],
])}
{fig('backend.png', 'La pagina Backend.')}

{h2('scelta', 'Come viene scelto il backend')}
<ol>
  <li>Prima i backend con corrispondenza per <strong>Host</strong>: l'header <code>Host</code> della richiesta (con o senza porta) deve coincidere.</li>
  <li>Poi quelli per <strong>prefisso</strong>: vince il prefisso più lungo che corrisponde al path (<code>/api/payments</code> batte <code>/api</code>, che batte <code>/</code>).</li>
  <li>Se nessun backend corrisponde, Mokie risponde <strong>404</strong> o <strong>502</strong> (da Impostazioni) con un JSON che spiega cosa è successo.</li>
</ol>
{table(['Backend', 'Corrispondenza', 'Richiesta', 'Inoltrata a'], [
    ['<code>http://localhost:3000</code>', 'prefisso <code>/</code>', '<code>GET /orders/7</code>', '<code>http://localhost:3000/orders/7</code>'],
    ['<code>https://pay.example.com</code>', 'prefisso <code>/payments</code>, rimuovi prefisso', '<code>POST /payments/charge</code>', '<code>https://pay.example.com/charge</code>'],
    ['<code>http://auth.internal</code>', 'host <code>auth.local</code>', '<code>GET /me</code> con <code>Host: auth.local</code>', '<code>http://auth.internal/me</code>'],
])}
{note('''<b>Più servizi, un solo Mokie</b>
<p>Per simulare più servizi con lo stesso Mokie puoi usare i prefissi oppure dare a ogni servizio un nome host diverso
(es. voci in <code>/etc/hosts</code> che puntano tutte a Mokie) e usare la corrispondenza per Host.</p>''', 'tip')}

{h2('fedelta', 'Cosa viene inoltrato, esattamente')}
<p>Il proxy è pensato per essere <strong>trasparente</strong>: un client non deve accorgersi di passare da Mokie. Questi
aspetti sono verificati da una suite di test dedicata che lavora sui byte grezzi della connessione.</p>
<h3>Restano identici</h3>
<ul>
  <li><strong>Metodo, path e query string</strong>, carattere per carattere: niente normalizzazione di <code>..</code> o <code>//</code>, nessuna ricodifica (<code>%2f</code> resta <code>%2f</code>, <code>+</code> resta <code>+</code>), maiuscole e parametri ripetuti mantenuti.</li>
  <li><strong>Header</strong> della richiesta e della risposta: nomi con le loro maiuscole/minuscole, ordine, header ripetuti tenuti separati (es. più <code>Set-Cookie</code>).</li>
  <li><strong>Body</strong> byte per byte, in entrambe le direzioni: JSON con la sua formattazione, form, multipart, binari. Un body compresso (gzip, br, deflate) passa compresso.</li>
  <li><strong>Riga di stato</strong> del backend, compresa la frase (es. <code>422 Custom Reason</code>).</li>
  <li>Mokie non aggiunge header propri alla risposta (niente <code>Date</code>, <code>X-Powered-By</code>, …).</li>
</ul>
<h3>Le uniche modifiche</h3>
<ul>
  <li><code>Host</code> viene impostato all'host del backend (serve per virtual host e TLS); il nome dell'header resta scritto come lo ha scritto il client.</li>
  <li>Vengono aggiunti <code>X-Forwarded-For</code>, <code>X-Forwarded-Host</code> e <code>X-Forwarded-Proto</code>. Una catena <code>X-Forwarded-For</code> esistente viene allungata.</li>
  <li>Gli header che valgono per una singola connessione (<code>Connection</code>, <code>Keep-Alive</code>, <code>Transfer-Encoding</code>, …) non vengono inoltrati.</li>
  <li>Un body inviato a pezzi (chunked) arriva al backend tutto insieme con <code>Content-Length</code>; il contenuto è identico.</li>
  <li>Gli <em>header aggiuntivi</em> configurati sul backend, se presenti.</li>
</ul>

{h2('errori', 'Errori e timeout')}
<p>Se il backend non è raggiungibile o non risponde entro 60 secondi, Mokie risponde <strong>502</strong> con un JSON che indica
backend ed errore. La richiesta compare nel Traffico con sorgente <em>error</em>.</p>

{h2('log', 'Nel Traffico')}
<p>Le richieste inoltrate compaiono con sorgente <em>proxy</em>. Il body salvato nel log è decompresso, così è leggibile anche
quando il backend risponde in gzip o brotli; al client arriva comunque compresso, come lo ha mandato il backend.</p>
''')

# =====================================================================================================
# Traffico
# =====================================================================================================

page(3, 'Funzionalità', 'Tutte le richieste che passano da Mokie, in tempo reale, con richiesta e risposta complete. Da ognuna si può creare un mock.', f'''
{fig('traffico.png', 'La lista si aggiorna da sola: ogni riga indica chi ha risposto (mock, proxy, flusso).')}

{h2('lista', 'La lista')}
<p>La pagina riceve le nuove richieste in tempo reale (Server-Sent Events). Per ogni richiesta vedi ora, metodo, URL, status,
sorgente e durata; accanto all'URL compare il nome del mock che ha risposto o una nota (ad esempio il pulsante scelto in una
pagina di flusso).</p>
<ul>
  <li><strong>Filtro</strong> per testo su URL e metodo.</li>
  <li><strong>Filtro per sorgente</strong>: Tutto, Mock, Proxy, Flussi, Errori.</li>
  <li><strong>Pausa</strong> per fermare l'aggiornamento mentre analizzi una richiesta.</li>
  <li><strong>Svuota</strong> per cancellare il log.</li>
</ul>
{table(['Sorgente', 'Chi ha risposto'], [
    ['<code>mock</code>', 'Un mock, in modalità sostituisci o arricchisci.'],
    ['<code>proxy</code>', 'Il backend, senza mock (o un mock in modalità arricchisci che ha lasciato passare un errore).'],
    ['<code>flow</code>', 'Una pagina di flusso: apertura della pagina o scelta di un pulsante.'],
    ['<code>fallback</code>', 'Nessun mock e nessun backend: la risposta 404/502 configurata.'],
    ['<code>error</code>', 'Un errore: backend irraggiungibile, script in errore, template non valido.'],
])}

{h2('dettaglio', 'Il dettaglio di una richiesta')}
<p>Cliccando una riga si apre il dettaglio con header e body della richiesta e della risposta (i JSON sono formattati), il
mock o backend che ha risposto e il comando <strong>cURL</strong> per ripetere la chiamata da terminale.</p>
{fig('traffico-dettaglio.png', 'Dettaglio di una richiesta arricchita da un mock.')}
<h3 id="header-mascherati">Header mascherati<a class="anchor" href="#header-mascherati">#</a></h3>
<p>I valori degli header con credenziali non vengono salvati nel log: <code>Authorization</code>,
<code>Proxy-Authorization</code>, <code>Cookie</code>, <code>Set-Cookie</code>, <code>X-Api-Key</code>, <code>Api-Key</code>,
<code>X-Auth-Token</code>, <code>X-Access-Token</code> e <code>X-Amz-Security-Token</code> compaiono come <code>***</code>.
Dove aiuta si mantiene la forma: <code>Bearer ***</code>, <code>sid=***; theme=***</code>,
<code>sid=***; Path=/; HttpOnly</code>. Il mascheramento riguarda solo ciò che viene registrato: richieste e risposte passano
da Mokie invariate. La lista si modifica da <strong>Impostazioni</strong> (lista vuota = nessun mascheramento); le richieste
già registrate restano come sono, usa <strong>Svuota</strong> per cancellarle. Con <em>Crea mock</em>, per un header mascherato
viene proposta la condizione <code>exists</code> invece di <code>equals</code>. I body non vengono mascherati.</p>
<h3 id="raw">Vista raw<a class="anchor" href="#raw">#</a></h3>
<p>L'interruttore <strong>raw</strong> nel dettaglio mostra i messaggi esattamente come sono passati sulla rete: la richiesta
ricevuta dal client, quella inviata al backend, la risposta del backend e quella inviata al client. Ogni messaggio ha la riga
iniziale e gli header con i nomi, l'ordine e i duplicati originali, e il body non riformattato né decompresso.</p>
<p>Per le richieste al backend e la risposta al client c'è l'elenco di cosa ha cambiato Mokie: header <em>aggiunti</em>,
<em>rimossi</em>, <em>modificati</em> o con le <em>maiuscole</em> diverse, e se il body è cambiato. In un inoltro normale Mokie
cambia solo <code>Host</code>, aggiunge <code>X-Forwarded-For</code>/<code>-Host</code>/<code>-Proto</code>, toglie gli header
hop-by-hop (<code>Connection</code>, <code>Keep-Alive</code>, <code>Transfer-Encoding</code>…) e, se il client non l'ha indicato,
manda <code>Content-Length</code> (anche <code>0</code> per una POST/PUT/PATCH senza body). Il confronto usa i valori reali,
quindi anche un header mascherato risulta <em>modificato</em> se il valore è diverso. Valgono il mascheramento e il limite sulla
dimensione dei body delle Impostazioni. Le richieste registrate prima di questa funzione non hanno la vista raw.</p>

{h2('crea-mock', 'Crea un mock da una richiesta')}
<p>Il pulsante <strong>Crea mock</strong> (nella riga o nel dettaglio) apre l'editor dei mock già compilato:</p>
<ul>
  <li><strong>metodo</strong> della richiesta;</li>
  <li><strong>path</strong> con gli identificativi trasformati in parametri: <code>/orders/123</code> → <code>/orders/:orderId</code>, <code>/users/9f1c…-uuid/cards</code> → <code>/users/:userId/cards</code>;</li>
  <li><strong>risposta</strong> reale del backend (status, header utili come <code>content-type</code>, body formattato);</li>
  <li><strong>condizioni suggerite</strong>, da aggiungere con un clic: valori dei parametri del path, parametri di query, header rilevanti (<code>authorization</code>, <code>x-api-key</code>, <code>accept-language</code>, <code>x-scenario</code>, …) e campi del body JSON.</li>
</ul>
<p>È il modo più veloce per partire: registri una chiamata vera, la trasformi in mock e cambi solo quello che ti serve.</p>

{h2('conservazione', 'Quanto viene conservato')}
<p>Da <strong>Impostazioni</strong>: il numero massimo di richieste conservate (default 5000; le più vecchie vengono
eliminate) e la dimensione massima dei body salvati (default 256 KB, oltre viene troncato). I body binari non vengono
salvati, ne viene indicata solo la dimensione.</p>
<h3 id="path-esclusi">Path esclusi<a class="anchor" href="#path-esclusi">#</a></h3>
<p>Alcune chiamate arrivano di continuo e non interessano: i controlli di salute di Kubernetes o OpenShift su
<code>/__mokie/health</code>, le metriche, i file statici. In <strong>Impostazioni → Path esclusi dal log del traffico</strong>
si elencano i path da non registrare, uno per riga (si aggiungono con Invio), con la stessa sintassi dei path dei mock:</p>
<ul>
  <li><code>/__mokie/health</code>: path esatto (la barra finale è indifferente, la query string non conta);</li>
  <li><code>/orders/:id</code>: un segmento qualsiasi;</li>
  <li><code>/static/*</code>: tutto ciò che sta sotto <code>/static/</code>;</li>
  <li><code>^/metrics</code>: espressione regolare.</li>
</ul>
<p>Le richieste escluse vengono servite come sempre (mock, backend, pagine di flusso): semplicemente non finiscono nel log,
non compaiono in tempo reale e non occupano posto tra le richieste conservate. La lista è vuota per default.</p>
{note('<p>Le chiamate all\'amministrazione (<code>/_admin/…</code>) non compaiono nel Traffico.</p>')}
''')

# =====================================================================================================
# Mock e condizioni
# =====================================================================================================

page(4, 'Funzionalità', "Un mock dice quando rispondere al posto del backend: metodo, path e condizioni sulla richiesta o sullo stato. Se nessun mock corrisponde, la richiesta va al backend.", f'''
{fig('mock-condizioni.png', "L'editor dei mock: a sinistra i mock raggruppati per collection, a destra metodo, path e condizioni.")}

{h2('struttura', "Com'è fatto un mock")}
{table(['Parte', 'Dove', 'Cosa fa'], [
    ['Nome, collection, priorità, attivo', 'in alto', 'Identificano il mock e decidono l\'ordine di valutazione.'],
    ['Metodo e path', 'in alto', 'A quali richieste si applica.'],
    ['Condizioni', 'tab <em>Condizioni</em>', 'Quando si attiva.'],
    ['Risposta', 'tab <em>Risposta</em>', 'Cosa risponde: status, header, body (template). Oppure come <a href="arricchimento.html">arricchisce</a> la risposta del backend.'],
    ['Effetti', 'tab <em>Effetti sullo stato</em>', 'Come modifica lo <a href="stato.html">stato condiviso</a>.'],
    ['Script', 'tab <em>Script</em>', 'Logica JavaScript opzionale per i casi complessi. Vedi <a href="script.html">Script</a>.'],
    ['Prova', 'tab <em>Prova</em>', 'Valuta o chiama davvero il mock.'],
])}

{h2('path', 'Metodo e path')}
<p>Il metodo può essere uno specifico (<code>GET</code>, <code>POST</code>, …) oppure <code>ANY</code>. Il path supporta tre forme:</p>
{table(['Pattern', 'Esempio di richiesta', 'Parametri'], [
    ['<code>/orders/:id</code>', '<code>/orders/42</code>', '<code>params.id = "42"</code>'],
    ['<code>/orders/:id/items/:itemId</code>', '<code>/orders/42/items/7</code>', '<code>params.id</code>, <code>params.itemId</code>'],
    ['<code>/users/:id?</code>', '<code>/users</code> e <code>/users/5</code>', 'parametro opzionale'],
    ['<code>/files/*</code>', '<code>/files/a/b/c.pdf</code>', '<code>params.wild = "a/b/c.pdf"</code>'],
    ['<code>^/v[0-9]+/(?&lt;res&gt;\\w+)$</code>', '<code>/v2/orders</code>', 'regex (inizia con <code>^</code>); i gruppi con nome diventano parametri'],
])}
<p>La query string non fa parte del path: si controlla con le condizioni. Lo slash finale è indifferente
(<code>/orders/42/</code> corrisponde a <code>/orders/:id</code>).</p>

{h2('condizioni', 'Condizioni')}
<p>Senza condizioni il mock risponde a ogni richiesta con quel metodo e path. Con le condizioni puoi far rispondere il mock
solo in certi casi e lasciare gli altri al backend. Si possono richiedere <strong>tutte</strong> (AND) oppure
<strong>almeno una</strong> (OR).</p>
{table(['Sorgente', 'Chiave', 'Esempio'], [
    ['<code>header</code>', 'nome dell\'header (maiuscole indifferenti)', '<code>x-scenario</code> equals <code>vip</code>'],
    ['<code>query</code>', 'parametro di query', '<code>lang</code> equals <code>it</code>'],
    ['<code>cookie</code>', 'nome del cookie', '<code>session</code> exists'],
    ['<code>param</code>', 'parametro del path', '<code>id</code> regex <code>^9</code>'],
    ['<code>body</code>', 'JSONPath; vuoto = body grezzo', '<code>$.amount</code> gt <code>100</code>, <code>$.items[0].sku</code> equals <code>A1</code>'],
    ['<code>state</code>', 'percorso nello <a href="stato.html">stato</a>, con template', '<code>orders.{{params.id}}.status</code> equals <code>PAID</code>'],
    ['<code>script</code>', '— (espressione JS nel valore)', '<code>body.amount &gt; 100 &amp;&amp; headers[\'x-env\'] === \'test\'</code>'],
], wrap=True)}

{h3('operatori', 'Operatori')}
{table(['Operatore', 'Vero quando'], [
    ['<code>equals</code> / <code>notEquals</code>', 'il valore è (non è) uguale. Il confronto è tra stringhe: <code>42</code> e <code>"42"</code> sono uguali.'],
    ['<code>contains</code> / <code>notContains</code>', 'il testo contiene il valore; se il valore è una lista, la lista contiene l\'elemento.'],
    ['<code>regex</code>', 'il valore corrisponde all\'espressione regolare.'],
    ['<code>exists</code> / <code>notExists</code>', 'il valore c\'è (non è assente o <code>null</code>).'],
    ['<code>gt</code> / <code>lt</code>', 'confronto numerico: maggiore / minore.'],
    ['<code>hasItem</code> / <code>notHasItem</code>', 'il valore è una lista (o un oggetto di record) con un elemento che corrisponde al criterio JSON, es. <code>{"titleid":"{{body.titleid}}"}</code>.'],
])}
<p>Chiavi e valori accettano <a href="risposte.html">template</a>: puoi confrontare un dato della richiesta con un altro
(<code>state</code> · <code>users.{{{{headers.x-user}}}}.role</code> · equals · <code>admin</code>).</p>

{h2('priorita', 'Priorità: chi vince')}
<p>I mock attivi vengono valutati dalla <strong>priorità più alta</strong> alla più bassa; a parità, in ordine di creazione.
Risponde il primo che corrisponde. Uno schema tipico:</p>
{code("""priorità 10  POST /payments  condizione: body $.amount gt 1000   → 402 "limite superato"
priorità  0  POST /payments  nessuna condizione                   → 201 pagamento creato
priorità -1  POST /payments  …                                    → (raggiunto solo se i precedenti non corrispondono)""")}
<p>Se nessun mock corrisponde, la richiesta va al <a href="proxy.html">backend</a>.</p>

{h2('collection', 'Collection: scenari attivabili in blocco')}
<p>Una collection raggruppa mock (e <a href="test-data.html">dataset</a>) che rappresentano uno scenario, ad esempio
<em>"Cliente bloccato"</em> o <em>"Pagamenti in errore"</em>. Con l'interruttore della collection attivi o disattivi tutti
i suoi mock insieme; un mock in una collection disattivata non risponde anche se è attivo. Attivando una collection vengono
anche caricati i suoi dataset.</p>

{h2('prova', 'Provare un mock: Valuta e Chiama')}
<p>La tab <strong>Prova</strong> permette di comporre una richiesta (metodo, URL, header, body) e:</p>
<ul>
  <li><strong>Valuta</strong>: mostra quale mock risponderebbe e l'esito di ogni condizione di ogni mock, <strong>senza effetti</strong> (lo stato non cambia, nessuna chiamata al backend).</li>
  <li><strong>Chiama</strong>: invia davvero la richiesta come un client. Gli effetti vengono applicati, la richiesta compare nel Traffico e, se nessun mock corrisponde, arriva al backend. Vedi status, sorgente, header e body della risposta.</li>
</ul>
{fig('mock-prova.png', '"Chiama" su un mock in modalità arricchisci: la risposta del backend con i campi aggiunti dal mock.')}
''')

# =====================================================================================================
# Risposte e template
# =====================================================================================================

page(5, 'Funzionalità', 'La risposta di un mock è un template Handlebars: può usare i dati della richiesta, lo stato condiviso, id generati, date e funzioni per le liste.', f'''
{fig('mock-risposta.png', 'La tab Risposta: status, ritardo, header e body con template.')}

{h2('risposta', 'La risposta')}
{table(['Campo', 'Significato'], [
    ['Status', 'Codice HTTP (100–599).'],
    ['Ritardo (ms)', 'Attesa prima di rispondere: utile per simulare backend lenti e timeout.'],
    ['Header', 'Nome e valore; i valori accettano template. Il nome arriva al client esattamente come scritto (<code>personId</code> resta <code>personId</code>). <code>Content-Length</code> è calcolato da Mokie; senza <code>Content-Type</code> si usa <code>application/octet-stream</code>.'],
    ['Body', 'Template Handlebars. Nessun escaping HTML: quello che scrivi è quello che esce.'],
])}
{code("""{
  "id": "{{params.id}}",
  "customer": "{{headers.x-customer}}",
  "items": {{json body.items}},
  "createdAt": "{{now 'iso'}}"
}""", 'body')}
{note('''<b>Graffe triple</b><p>In JSON capita di scrivere <code>{"a": {{x}}}</code>, che Handlebars leggerebbe come <code>{{{</code>.
Mokie lo gestisce automaticamente: puoi scrivere JSON con template senza preoccuparti delle graffe.</p>''', 'tip')}

{h2('contesto', 'Dati disponibili')}
{table(['Variabile', 'Contenuto'], [
    ['<code>params</code>', 'Parametri del path: <code>{{params.id}}</code>.'],
    ['<code>query</code>', 'Parametri di query: <code>{{query.page}}</code>. Un parametro ripetuto è una lista.'],
    ['<code>headers</code>', 'Header della richiesta, in minuscolo: <code>{{headers.authorization}}</code>.'],
    ['<code>cookies</code>', 'Cookie: <code>{{cookies.session}}</code>.'],
    ['<code>body</code>', 'Body: JSON e form già decodificati (<code>{{body.user.name}}</code>), altrimenti testo.'],
    ['<code>req</code>', 'La richiesta completa: <code>req.method</code>, <code>req.path</code>, <code>req.url</code>, <code>req.baseUrl</code>, <code>req.rawBody</code>.'],
    ['<code>state</code>', 'Lo <a href="stato.html">stato condiviso</a>, già aggiornato dagli effetti di questo mock.'],
    ['<code>vars</code>', 'Valori impostati da uno <a href="script.html">script</a> per il template.'],
    ['<code>backend</code>', 'Solo in modalità <a href="arricchimento.html">arricchisci</a>: <code>backend.status</code>, <code>backend.headers</code>, <code>backend.body</code>.'],
])}

{h2('helper', 'Helper')}
{h3('helper-dati', 'Dati e testo')}
{table(['Helper', 'Esempio', 'Risultato'], [
    ['<code>json</code>', '<code>{{json body}}</code>, <code>{{json state.cart \'pretty\'}}</code>', 'il valore serializzato in JSON'],
    ['<code>get</code>', '<code>{{get state (concat \'orders.\' params.id)}}</code>', 'valore a un percorso calcolato'],
    ['<code>concat</code>', '<code>{{concat \'A-\' params.id}}</code>', '<code>A-42</code>'],
    ['<code>default</code>', '<code>{{default query.page 1}}</code>', 'il primo valore se presente, altrimenti il secondo'],
    ['<code>upper</code> / <code>lower</code>', '<code>{{upper params.code}}</code>', 'maiuscolo / minuscolo'],
    ['<code>length</code>', '<code>{{length state.cart.items}}</code>', 'lunghezza di lista, testo o oggetto'],
    ['<code>base64</code> / <code>urlencode</code>', '<code>{{urlencode body.redirect}}</code>', 'testo codificato'],
])}
{h3('helper-generati', 'Valori generati')}
{table(['Helper', 'Esempio', 'Risultato'], [
    ['<code>uuid</code>', '<code>{{uuid}}</code>', 'un nuovo UUID ogni volta'],
    ['<code>id</code>', '<code>{{id \'order\'}}</code>', 'un UUID <strong>stabile per tutta la richiesta</strong>: lo stesso negli effetti e nella risposta'],
    ['<code>now</code>', '<code>{{now}}</code>, <code>{{now \'epoch\'}}</code>, <code>\'epochMs\'</code>, <code>\'date\'</code>', 'data ISO, secondi, millisecondi, <code>AAAA-MM-GG</code>'],
    ['<code>randomInt</code>', '<code>{{randomInt 1 100}}</code>', 'intero casuale (estremi inclusi)'],
    ['<code>flowUrl</code>', '<code>{{flowUrl \'payment\' redirectUrl=body.redirect_url}}</code>', 'URL di una nuova <a href="flussi.html">pagina di flusso</a>'],
])}
<p>L'helper <code>id</code> serve quando crei una risorsa: l'effetto salva <code>orders.{{{{id 'o'}}}}</code> e la risposta
restituisce lo stesso <code>{{{{id 'o'}}}}</code>.</p>
{h3('helper-liste', 'Liste')}
<p>Funzionano su liste e su oggetti usati come mappe di record. Un criterio può essere una coppia campo/valore oppure un JSON.</p>
{table(['Helper', 'Esempio', 'Risultato'], [
    ['<code>find</code>', '<code>{{json (find state.users \'email\' body.email)}}</code>', 'il primo elemento che corrisponde (o <code>null</code>)'],
    ['<code>filter</code>', '<code>{{json (filter state.orders \'{"status":"OPEN"}\')}}</code>', 'tutti gli elementi che corrispondono (sempre una lista)'],
    ['<code>pluck</code>', '<code>{{json (pluck state.orders \'id\')}}</code>', 'un campo di ogni elemento'],
    ['<code>sum</code>', '<code>{{sum state.cart.items \'price\'}}</code>', 'somma di un campo'],
    ['<code>array</code> / <code>object</code>', '<code>{{json (array)}}</code>, <code>{{json (object a=1 b=params.id)}}</code>', 'una lista / un oggetto'],
])}
{h3('helper-logica', 'Logica e numeri')}
{table(['Helper', 'Esempio'], [
    ['<code>eq</code> <code>ne</code> <code>gt</code> <code>lt</code>', '<code>{{#if (eq query.mode \'full\')}}…{{else}}…{{/if}}</code>'],
    ['<code>and</code> <code>or</code> <code>not</code>', '<code>{{#if (and body.amount (gt body.amount 100))}}…{{/if}}</code>'],
    ['<code>add</code> <code>sub</code> <code>mul</code>', '<code>{{mul body.price 0.8}}</code>'],
    ['blocchi Handlebars', '<code>{{#each state.items}}{{this.name}}{{/each}}</code>, <code>{{#with x}}…{{else}}…{{/with}}</code>'],
])}

{h2('ricette', 'Ricette')}
<h3>Restituire una lista, o <code>[]</code> se non c'è</h3>
{code("""{{#with (get state (concat headers.personid '.payments'))}}{{json this}}{{else}}[]{{/with}}""")}
<h3>Risposta diversa in base a un dato</h3>
{code("""{{#if (gt body.amount 1000)}}
{"status": "REVIEW", "reason": "amount over limit"}
{{else}}
{"status": "APPROVED", "id": "{{id 'p'}}"}
{{/if}}""")}
<h3>Paginazione finta</h3>
{code("""{
  "page": {{default query.page 1}},
  "items": {{json state.products}},
  "total": {{length state.products}}
}""")}
''')

# =====================================================================================================
# Arricchimento
# =====================================================================================================

page(6, 'Funzionalità', "In modalità arricchisci il mock non sostituisce il backend: la richiesta va comunque al server reale e il mock modifica la sua risposta, aggiungendo, cambiando o togliendo campi e header.", f'''
{h2('quando', 'Quando usarla')}
<ul>
  <li>Il backend restituisce quasi tutto quello che ti serve, ma manca un campo nuovo non ancora sviluppato.</li>
  <li>Vuoi forzare un valore (un flag, uno stato, una data) senza riscrivere tutta la risposta.</li>
  <li>Vuoi togliere un campo per vedere come reagisce il client.</li>
  <li>Vuoi aggiungere un header o cambiare lo status mantenendo i dati reali.</li>
</ul>
{fig('mock-arricchisci.png', 'Un mock in modalità arricchisci: aggiunge un oggetto promo calcolato dal prezzo del backend e rimuove il campo stock.')}

{h2('come', 'Come funziona')}
<ol class="steps">
  <li>Il mock corrisponde alla richiesta (metodo, path, condizioni), come qualsiasi mock.</li>
  <li>Mokie inoltra la richiesta al <a href="proxy.html">backend</a> e riceve la risposta.</li>
  <li>Se c'è uno <a href="script.html">script</a> viene eseguito: vede la risposta in <code>backend</code> e può modificarla.</li>
  <li>Si applicano gli <a href="stato.html#effetti">effetti</a>, che possono usare i dati del backend.</li>
  <li>Il body del mock viene generato dal template e unito alla risposta del backend (o la sostituisce); si applicano gli header del mock.</li>
</ol>
<p>Si attiva nella tab <strong>Risposta</strong> con il selettore <em>Arricchisci la risposta del backend</em>.</p>

{h2('body', 'Il body: unisci o sostituisci')}
<h3>Unisci al JSON del backend (default)</h3>
<p>Il body del mock è un JSON che viene fuso con quello del backend:</p>
<ul>
  <li>negli <strong>oggetti</strong> i campi vengono uniti uno per uno, anche in profondità;</li>
  <li><strong>liste</strong> e valori singoli vengono <strong>sostituiti</strong>;</li>
  <li>il valore <code>"$remove"</code> <strong>cancella</strong> il campo;</li>
  <li>con il body vuoto la risposta del backend resta invariata (utile se cambi solo header o status).</li>
</ul>
<div class="table-wrap"><table><thead><tr><th>Risposta del backend</th><th>Body del mock</th><th>Risultato</th></tr></thead><tbody><tr>
<td><pre><code>{esc('{"id": 42,\n "name": "Zaino",\n "price": 89.9,\n "stock": 12,\n "tags": ["outdoor"]}')}</code></pre></td>
<td><pre><code>{esc('{"promo": {"active": true,\n  "price": {{mul backend.body.price 0.8}}},\n "tags": ["sale"],\n "stock": "$remove"}')}</code></pre></td>
<td><pre><code>{esc('{"id": 42,\n "name": "Zaino",\n "price": 89.9,\n "tags": ["sale"],\n "promo": {"active": true,\n  "price": 71.92}}')}</code></pre></td>
</tr></tbody></table></div>
<h3>Sostituisci (template con backend.*)</h3>
<p>Il body del mock diventa la risposta e usa i dati del backend dove serve, ad esempio per cambiare la forma dei dati:</p>
{code("""{
  "count": {{length backend.body.items}},
  "data": {{json backend.body.items}},
  "source": "{{backend.headers.x-served-by}}"
}""", 'body')}

{h2('header-status', 'Header e status')}
<ul>
  <li>Gli header del mock vengono <strong>aggiunti o sovrascritti</strong>; un header con <strong>valore vuoto</strong> viene rimosso. Gli altri header del backend restano identici, comprese maiuscole/minuscole.</li>
  <li>Lo <strong>status</strong> resta quello del backend; disattivando <em>Mantieni lo status del backend</em> si usa lo status del mock.</li>
  <li>Se il backend risponde compresso, Mokie decomprime il body per modificarlo e lo restituisce non compresso (<code>Content-Encoding</code> viene tolto e <code>Content-Length</code> ricalcolato).</li>
</ul>

{h2('errori', 'Errori del backend')}
<p>Con <em>Non arricchire gli errori</em> attivo (default), se il backend risponde 4xx o 5xx la sua risposta passa
<strong>invariata</strong> e gli effetti non vengono applicati; nel Traffico compare la nota
<em>arricchimento saltato</em>. Disattivandolo, anche le risposte di errore vengono arricchite.</p>
<p>Se il backend non è raggiungibile, o nessun backend corrisponde al path, Mokie risponde <strong>502</strong> con la
spiegazione. Se il backend risponde con un body che non è JSON, in modalità <em>unisci</em> il body resta com'è (gli header
del mock vengono comunque applicati) e nel Traffico compare una nota.</p>

{h2('dati-backend', 'Usare i dati del backend altrove')}
<p><code>backend.status</code>, <code>backend.headers</code> e <code>backend.body</code> sono disponibili anche negli effetti e
negli script. Ad esempio un effetto può ricordare l'ultimo prodotto visto:</p>
{code("""set · lastProduct.{{headers.personid}} · {{json backend.body}}""", 'effetto')}
<p>Uno script può modificare la risposta direttamente e non restituire nulla:</p>
{code("""backend.body.items = backend.body.items.filter((i) => i.visible);
backend.body.viewCount = state.incr('views.' + params.id);""", 'script')}
''')

# =====================================================================================================
# Stato
# =====================================================================================================

page(7, 'Funzionalità', "Un unico documento JSON, salvato su SQLite e condiviso da tutti i mock e dalle pagine di flusso. È ciò che permette a una chiamata di influenzare le successive.", f'''
{h2('perche', 'Perché uno stato condiviso')}
<p>Le API reali hanno memoria: dopo <code>POST /cart</code>, <code>GET /cart</code> restituisce il prodotto aggiunto; dopo
aver pagato un ordine, il suo stato è <code>PAID</code>. Con lo stato condiviso i mock si comportano allo stesso modo:
un mock scrive, gli altri leggono.</p>
{fig('stato.png', 'La pagina Stato: il documento JSON si aggiorna in tempo reale quando i mock lo modificano.')}

{h2('pagina', 'La pagina Stato')}
<ul>
  <li>Mostra e permette di modificare a mano l'intero documento JSON; si aggiorna da solo quando una richiesta lo cambia (se lo stai modificando, ti avvisa invece di sovrascriverlo).</li>
  <li><strong>Svuota</strong> cancella tutto.</li>
  <li><strong>Snapshot</strong>: salva lo stato attuale con un nome e ripristinalo quando vuoi, ad esempio prima di una suite di test.</li>
</ul>
<p>Lo stato sopravvive ai riavvii. Per avere sempre gli stessi dati di partenza usa i <a href="test-data.html">Test Data</a>.</p>

{h2('percorsi', 'Percorsi')}
<p>Ci si riferisce a una parte dello stato con un percorso puntato: <code>orders.A1.status</code>, <code>cart.items</code>,
<code>users[0].name</code>. I percorsi accettano template: <code>orders.{{{{params.id}}}}</code>.</p>
<p>I segmenti <code>__proto__</code>, <code>constructor</code> e <code>prototype</code> sono riservati: siccome i percorsi
contengono spesso dati della richiesta, una chiamata come <code>PUT /orders/__proto__</code> risponde <strong>400</strong>
invece di modificare lo stato. In lettura si seguono solo le chiavi dello stato, mai proprietà ereditate come
<code>constructor</code> o <code>toString</code>. Lo stesso vale per i campi dei <a href="#criteri">criteri</a>.</p>

{h2('effetti', 'Effetti')}
<p>Gli effetti sono modifiche dichiarative allo stato, definite nella tab <strong>Effetti sullo stato</strong> di un mock
o su un pulsante di una pagina di flusso. Percorso e valore accettano template; il valore viene letto come JSON quando
possibile, altrimenti come testo.</p>
{table(['Effetto', 'Percorso', 'Valore', 'Esempio'], [
    ['<code>set</code>', 'chiave', 'qualsiasi valore', '<code>orders.{{id \'o\'}}</code> · <code>{"status":"NEW","amount":{{body.amount}}}</code>'],
    ['<code>merge</code>', 'oggetto', 'campi da unire', '<code>orders.{{params.id}}</code> · <code>{"status":"PAID"}</code>'],
    ['<code>incr</code>', 'numero', 'incremento (default 1)', '<code>counters.logins</code> · <code>1</code>'],
    ['<code>push</code>', 'lista', 'elemento da aggiungere', '<code>cart.items</code> · <code>{{json body}}</code>'],
    ['<code>remove</code>', 'chiave', '—', '<code>sessions.{{cookies.sid}}</code>'],
    ['<code>pull</code>', 'lista', 'criterio: toglie gli elementi che corrispondono', '<code>cart.items</code> · <code>{"sku":"{{params.sku}}"}</code>'],
    ['<code>update</code>', 'lista', 'criterio (campo <em>dove</em>) + modifiche', 'dove <code>{"id":"{{body.id}}"}</code> · <code>{"status":"DONE"}</code>'],
], wrap=True)}
{fig('mock-effetti.png', 'Effetti di un mock: salva il pagamento nello stato con i dati della richiesta.')}

{h3('criteri', 'Criteri')}
<p><code>pull</code>, <code>update</code>, la condizione <code>hasItem</code> e gli helper <code>find</code>/<code>filter</code>
usano lo stesso tipo di criterio:</p>
<ul>
  <li>un <strong>oggetto</strong> corrisponde agli elementi che contengono tutti i suoi campi, anche annidati: <code>{{"status":"OPEN"}}</code>, <code>{{"owner":{{"cf":"X"}}}}</code>;</li>
  <li>qualsiasi altro valore corrisponde agli elementi uguali: <code>"A1"</code>;</li>
  <li>i valori semplici si confrontano come testo, quindi <code>"123"</code> corrisponde a <code>123</code>.</li>
</ul>
<p>Funzionano sia su liste sia su oggetti usati come mappe di record (<code>{{"u1": {{…}}, "u2": {{…}}}}</code>).</p>

{h3('ordine', 'Ordine di esecuzione')}
<p>Gli effetti vengono applicati <strong>prima</strong> di generare la risposta, in un'unica transazione: la risposta vede lo
stato già aggiornato e ogni effetto vede quelli precedenti. Se uno fallisce, nessuno viene salvato.</p>

{h2('esempio', 'Esempio: un carrello')}
{table(['Mock', 'Effetto', 'Risposta'], [
    ['<code>POST /cart</code>', '<code>push</code> · <code>cart.items</code> · <code>{{json body}}</code>', '<code>{"count": {{length state.cart.items}}}</code>'],
    ['<code>DELETE /cart/:sku</code>', '<code>pull</code> · <code>cart.items</code> · <code>{"sku":"{{params.sku}}"}</code>', '<code>{{json state.cart}}</code>'],
    ['<code>GET /cart</code>', '—', '<code>{"items": {{json state.cart.items}}, "total": {{sum state.cart.items \'price\'}}}</code>'],
], wrap=True)}

{h2('condizioni', 'Lo stato nelle condizioni')}
<p>Le condizioni con sorgente <code>state</code> fanno rispondere un mock solo in certi stati. Esempio: <code>GET /orders/:id</code>
risponde dal mock solo se l'ordine è stato creato da Mokie, altrimenti va al backend reale.</p>
{code("""state · orders.{{params.id}} · exists""", 'condizione')}
''')

# =====================================================================================================
# Test Data
# =====================================================================================================

page(8, 'Funzionalità', "I dataset sono i dati di partenza dello stato: un JSON o una tabella collegati a un percorso. Si caricano nello stato, i mock li modificano, e con un clic tornano come all'inizio.", f'''
{fig('testdata.png', 'Un dataset in forma di tabella, salvato nello stato come liste raggruppate per codice fiscale.')}

{h2('concetto', 'Come funziona')}
<ul>
  <li>Ogni dataset è collegato a un <strong>percorso dello stato</strong>, ad esempio <code>pagamenti</code>.</li>
  <li><strong>Carica nello stato</strong> scrive il contenuto del dataset in <code>state.pagamenti</code> (il resto dello stato non viene toccato).</li>
  <li>Da quel momento i mock lo leggono e lo modificano come qualsiasi altro stato.</li>
  <li><strong>Ripristina</strong> riporta <code>state.pagamenti</code> al contenuto del dataset; <strong>Ripristina tutti</strong> lo fa per tutti i dataset in uso.</li>
</ul>
<p>Il dataset è la versione "pulita" da salvare ed esportare; lo stato è la versione "in uso", che i mock consumano.</p>
{table(['Indicatore', 'Significato'], [
    ['<strong>caricato</strong>', 'lo stato coincide con il dataset'],
    ['<strong>modificato</strong>', 'le richieste hanno cambiato quei dati: <em>Ripristina</em> li riporta al dataset'],
    ['<strong>non caricato</strong>', 'nello stato non c\'è ancora nulla a quel percorso'],
])}
<p>Il pannello a destra mostra il valore del dataset, lo <strong>stato attuale</strong> a quel percorso (con un avviso se è
diverso) ed <strong>esempi</strong> di template, condizioni ed effetti pronti per quel percorso.</p>

{h2('formati', 'JSON o tabella')}
<h3>JSON</h3>
<p>Qualsiasi valore JSON, scritto così com'è nello stato. Adatto a strutture annidate.</p>
<h3>Tabella</h3>
<p>Righe e colonne modificabili come un foglio di calcolo. Ogni colonna ha un tipo:</p>
{table(['Tipo', 'Conversione'], [
    ['<code>string</code>', 'testo così com\'è'],
    ['<code>number</code>', 'numero (accetta anche la virgola decimale); vuoto → <code>null</code>'],
    ['<code>boolean</code>', '<code>true</code>, <code>1</code>, <code>si</code>, <code>yes</code>, <code>x</code> → vero; il resto falso'],
    ['<code>json</code>', 'oggetti o liste scritti come JSON nella cella'],
])}
<p>La tabella finisce nello stato in una di tre forme:</p>
{table(['Forma', 'Risultato nello stato'], [
    ['Lista di record', '<code>[{"cf":"A","titleid":"1"}, {"cf":"A","titleid":"2"}, {"cf":"B","titleid":"3"}]</code>'],
    ['Oggetto per chiave', '<code>{"A": {"cf":"A",…}, "B": {…}}</code> (un record per chiave)'],
    ['Liste raggruppate per chiave', '<code>{"A": [{…}, {…}], "B": [{…}]}</code>'],
], wrap=True)}
<p><strong>Importa CSV / JSON</strong> accetta un CSV incollato (prima riga = nomi delle colonne, separatore <code>,</code>
<code>;</code> o tab, valori tra virgolette) oppure una lista JSON di oggetti. Si può sostituire la tabella o aggiungere righe.
Passando da tabella a JSON il contenuto viene convertito.</p>

{h2('caricamento', 'Quando viene caricato')}
<ul>
  <li><strong>A mano</strong>, con <em>Carica nello stato</em> / <em>Ripristina</em> o <em>Ripristina tutti</em>.</li>
  <li><strong>All'avvio del server</strong>, se il dataset ha <em>Carica all'avvio</em>: ogni riavvio riparte da dati puliti.</li>
  <li><strong>Attivando la sua collection</strong>: un dataset associato a una collection fa parte dello scenario e viene caricato quando lo scenario si accende. I dataset di collection disattivate non sono "in uso" e <em>Ripristina tutti</em> li ignora.</li>
</ul>

{h2('esempio', 'Esempio completo: pagare un titolo')}
<p>Un dataset <em>Pagamenti aperti</em> con le colonne <code>cf</code>, <code>titleid</code>, <code>amount</code>, salvato in
<code>pagamenti</code> come liste raggruppate per <code>cf</code>:</p>
{code("""{
  "RSSMRA80A01H501U": [
    { "cf": "RSSMRA80A01H501U", "titleid": "12313212", "amount": 123.3 },
    { "cf": "RSSMRA80A01H501U", "titleid": "222332", "amount": 1223.3 }
  ]
}""", 'state.pagamenti')}
<p><strong>Elenco dei pagamenti</strong> di chi chiama, o <code>[]</code>:</p>
{code("""GET /payments
risposta:  {{#with (get state.pagamenti headers.personid)}}{{json this}}{{else}}[]{{/with}}""")}
<p><strong>Pagamento di un titolo</strong>: risponde solo se il titolo esiste, e lo toglie dalla lista.</p>
{code("""POST /payments/pay
condizione: state · pagamenti.{{headers.personid}} · hasItem · {"titleid":"{{body.titleid}}"}
effetto:    pull  · pagamenti.{{headers.personid}} · {"titleid":"{{body.titleid}}"}
risposta:   {"paid": "{{body.titleid}}"}""")}
<p>Un secondo mock sullo stesso path con priorità più bassa risponde <code>404 {{"error":"TITLE_NOT_FOUND"}}</code> quando il
titolo non c'è (già pagato o inesistente). Dopo un pagamento il dataset risulta <em>modificato</em>; <em>Ripristina</em>
rimette tutti i titoli.</p>
{note('<p>Per segnare un titolo come pagato invece di toglierlo, usa l\'effetto <code>update</code>: dove <code>{"titleid":"{{body.titleid}}"}</code>, modifiche <code>{"status":"PAID"}</code>.</p>', 'tip')}

{h2('oggetti', 'Oggetti: tipi e istanze')}
<p>Per dati con una struttura che si ripete (polizze, persone, sinistri), in <strong>Test Data → Oggetti</strong> si definisce un
<strong>tipo</strong>, con i campi e il JSON che ogni istanza scrive nello stato, e se ne creano le <strong>istanze</strong>.</p>
{table(['Campo', 'Valore'], [
    ['Testo, numero, sì/no, data', 'Scritto nell\'istanza.'],
    ['Schema', 'Casuale secondo uno schema: <code>POL-######</code> (<code>#</code> cifra, <code>?</code> lettera, <code>*</code> lettera o cifra, <code>\\</code> rende letterale il carattere seguente).'],
    ['Valore da un elenco', 'Uno a caso tra quelli indicati, es. <code>AUTO01</code>, <code>CASA02</code>.'],
    ['Numero o data in un intervallo', 'Numero con i decimali indicati; data tra due estremi: <code>AAAA-MM-GG</code>, <code>oggi</code>, <code>-30d</code>, <code>+2m</code>, <code>-1y</code>.'],
    ['UUID', 'Un identificativo casuale.'],
    ['Codice fiscale', 'Formalmente valido. Calcolato da cognome, nome, data di nascita e sesso di altri campi dell\'istanza, oppure casuale; il comune è un codice catastale (es. <code>H501</code>) o casuale.'],
    ['Riferimento', 'Un\'istanza di un altro tipo (o dello stesso): nel JSON se ne leggono i valori, es. <code>{{polizza.numero}}</code>.'],
])}
<ul>
  <li><strong>Valori fissi.</strong> I valori casuali vengono generati quando crei l'istanza, diversi da quelli delle altre
  istanze, e poi restano fissi: ricaricare un'istanza riporta sempre lo stato agli stessi dati, e chi la richiama trova sempre
  gli stessi valori. <strong>Rigenera</strong> crea nuovi valori; un valore casuale si può anche scrivere a mano.</li>
  <li><strong>Modifiche al tipo.</strong> Rinominare un campo mantiene i valori delle istanze; un nuovo campo casuale riceve
  subito un valore in tutte le istanze; rinominare un tipo aggiorna i riferimenti degli altri. Un'istanza o un tipo usati da
  un riferimento non si possono eliminare.</li>
  <li><strong>JSON.</strong> È un template Handlebars con gli stessi helper dei mock. <code>{{{{json campo}}}}</code> scrive il
  valore con le virgolette giuste, <code>{{{{json riferimento}}}}</code> tutti i valori dell'istanza collegata,
  <code>{{{{_name}}}}</code> il nome dell'istanza. Se è vuoto contiene tutti i campi. L'anteprima mostra il risultato su
  un'istanza mentre scrivi.</li>
  <li><strong>Nello stato.</strong> Le istanze diventano gli elementi di un array al percorso del tipo. <strong>Carica
  tutte</strong> riscrive l'array; <strong>Carica</strong> su un'istanza riscrive solo il suo elemento, riconosciuto dal
  <em>campo chiave</em> (es. <code>numero</code>), e lascia gli altri come sono.</li>
  <li><strong>Come i dataset.</strong> Si caricano con <em>Ripristina tutti</em>, all'avvio con <em>Carica all'avvio</em> e
  attivando la loro collection. Tipi e istanze sono inclusi in export e import, con i riferimenti per nome.</li>
</ul>
{code("""Tipo Persona   percorso anagrafica.persone, chiave cf
  cognome, nome, nascita, sesso   testo / data
  cf                              codice fiscale da cognome, nome, nascita, sesso

Tipo Polizza   percorso rinnovi.polizze, chiave numero
  numero      schema POL-######
  prodotto    elenco AUTO01, CASA02, VITA03
  contraente  riferimento a Persona

JSON di Polizza
{
  "numero": {{json numero}},
  "codiceProdotto": {{json prodotto}},
  "contraente": { "cf": {{json contraente.cf}}, "nominativo": "{{contraente.nome}} {{contraente.cognome}}" }
}""", 'esempio')}
<p>Caricate, le polizze finiscono in <code>state.rinnovi.polizze</code> e i mock le leggono come il resto dello stato, ad
esempio <code>{{{{json (find state.rinnovi.polizze "numero" query.numero)}}}}</code>.</p>
''')

# =====================================================================================================
# Flussi
# =====================================================================================================

page(9, 'Funzionalità', "Una pagina di flusso è una pagina web servita da Mokie con un pulsante per ogni esito. Simula i passaggi che nel mondo reale avvengono su un sito esterno: pagamenti, login, firme, verifiche.", f'''
{h2('problema', 'Il problema')}
<p>Molti processi passano da una pagina di terze parti: l'app chiama un'API, riceve un URL, ci manda l'utente, e l'utente
torna a un <em>redirect URL</em> con l'esito. In test è difficile ottenere gli esiti negativi (fondi insufficienti, carta
scaduta, 3DS fallito…). Con Mokie la pagina esterna diventa una pagina con un pulsante per ogni esito.</p>

{h2('passi', 'Il flusso, passo per passo')}
<ol class="steps">
  <li>Il client chiama <code>POST /payments</code> con <code>{{"redirect_url": "https://shop/done", "orderId": "A1"}}</code>.</li>
  <li>Il mock risponde con <code>{{"paymentUrl": "{{{{flowUrl 'payment' redirectUrl=body.redirect_url orderId=body.orderId}}}}"}}</code>: l'helper crea una <strong>sessione</strong> che ricorda quei parametri e restituisce <code>http://&lt;mokie&gt;:8080/__mokie/p/&lt;token&gt;</code>.</li>
  <li>L'utente (o il test) apre l'URL e vede la pagina con i pulsanti.</li>
  <li>Il pulsante scelto applica i suoi <strong>effetti</strong> sullo stato (es. <code>payments.A1.status = FAILED</code>) e reindirizza (303) a <code>https://shop/done?status=KO&amp;code=INSUFFICIENT_FUNDS&amp;orderId=A1</code>.</li>
  <li>Le chiamate successive, come <code>GET /payments/A1</code>, rispondono in modo coerente leggendo lo stato.</li>
</ol>
{fig('pagina-flusso.png', 'La pagina servita da Mokie. In "Dettagli sessione" si vedono i parametri ricevuti.', narrow=True)}

{h2('pagina', 'Configurare una pagina')}
{fig('flussi.png', "L'editor delle pagine di flusso.")}
{table(['Campo', 'Significato'], [
    ['<strong>Titolo</strong> e <strong>descrizione</strong>', 'Testi mostrati nella pagina.'],
    ['<strong>Slug</strong>', 'Nome usato da <code>flowUrl</code>: <code>{{flowUrl \'payment\' …}}</code>.'],
    ['<strong>Durata sessione</strong>', 'Secondi di validità del link; <code>0</code> = nessuna scadenza.'],
    ['<strong>Redirect URL</strong>', 'Template dell\'indirizzo di ritorno. Default <code>{{ctx.redirectUrl}}</code>.'],
    ['<strong>Azioni (CTA)</strong>', 'I pulsanti, nell\'ordine in cui compaiono.'],
])}
<h3>Ogni pulsante</h3>
{table(['Campo', 'Significato'], [
    ['ID', 'Identificativo usato nell\'URL e da <code>?choose=</code>: <code>ok</code>, <code>ko-funds</code>, …'],
    ['Etichetta, esito, colore', 'Testo del pulsante, sottotitolo, colore (verde, rosso, arancio, blu, grigio).'],
    ['Parametri aggiunti al redirect', 'Coppie nome/valore aggiunte alla query del redirect; i valori sono template: <code>orderId</code> = <code>{{ctx.orderId}}</code>.'],
    ['Effetti sullo stato', 'Gli stessi <a href="stato.html#effetti">effetti</a> dei mock, con accesso a <code>ctx</code>.'],
    ['Ritardo', 'Attesa prima del redirect, per simulare l\'elaborazione.'],
])}
<p>Il pulsante <strong>Prova</strong> dell'editor crea una sessione di test e apre la pagina.</p>

{h2('contesto', 'Il contesto della sessione')}
<p>I parametri passati a <code>flowUrl</code> diventano <code>ctx</code>, disponibile nel redirect, nei parametri e negli
effetti dei pulsanti:</p>
{code("""{{flowUrl 'payment' redirectUrl=body.redirect_url orderId=body.orderId amount=body.amount}}
                    → ctx.redirectUrl, ctx.orderId, ctx.amount""")}
<p>Se il redirect URL contiene già dei parametri, quelli dei pulsanti vengono aggiunti in coda:
<code>https://shop/done?ref=x</code> → <code>https://shop/done?ref=x&amp;status=OK&amp;orderId=A1</code>.</p>
<p>Il redirect accetta <code>http</code>, <code>https</code> e gli schemi delle app (deep link come
<code>myapp://pagamento/esito</code>). Gli schemi che eseguono o incorporano contenuto nel browser (<code>javascript:</code>,
<code>data:</code>, <code>vbscript:</code>, <code>file:</code>, <code>blob:</code>, <code>about:</code>) vengono rifiutati: la
pagina mostra l'errore invece di reindirizzare.</p>

{h2('sessioni', 'Sessioni')}
<ul>
  <li>Le sessioni sono <strong>monouso</strong>: dopo una scelta, un nuovo clic risponde 409 con una pagina di errore.</li>
  <li>Una sessione scaduta risponde 410.</li>
  <li>La pagina Flussi elenca le sessioni recenti con lo stato (in attesa, completata, scaduta) e il pulsante scelto.</li>
  <li>L'URL usa <code>MOKIE_PUBLIC_URL</code> (o l'impostazione <em>URL pubblico</em>) se configurato, altrimenti l'host con cui il client ha chiamato Mokie.</li>
</ul>

{h2('automazione', 'Nei test automatici')}
<p>Per saltare la pagina basta indicare il pulsante nell'URL; Mokie applica la scelta e reindirizza subito:</p>
{code("""curl -i "http://localhost:8080/__mokie/p/<token>?choose=ko-funds"
# HTTP/1.1 303 See Other
# location: https://shop/done?status=KO&code=INSUFFICIENT_FUNDS&orderId=A1""", lang='sh')}
<p>Dentro uno <a href="script.html">script</a> si può creare una sessione con <code>flow.url(slug, ctx)</code>.</p>

{h2('esempio', "L'esempio incluso")}
<p><code>examples/payment-flow.json</code> contiene la pagina <em>Pagamento simulato</em> con cinque esiti (Paga ora, Fondi
insufficienti, Carta scaduta, Autenticazione 3DS fallita, Annulla), il mock <code>POST /payments</code> che crea il link e
<code>GET /payments/:orderId</code> che legge lo stato. Si importa da <strong>Impostazioni → Importa</strong>.</p>
''')

# =====================================================================================================
# Script
# =====================================================================================================

page(10, 'Funzionalità', 'Per i casi che le condizioni e i template non coprono, un mock può avere uno script JavaScript: logica arbitraria, accesso allo stato, chiamate al backend.', f'''
{h2('quando', 'Quando usarlo')}
<ul>
  <li>Logica con più rami o calcoli: tentativi falliti prima del successo, limiti, validazioni.</li>
  <li>Chiamare il backend e decidere in base alla sua risposta.</li>
  <li>Rinunciare al mock in certi casi e lasciare passare la richiesta (<code>pass()</code>).</li>
</ul>
<p>Lo script si scrive nella tab <strong>Script</strong> del mock e supporta <code>await</code>.</p>

{h2('risultato', 'Cosa restituisce')}
{table(['Lo script…', 'Risultato'], [
    ['restituisce <code>respond(status, body, headers?)</code> o un oggetto <code>{ status, headers, body }</code>', 'quella è la risposta (un body oggetto viene serializzato in JSON)'],
    ['restituisce <code>pass()</code>', 'il mock rinuncia: la richiesta va al backend'],
    ['non restituisce nulla', 'si usa la risposta della tab Risposta (che può leggere <code>vars</code> impostate dallo script)'],
])}
<p>Gli effetti dichiarativi del mock vengono applicati dopo lo script.</p>

{h2('api', 'API disponibili')}
{table(['Nome', 'Descrizione'], [
    ['<code>req</code>, <code>params</code>, <code>query</code>, <code>headers</code>, <code>cookies</code>, <code>body</code>', 'Dati della richiesta, come nei template.'],
    ['<code>vars</code>', 'Oggetto da riempire per il template della risposta: <code>vars.total = 10</code> → <code>{{vars.total}}</code>.'],
    ['<code>state.get(p)</code> <code>.set(p, v)</code> <code>.merge(p, v)</code> <code>.incr(p, n)</code> <code>.push(p, v)</code> <code>.remove(p)</code> <code>.all()</code>', 'Lettura e modifica dello <a href="stato.html">stato</a>.'],
    ['<code>state.find(p, criterio)</code> <code>.filter(p, criterio)</code>', 'Primo / tutti gli elementi che corrispondono.'],
    ['<code>state.pull(p, criterio)</code> <code>.update(p, criterio, modifiche)</code>', 'Toglie / modifica gli elementi che corrispondono; restituiscono quanti.'],
    ['<code>respond(status, body, headers?)</code>', 'Costruisce la risposta.'],
    ['<code>await forward({ method?, path?, headers?, body? })</code>', 'Chiama il backend (con eventuali modifiche) e restituisce <code>{ status, headers, body }</code>, con il body già decodificato. Gli header hanno i nomi inviati dal backend ma si leggono senza badare a maiuscole/minuscole (<code>res.headers[\'content-type\']</code>); restituendo <code>res</code> i nomi arrivano al client invariati.'],
    ['<code>pass()</code>', 'Rinuncia al mock.'],
    ['<code>backend</code>', 'In modalità <a href="arricchimento.html">arricchisci</a>: la risposta del backend, modificabile.'],
    ['<code>flow.url(slug, ctx)</code>', 'Crea una sessione di <a href="flussi.html">pagina di flusso</a> e ne restituisce l\'URL.'],
    ['<code>template(str)</code>', 'Esegue un template Handlebars con il contesto della richiesta.'],
    ['<code>uuid()</code>, <code>await sleep(ms)</code>, <code>console.log(…)</code>', 'Utilità; i log finiscono nella console del server.'],
], wrap=True)}

{h2('esempi', 'Esempi')}
<h3>Errore temporaneo, poi successo</h3>
{code("""const n = state.incr('attempts.' + params.id);
if (n < 3) return respond(503, { error: 'retry later', attempt: n });
state.remove('attempts.' + params.id);
// nessun return: risponde la tab "Risposta\"""", 'script')}
<h3>Chiamare il backend e modificarne la risposta</h3>
{code("""const res = await forward();
res.body.items = res.body.items.map((i) => ({ ...i, discounted: i.price > 100 }));
return res;""", 'script')}
<h3>Mock solo per alcuni utenti</h3>
{code("""if (!state.find('vipUsers', { id: headers['x-user'] })) return pass();
return respond(200, { tier: 'vip', since: state.get('vipSince.' + headers['x-user']) });""", 'script')}

{h2('limiti', 'Limiti')}
<ul>
  <li>La parte sincrona di uno script ha un timeout di <strong>1 secondo</strong>; l'esecuzione complessiva (con <code>await</code>) di <strong>15 secondi</strong>. Oltre, la risposta è un errore 500 registrato nel Traffico.</li>
  <li>La sintassi viene controllata al salvataggio.</li>
  <li>Disponibili gli oggetti standard di JavaScript (<code>JSON</code>, <code>Math</code>, <code>Date</code>, …); non ci sono <code>require</code>, accesso al file system o alla rete se non tramite <code>forward()</code>.</li>
</ul>
{note('<p>Gli script girano in <code>node:vm</code>, che <strong>non</strong> è una sandbox di sicurezza: chi può modificare i mock può eseguire codice sul server. Vedi <a href="installazione.html#sicurezza">Sicurezza</a>.</p>', 'warn')}
''')

# =====================================================================================================
# Import / export / API
# =====================================================================================================

page(11, 'Riferimento', "La configurazione si esporta in un file JSON da versionare in git, e tutto quello che fa la UI è disponibile tramite API REST.", f'''
{h2('export', 'Export')}
<p>Da <strong>Impostazioni → Esporta</strong> si scarica un JSON con backend, collection, mock, pagine di flusso e dataset;
con <em>includi lo stato</em> anche il documento di stato. Gli identificativi interni non vengono esportati: mock e dataset
fanno riferimento alla collection per nome.</p>
{code("""{
  "version": 1,
  "backends": [ { "name": "Shop API", "baseUrl": "http://localhost:3000", "matchType": "prefix", "matchValue": "/" } ],
  "collections": [ { "key": "Pagamenti", "name": "Pagamenti", "enabled": true } ],
  "mocks": [ { "collection": "Pagamenti", "name": "Crea pagamento", "method": "POST", "pathPattern": "/payments", … } ],
  "flowPages": [ { "slug": "payment", "title": "Pagamento simulato", "ctas": [ … ] } ],
  "datasets": [ { "name": "Pagamenti aperti", "target": "pagamenti", "format": "table", … } ],
  "state": { … }
}""", 'mokie-export.json')}

{h2('import', 'Import')}
<p>Da <strong>Impostazioni → Importa</strong> o via API. Di default i contenuti vengono <strong>aggiunti</strong>: le collection
con lo stesso nome vengono riusate, pagine di flusso (per slug) e dataset (per nome) esistenti vengono aggiornati. Con
<em>sostituisci tutto</em> backend, collection, mock, pagine e dataset esistenti vengono prima eliminati. Se il file contiene
<code>state</code>, lo stato viene sostituito.</p>
{note('''<b>Configurazione nel repository</b>
<p>Un modo comodo di lavorare in team: tieni l'export nel repository del progetto e importalo all'avvio dei test, insieme a
un ripristino dei dataset, per partire sempre dallo stesso punto.</p>''', 'tip')}
{code("""curl -X POST 'http://localhost:8080/_admin/api/import?mode=replace' \\
  -H 'content-type: application/json' --data @mokie-export.json
curl -X POST http://localhost:8080/_admin/api/datasets/load-all""", lang='sh')}

{h2('api', 'API di amministrazione')}
<p>Tutte sotto <code>/_admin/api</code>, in JSON. Gli input sono validati: in caso di errore la risposta è 400 con il dettaglio
dei campi.</p>
{table(['Metodo e path', 'Descrizione'], [
    ['<code>GET /health</code>', 'Stato del server e porta.'],
    ['<code>GET</code> · <code>PUT /settings</code>', 'Impostazioni.'],
    ['<code>GET</code> · <code>POST /backends</code>, <code>PUT</code> · <code>DELETE /backends/:id</code>', 'Backend.'],
    ['<code>GET</code> · <code>POST /collections</code>, <code>PUT</code> · <code>DELETE /collections/:id</code>', 'Collection. Attivare una collection carica i suoi dataset.'],
    ['<code>GET</code> · <code>POST /mocks</code>, <code>GET</code> · <code>PUT</code> · <code>DELETE /mocks/:id</code>', 'Mock.'],
    ['<code>PATCH /mocks/:id/enabled</code>', 'Attiva o disattiva: <code>{"enabled": false}</code>.'],
    ['<code>POST /mocks/:id/duplicate</code>', 'Duplica un mock.'],
    ['<code>POST /mocks/explain</code>', 'Valuta una richiesta <code>{method, url, headers, body}</code> senza effetti: quale mock risponderebbe e perché.'],
    ['<code>POST /mocks/call</code>', 'Esegue davvero una richiesta <code>{method, url, headers, body}</code> come un client.'],
    ['<code>GET</code> · <code>PUT</code> · <code>DELETE /state</code>', 'Stato intero: lettura, sostituzione, svuotamento.'],
    ['<code>PUT /state/key</code>, <code>DELETE /state/key?path=…</code>', 'Imposta <code>{path, value}</code> o cancella una chiave.'],
    ['<code>GET</code> · <code>POST /state/snapshots</code>, <code>POST /state/snapshots/:id/restore</code>, <code>DELETE /state/snapshots/:id</code>', 'Snapshot dello stato.'],
    ['<code>GET</code> · <code>POST /datasets</code>, <code>PUT</code> · <code>DELETE /datasets/:id</code>', 'Dataset, con indicatore <code>status</code>.'],
    ['<code>POST /datasets/:id/load</code>, <code>POST /datasets/load-all</code>', 'Carica / ripristina uno o tutti i dataset in uso.'],
    ['<code>GET</code> · <code>POST /flow-pages</code>, <code>PUT</code> · <code>DELETE /flow-pages/:id</code>', 'Pagine di flusso.'],
    ['<code>POST /flow-pages/:id/sessions</code>', 'Crea una sessione di test <code>{context}</code> e restituisce l\'URL.'],
    ['<code>GET</code> · <code>DELETE /flow-sessions</code>', 'Sessioni recenti / cancellazione.'],
    ['<code>GET /traffic?q=&amp;source=&amp;limit=&amp;beforeId=</code>', 'Elenco del traffico, filtrabile e paginabile.'],
    ['<code>GET /traffic/:id</code>, <code>POST /traffic/:id/to-mock</code>, <code>DELETE /traffic</code>', 'Dettaglio, bozza di mock, svuotamento.'],
    ['<code>GET /events</code>', 'Eventi live (Server-Sent Events): <code>traffic</code>, <code>state</code>, <code>config</code>.'],
    ['<code>GET /export?state=1</code>, <code>POST /import?mode=replace</code>', 'Export e import.'],
], wrap=True)}

{h2('esempi-api', 'Esempi')}
<h3>Creare un mock</h3>
{code("""curl -X POST http://localhost:8080/_admin/api/mocks -H 'content-type: application/json' -d '{
  "name": "Utente bloccato",
  "method": "GET",
  "pathPattern": "/users/:id",
  "conditions": [{ "source": "param", "key": "id", "operator": "equals", "value": "13" }],
  "response": { "status": 423, "headers": { "content-type": "application/json" }, "body": "{\\"error\\":\\"LOCKED\\"}" }
}'""", lang='sh')}
<h3>Preparare lo stato prima di un test</h3>
{code("""curl -X PUT http://localhost:8080/_admin/api/state/key -H 'content-type: application/json' \\
  -d '{"path": "users.13", "value": {"locked": true}}'""", lang='sh')}
<h3>Seguire il traffico da terminale</h3>
{code("""curl -N http://localhost:8080/_admin/api/events""", lang='sh')}
''')

print('ok', len(PAGES))
