import { Badge, Button, Card, Checkbox, Code, FileButton, Group, NumberInput, Select, Stack, Switch, TagsInput, Text, TextInput, Title } from '@mantine/core';
import { IconDownload, IconLock, IconRefresh, IconUpload } from '@tabler/icons-react';
import type { Settings } from '@mokie/shared';
import { useEffect, useState } from 'react';
import { api, API_BASE, type TlsInfo } from '../api/client.ts';
import { attempt, notifyOk, useLoad } from '../hooks.ts';

export function SettingsPage() {
  const loaded = useLoad(api.settings);
  const [s, setS] = useState<Settings | null>(null);
  const [withState, setWithState] = useState(false);
  const [replace, setReplace] = useState(false);
  useEffect(() => {
    if (loaded.data) setS(loaded.data);
  }, [loaded.data]);

  const exportIt = async () => {
    const b = await attempt(() => api.exportBundle(withState));
    if (!b) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `mokie-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const importIt = async (file: File | null) => {
    if (!file) return;
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return attempt(() => Promise.reject(new Error('File JSON non valido')));
    }
    if (replace && !confirm('Modalità sostituzione: mock, collection, backend e pagine esistenti verranno eliminati. Continuare?')) return;
    const r = await attempt(() => api.importBundle(data, replace));
    if (r) notifyOk(`Importati: ${r.mocks} mock, ${r.flowPages} pagine, ${r.backends} backend, ${r.collections} collection`);
  };

  return (
    <Stack maw={720}>
      <Title order={3}>Impostazioni</Title>
      <HttpsCard />
      {s && (
        <Card withBorder>
          <Stack>
            <TextInput
              label="URL pubblico di Mokie"
              description="Base usata per gli URL delle pagine di flusso (es. http://mokie.local:8080). Vuoto = ricavato dall'header Host della richiesta."
              className="mono"
              value={s.publicUrl}
              onChange={(e) => setS({ ...s, publicUrl: e.currentTarget.value })}
            />
            <Group grow>
              <NumberInput
                label="Richieste conservate nel log"
                min={0}
                step={1000}
                value={s.trafficRetention}
                onChange={(v) => setS({ ...s, trafficRetention: Number(v) || 0 })}
              />
              <NumberInput
                label="Dimensione max body nel log (KB)"
                min={1}
                value={Math.round(s.maxBodyBytes / 1024)}
                onChange={(v) => setS({ ...s, maxBodyBytes: (Number(v) || 1) * 1024 })}
              />
            </Group>
            <Select
              label="Se nessun mock e nessun backend corrispondono"
              data={[
                { value: 'notFound', label: '404 Not Found' },
                { value: 'badGateway', label: '502 Bad Gateway' },
              ]}
              value={s.noBackendFallback}
              onChange={(v) => setS({ ...s, noBackendFallback: (v ?? 'notFound') as Settings['noBackendFallback'] })}
              allowDeselect={false}
            />
            <TagsInput
              label="Header mascherati nel log del traffico"
              description="I valori di questi header vengono salvati come *** (Authorization tiene lo schema, i cookie tengono i nomi). Le richieste passano comunque invariate."
              className="mono"
              placeholder="aggiungi un header e premi Invio"
              value={s.maskHeaders}
              onChange={(v) => setS({ ...s, maskHeaders: v.map((h) => h.trim().toLowerCase()).filter(Boolean) })}
              splitChars={[',', ' ']}
              clearable
            />
            <TagsInput
              label="Path esclusi dal log del traffico"
              description="Le richieste su questi path vengono servite normalmente (mock, backend, flussi) ma non compaiono nel traffico. Stessa sintassi dei path dei mock: /__mokie/health, /orders/:id, /static/*, ^/metrics."
              className="mono"
              placeholder="aggiungi un path e premi Invio"
              value={s.ignoredPaths}
              onChange={(v) => setS({ ...s, ignoredPaths: v.map((p) => p.trim()).filter(Boolean) })}
              // regexes may contain commas and spaces ({1,3}): one path per Enter
              splitChars={[]}
              clearable
            />
            <Group justify="flex-end">
              <Button onClick={() => attempt(() => api.saveSettings(s), 'Impostazioni salvate')}>Salva</Button>
            </Group>
          </Stack>
        </Card>
      )}
      <Card withBorder>
        <Stack>
          <Title order={5}>Import / Export</Title>
          <Text size="sm" c="dimmed">
            Esporta backend, collection, mock e pagine di flusso in un file JSON versionabile in git. Un esempio completo è in{' '}
            <code>examples/payment-flow.json</code>.
          </Text>
          <Group>
            <Checkbox label="includi lo stato" checked={withState} onChange={(e) => setWithState(e.currentTarget.checked)} />
            <Button variant="default" leftSection={<IconDownload size={14} />} onClick={exportIt}>
              Esporta
            </Button>
          </Group>
          <Group>
            <Checkbox label="sostituisci tutto (invece di aggiungere)" checked={replace} onChange={(e) => setReplace(e.currentTarget.checked)} />
            <FileButton onChange={importIt} accept="application/json">
              {(props) => (
                <Button variant="default" leftSection={<IconUpload size={14} />} {...props}>
                  Importa…
                </Button>
              )}
            </FileButton>
          </Group>
        </Stack>
      </Card>
    </Stack>
  );
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

/** HTTPS of the main port: self-signed certificate turned on from here, details and download (never the key). */
function HttpsCard() {
  const [info, setInfo] = useState<TlsInfo | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [hosts, setHosts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const show = (t: TlsInfo) => {
    setInfo(t);
    setEnabled(t.mode !== 'off');
    setHosts(t.hosts);
  };
  useEffect(() => {
    attempt(api.tls).then((t) => t && show(t));
  }, []);
  if (!info) return null;

  const files = info.mode === 'files';
  const dirty = !files && (enabled !== (info.mode === 'self-signed') || hosts.join() !== info.hosts.join());
  const run = async (fn: () => Promise<TlsInfo>, ok: string) => {
    setBusy(true);
    const t = await attempt(fn);
    setBusy(false);
    if (t) (show(t), notifyOk(ok));
  };
  const save = () => run(() => api.saveTls(enabled, hosts), enabled ? 'HTTPS attivo' : 'HTTPS disattivato');
  const regenerate = () => {
    if (!confirm('Viene creato un nuovo certificato con una nuova chiave: i client dovranno scaricarlo e importarlo di nuovo. Continuare?')) return;
    run(api.regenerateTls, 'Certificato rigenerato');
  };
  const c = info.certificate;
  const daysLeft = c ? Math.floor((new Date(c.validTo).getTime() - Date.now()) / 86_400_000) : 0;

  return (
    <Card withBorder>
      <Stack gap="sm">
        <Group justify="space-between">
          <Group gap="xs">
            <IconLock size={16} />
            <Text fw={600}>HTTPS</Text>
            {files && (
              <Badge size="sm" variant="light" color="green">
                certificato da file
              </Badge>
            )}
          </Group>
          {c && (
            <Group gap="xs">
              <Button component="a" href={`${API_BASE}/tls/certificate`} download size="xs" leftSection={<IconDownload size={14} />}>
                Scarica certificato (.crt)
              </Button>
              <Button component="a" href={`${API_BASE}/tls/certificate?format=der`} download size="xs" variant="default">
                .cer (DER)
              </Button>
            </Group>
          )}
        </Group>

        {files ? (
          <Text size="sm" c="dimmed">
            Configurato all'avvio con <Code>MOKIE_TLS_CERT</Code> e <Code>MOKIE_TLS_KEY</Code>: certificato e rinnovo si gestiscono da
            lì.
          </Text>
        ) : (
          <>
            <Switch
              label="HTTPS con certificato self-signed"
              description="La porta di Mokie risponde sia in HTTPS sia in HTTP: i client che non usano HTTPS continuano a funzionare. Si applica subito, senza riavvio."
              checked={enabled}
              onChange={(e) => setEnabled(e.currentTarget.checked)}
            />
            {enabled && (
              <TagsInput
                label="Nomi del server"
                description={`Nomi DNS o IP con cui i client chiamano Mokie (es. mokie.mio-namespace.svc, mokie.example.com, *.apps.example.com). Sempre inclusi: ${info.defaultHosts.join(', ')}.`}
                placeholder="aggiungi un nome e premi Invio"
                className="mono"
                value={hosts}
                onChange={setHosts}
                splitChars={[',', ' ']}
              />
            )}
            <Group gap="xs">
              <Button size="xs" onClick={save} disabled={!dirty} loading={busy}>
                Salva
              </Button>
              {info.mode === 'self-signed' && (
                <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} onClick={regenerate} disabled={busy}>
                  Rigenera certificato
                </Button>
              )}
            </Group>
          </>
        )}

        {c && (
          <Stack gap={4}>
            {info.mode === 'self-signed' && (
              <Text size="sm" c="dimmed">
                I client non si fidano del certificato finché non lo importano: scaricalo e aggiungilo al client (truststore Java,
                portachiavi, <Code>curl --cacert</Code>, CA di destinazione di una Route <Code>reencrypt</Code>). Va riscaricato se
                cambi i nomi o lo rigeneri; si rinnova da solo 30 giorni prima della scadenza.
              </Text>
            )}
            <Text size="sm">
              <b>Nomi:</b> <Code>{c.hosts.join(', ')}</Code>
            </Text>
            <Text size="sm">
              <b>Validità:</b> dal {fmtDate(c.validFrom)} al {fmtDate(c.validTo)}{' '}
              <Text span c={daysLeft < 30 ? 'red' : 'dimmed'} size="sm">
                ({daysLeft} giorni)
              </Text>
            </Text>
            <Text size="sm">
              <b>Impronta SHA-256:</b> <Code style={{ wordBreak: 'break-all' }}>{c.fingerprint256}</Code>
            </Text>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
