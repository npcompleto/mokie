import { Badge, Button, Card, Checkbox, Code, FileButton, Group, NumberInput, Select, Stack, TagsInput, Text, TextInput, Title } from '@mantine/core';
import { IconDownload, IconLock, IconUpload } from '@tabler/icons-react';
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

/** HTTPS of the main port: certificate details and download (the private key stays on the server). */
function HttpsCard() {
  const { data } = useLoad<TlsInfo>(api.tls);
  if (!data) return null;
  if (!data.enabled)
    return (
      <Card withBorder>
        <Group gap="xs" mb={4}>
          <IconLock size={16} />
          <Text fw={600}>HTTPS</Text>
          <Badge size="sm" color="gray" variant="light">
            non attivo
          </Badge>
        </Group>
        <Text size="sm" c="dimmed">
          Per attivarlo con un certificato generato da Mokie avvia con <Code>MOKIE_TLS_SELF_SIGNED=true</Code> (i nomi del server in{' '}
          <Code>MOKIE_TLS_HOSTS</Code>), oppure indica un certificato con <Code>MOKIE_TLS_CERT</Code> e <Code>MOKIE_TLS_KEY</Code>.
        </Text>
      </Card>
    );
  const daysLeft = Math.floor((new Date(data.validTo).getTime() - Date.now()) / 86_400_000);
  return (
    <Card withBorder>
      <Stack gap="xs">
        <Group justify="space-between">
          <Group gap="xs">
            <IconLock size={16} />
            <Text fw={600}>HTTPS</Text>
            <Badge size="sm" variant="light" color={data.selfSigned ? 'orange' : 'green'}>
              {data.selfSigned ? 'certificato self-signed' : 'certificato da file'}
            </Badge>
          </Group>
          <Group gap="xs">
            <Button component="a" href={`${API_BASE}/tls/certificate`} download size="xs" leftSection={<IconDownload size={14} />}>
              Scarica certificato (.crt)
            </Button>
            <Button component="a" href={`${API_BASE}/tls/certificate?format=der`} download size="xs" variant="default">
              .cer (DER)
            </Button>
          </Group>
        </Group>
        {data.selfSigned && (
          <Text size="sm" c="dimmed">
            Generato da Mokie e salvato accanto al database. I client non lo riconoscono finché non lo aggiungono ai certificati
            fidati: scaricalo e importalo nel client (truststore Java, keychain, <Code>curl --cacert</Code>, CA di destinazione di una
            Route <Code>reencrypt</Code>). Viene rigenerato solo se mancano nomi di <Code>MOKIE_TLS_HOSTS</Code> o se mancano meno
            di 30 giorni alla scadenza: in quel caso va scaricato di nuovo.
          </Text>
        )}
        <Text size="sm">
          <b>Nomi:</b> <Code>{data.hosts.join(', ')}</Code>
        </Text>
        <Text size="sm">
          <b>Validità:</b> dal {fmtDate(data.validFrom)} al {fmtDate(data.validTo)}{' '}
          <Text span c={daysLeft < 30 ? 'red' : 'dimmed'} size="sm">
            ({daysLeft} giorni)
          </Text>
        </Text>
        <Text size="sm">
          <b>Impronta SHA-256:</b>{' '}
          <Code style={{ wordBreak: 'break-all' }}>{data.fingerprint256}</Code>
        </Text>
      </Stack>
    </Card>
  );
}
