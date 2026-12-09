import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  Grid,
  Group,
  Modal,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { IconDatabaseImport, IconDeviceFloppy, IconFileImport, IconPlus, IconRestore, IconTrash } from '@tabler/icons-react';
import {
  DATASET_COLUMN_TYPES,
  datasetValue,
  type Collection,
  type DatasetColumn,
  type DatasetInput,
  type DatasetStatus,
} from '@mokie/shared';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import { attempt, navigate, useEvent, useLoad } from '../hooks.ts';
import { CodeEditor } from '../components/common.tsx';
import { ObjectsView, TestDataSwitch } from './ObjectsView.tsx';

type Row = Record<string, unknown>;

const NEW_DATASET: DatasetInput = {
  name: '',
  description: '',
  target: '',
  format: 'table',
  data: [],
  columns: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
  ],
  shape: 'array',
  keyColumn: '',
  collectionId: null,
  loadOnStart: false,
};

const STATUS: Record<DatasetStatus['status'], { label: string; color: string; help: string }> = {
  loaded: { label: 'caricato', color: 'teal', help: 'lo stato coincide con il dataset' },
  modified: { label: 'modificato', color: 'orange', help: 'le richieste hanno cambiato questi dati: "Ripristina" li riporta al dataset' },
  notLoaded: { label: 'non caricato', color: 'gray', help: 'nello stato non c’è ancora nulla a questo percorso' },
};

const SHAPES = [
  { value: 'array', label: 'Lista di record' },
  { value: 'byKey', label: 'Oggetto per chiave' },
  { value: 'groupBy', label: 'Liste raggruppate per chiave' },
];

const getIn = (obj: unknown, path: string) =>
  path
    .replace(/\[(\w+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .reduce<unknown>((cur, k) => (cur && typeof cur === 'object' ? (cur as Row)[k] : undefined), obj);

const toInput = (d: DatasetStatus): DatasetInput => {
  const { id, updatedAt, status, ...rest } = d;
  return rest;
};

// ---------------------------------------------------------------- page

export function TestDataPage({ id, sub }: { id?: string; sub?: string }) {
  if (id === 'objects') return <ObjectsView typeId={sub} />;
  return <DatasetsView id={id} />;
}

function DatasetsView({ id }: { id?: string }) {
  const list = useLoad(api.datasets);
  const cols = useLoad(api.collections);
  useEvent('state', () => list.reload());
  useEvent('config', (w: string) => {
    if (w === 'datasets' || w === 'import') list.reload();
    if (w === 'collections' || w === 'import') cols.reload();
  });
  const colName = new Map((cols.data ?? []).map((c) => [c.id, c.name]));
  const selected = id && id !== 'new' ? list.data?.find((d) => String(d.id) === id) : undefined;

  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 3 }}>
        <Stack gap="sm">
          <Group justify="space-between">
            <Title order={3}>Test Data</Title>
            <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => navigate('testdata/new')}>
              Nuovo
            </Button>
          </Group>
          <TestDataSwitch value="datasets" />
          <Text size="xs" c="dimmed">
            Dati di partenza dello stato condiviso. Caricando un dataset il suo contenuto viene scritto in{' '}
            <Code>state.&lt;percorso&gt;</Code>: da lì i mock lo leggono e lo modificano. <b>Ripristina</b> lo riporta al contenuto
            originale.
          </Text>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconRestore size={14} />}
            disabled={!list.data?.length}
            onClick={() =>
              confirm('Riportare allo stato iniziale tutti i dataset in uso? Le modifiche fatte dalle richieste andranno perse.') &&
              attempt(api.loadAllDatasets, 'Dataset ripristinati').then(() => list.reload())
            }
          >
            Ripristina tutti
          </Button>
          {(list.data ?? []).map((d) => (
            <UnstyledButton
              key={d.id}
              onClick={() => navigate(`testdata/${d.id}`)}
              p="xs"
              style={{
                borderRadius: 6,
                border: '1px solid var(--mantine-color-default-border)',
                background: String(d.id) === id ? 'var(--mantine-color-violet-light)' : undefined,
              }}
            >
              <Group justify="space-between" wrap="nowrap" gap={6}>
                <Text size="sm" fw={600} truncate>
                  {d.name}
                </Text>
                <Tooltip label={STATUS[d.status].help}>
                  <Badge size="xs" variant="light" color={STATUS[d.status].color}>
                    {STATUS[d.status].label}
                  </Badge>
                </Tooltip>
              </Group>
              <Text size="xs" c="dimmed" ff="monospace" truncate>
                state.{d.target}
              </Text>
              {d.collectionId !== null && (
                <Text size="xs" c="dimmed">
                  collection: {colName.get(d.collectionId) ?? '—'}
                </Text>
              )}
            </UnstyledButton>
          ))}
          {list.data?.length === 0 && (
            <Text size="sm" c="dimmed">
              Nessun dataset.
            </Text>
          )}
        </Stack>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
        {id === 'new' || selected ? (
          <DatasetEditor
            key={selected?.id ?? 'new'}
            dataset={selected}
            collections={cols.data ?? []}
            onSaved={(d) => list.reload().then(() => navigate(`testdata/${d.id}`))}
            onDeleted={() => list.reload().then(() => navigate('testdata'))}
            onLoaded={() => list.reload()}
          />
        ) : (
          <Stack align="center" mt={80} c="dimmed">
            <IconDatabaseImport size={40} stroke={1.3} />
            <Text>Seleziona un dataset o creane uno nuovo.</Text>
          </Stack>
        )}
      </Grid.Col>
    </Grid>
  );
}

// ---------------------------------------------------------------- editor

function DatasetEditor({
  dataset,
  collections,
  onSaved,
  onDeleted,
  onLoaded,
}: {
  dataset?: DatasetStatus;
  collections: Collection[];
  onSaved: (d: DatasetStatus) => void;
  onDeleted: () => void;
  onLoaded: () => void;
}) {
  const [d, setD] = useState<DatasetInput>(dataset ? toInput(dataset) : NEW_DATASET);
  const [jsonText, setJsonText] = useState(() => JSON.stringify(dataset?.format === 'json' ? dataset.data : {}, null, 2));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(!dataset);
  const [stateValue, setStateValue] = useState<unknown>(undefined);
  const set = (patch: Partial<DatasetInput>) => (setD((x) => ({ ...x, ...patch })), setDirty(true));

  const loadState = () => api.state().then((s) => setStateValue(getIn(s, d.target)), () => {});
  useEffect(() => {
    loadState();
  }, [d.target]);
  useEvent('state', loadState);

  /** the dataset as it would be saved (JSON mode: parsed editor text) */
  const current = (): DatasetInput | null => {
    if (d.format !== 'json') return d;
    try {
      return { ...d, data: JSON.parse(jsonText) };
    } catch (e) {
      setJsonError((e as Error).message);
      return null;
    }
  };
  const preview = useMemo(() => {
    if (d.format === 'json') {
      try {
        return JSON.parse(jsonText);
      } catch {
        return undefined;
      }
    }
    return datasetValue(d);
  }, [d, jsonText]);

  const switchFormat = (format: 'json' | 'table') => {
    if (format === d.format) return;
    if (format === 'json') {
      // the table becomes the JSON it produces
      setJsonText(JSON.stringify(datasetValue(d), null, 2));
      set({ format, data: datasetValue(d) });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      parsed = [];
    }
    const t = tableFromJson(parsed);
    if (!t && !confirm('Questo JSON non è una lista di record: la tabella partirà vuota. Continuare?')) return;
    set({ format, ...(t ?? { columns: NEW_DATASET.columns, data: [], shape: 'array', keyColumn: '' }) });
  };

  const save = async (): Promise<DatasetStatus | undefined> => {
    const input = current();
    if (!input) return;
    const r = await attempt(() => (dataset ? api.updateDataset(dataset.id, input) : api.createDataset(input)), 'Dataset salvato');
    if (r) {
      setDirty(false);
      onSaved(r);
    }
    return r;
  };

  const load = async () => {
    const saved = dirty ? await save() : dataset;
    if (!saved) return;
    if (saved.status === 'modified' && !confirm('Lo stato contiene modifiche fatte dalle richieste: sovrascriverle con il dataset?')) return;
    if (await attempt(() => api.loadDataset(saved.id), `Caricato in state.${saved.target}`)) {
      loadState();
      onLoaded();
    }
  };

  const status = dataset?.status;
  const stateDiffers = stateValue !== undefined && preview !== undefined && JSON.stringify(stateValue) !== JSON.stringify(preview);

  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="xs">
          <Title order={3}>{dataset ? dataset.name : 'Nuovo dataset'}</Title>
          {status && !dirty && (
            <Badge variant="light" color={STATUS[status].color}>
              {STATUS[status].label}
            </Badge>
          )}
          {dirty && dataset && <Badge color="yellow">non salvato</Badge>}
        </Group>
        <Group gap="xs">
          {dataset && (
            <Button
              size="xs"
              variant="subtle"
              color="red"
              leftSection={<IconTrash size={14} />}
              onClick={() =>
                confirm(`Eliminare il dataset "${dataset.name}"? Lo stato non viene toccato.`) &&
                attempt(() => api.deleteDataset(dataset.id), 'Eliminato').then(onDeleted)
              }
            >
              Elimina
            </Button>
          )}
          <Button size="xs" variant="default" leftSection={<IconDeviceFloppy size={14} />} onClick={save} disabled={!dirty}>
            Salva
          </Button>
          <Tooltip label={`Scrive il dataset in state.${d.target || '…'}${dirty ? ' (dopo averlo salvato)' : ''}`}>
            <Button size="xs" leftSection={<IconRestore size={14} />} onClick={load} disabled={!d.name || !d.target}>
              {status === 'notLoaded' || !dataset ? 'Carica nello stato' : 'Ripristina'}
            </Button>
          </Tooltip>
        </Group>
      </Group>

      <Grid gap="sm">
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput label="Nome" required value={d.name} onChange={(e) => set({ name: e.currentTarget.value })} placeholder="Clienti base" />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput
            label="Percorso nello stato"
            required
            className="mono"
            leftSection={<Text size="xs" c="dimmed" ff="monospace" pl={6}>state.</Text>}
            leftSectionWidth={52}
            value={d.target}
            onChange={(e) => set({ target: e.currentTarget.value.trim() })}
            placeholder="clienti"
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <Select
            label="Collection"
            description={undefined}
            placeholder="nessuna (sempre attivo)"
            clearable
            data={collections.map((c) => ({ value: String(c.id), label: c.name }))}
            value={d.collectionId === null ? null : String(d.collectionId)}
            onChange={(v) => set({ collectionId: v ? Number(v) : null })}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 8 }}>
          <TextInput label="Descrizione" value={d.description} onChange={(e) => set({ description: e.currentTarget.value })} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }} style={{ display: 'flex', alignItems: 'flex-end' }}>
          <Switch
            mb={8}
            label="Carica all'avvio del server"
            checked={d.loadOnStart}
            onChange={(e) => set({ loadOnStart: e.currentTarget.checked })}
          />
        </Grid.Col>
      </Grid>
      {d.collectionId !== null && (
        <Text size="xs" c="dimmed" mt={-8}>
          Il dataset viene caricato anche quando attivi la sua collection.
        </Text>
      )}

      <Grid>
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <Stack gap="xs">
            <Group justify="space-between">
              <SegmentedControl
                size="xs"
                value={d.format}
                onChange={(v) => switchFormat(v as 'json' | 'table')}
                data={[
                  { value: 'table', label: 'Tabella' },
                  { value: 'json', label: 'JSON' },
                ]}
              />
            </Group>
            {d.format === 'json' ? (
              <>
                <CodeEditor
                  value={jsonText}
                  onChange={(v) => {
                    setJsonText(v);
                    setJsonError(null);
                    setDirty(true);
                  }}
                  height="calc(100vh - 420px)"
                />
                {jsonError && (
                  <Text size="xs" c="red">
                    JSON non valido: {jsonError}
                  </Text>
                )}
              </>
            ) : (
              <TableEditor value={d} onChange={set} />
            )}
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 5 }}>
          <Tabs defaultValue="preview" variant="outline">
            <Tabs.List>
              <Tabs.Tab value="preview">Dataset</Tabs.Tab>
              <Tabs.Tab value="state" rightSection={stateDiffers ? <Badge size="xs" color="orange" variant="light">diverso</Badge> : null}>
                Stato attuale
              </Tabs.Tab>
              <Tabs.Tab value="usage">Esempi</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="preview" pt="xs">
              <CodeEditor value={preview === undefined ? '' : JSON.stringify(preview, null, 2)} readOnly height="calc(100vh - 420px)" />
            </Tabs.Panel>
            <Tabs.Panel value="state" pt="xs">
              {stateValue === undefined ? (
                <Text size="sm" c="dimmed">
                  Nello stato non c'è nulla in <Code>state.{d.target || '…'}</Code>.
                </Text>
              ) : (
                <CodeEditor value={JSON.stringify(stateValue, null, 2)} readOnly height="calc(100vh - 420px)" />
              )}
            </Tabs.Panel>
            <Tabs.Panel value="usage" pt="xs">
              <Usage d={d} />
            </Tabs.Panel>
          </Tabs>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}

function Usage({ d }: { d: DatasetInput }) {
  const t = d.target || 'clienti';
  const key = d.keyColumn || 'id';
  const ex =
    d.format === 'table' && d.shape === 'array'
      ? [
          ['Tutti i record', `{{json state.${t}}}`],
          ['Un record per campo', `{{json (find state.${t} '${key}' params.id)}}`],
          ['Record filtrati', `{{json (filter state.${t} '${key}' headers.personid)}}`],
          ['Condizione: esiste', `state · ${t} · hasItem · {"${key}":"{{params.id}}"}`],
          ['Effetto: togli un record', `pull · ${t} · {"${key}":"{{params.id}}"}`],
          ['Effetto: modifica un record', `update · ${t} · {"${key}":"{{params.id}}"} · {"status":"DONE"}`],
        ]
      : [
          ['Valore per chiave', `{{json (get state (concat '${t}.' headers.personid))}}`],
          ['Con fallback a []', `{{#with (get state (concat '${t}.' headers.personid))}}{{json this}}{{else}}[]{{/with}}`],
          ['Condizione: chiave esiste', `state · ${t}.{{headers.personid}} · exists`],
          ['Effetto: togli un elemento', `pull · ${t}.{{headers.personid}} · {"id":"{{body.id}}"}`],
          ['Effetto: modifica un elemento', `update · ${t}.{{headers.personid}} · {"id":"{{body.id}}"} · {"status":"PAID"}`],
        ];
  return (
    <Stack gap={8}>
      {ex.map(([label, code]) => (
        <div key={label}>
          <Text size="xs" fw={600}>
            {label}
          </Text>
          <Code block fz={12} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {code}
          </Code>
        </div>
      ))}
      <Text size="xs" c="dimmed">
        Negli script: <Code>state.find(path, criterio)</Code>, <Code>state.filter(…)</Code>, <Code>state.pull(…)</Code>,{' '}
        <Code>state.update(path, criterio, modifiche)</Code>.
      </Text>
    </Stack>
  );
}

// ---------------------------------------------------------------- table editor

const cellText = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function TableEditor({ value, onChange }: { value: DatasetInput; onChange: (p: Partial<DatasetInput>) => void }) {
  const rows = (Array.isArray(value.data) ? value.data : []) as Row[];
  const columns = value.columns;
  const [importOpen, setImportOpen] = useState(false);

  const setRows = (r: Row[]) => onChange({ data: r });
  const setColumns = (c: DatasetColumn[], renamed?: [string, string]) => {
    const patch: Partial<DatasetInput> = { columns: c };
    if (renamed) {
      const [from, to] = renamed;
      patch.data = rows.map((r) => {
        const { [from]: v, ...rest } = r;
        return { ...rest, [to]: v };
      });
      if (value.keyColumn === from) patch.keyColumn = to;
    }
    onChange(patch);
  };
  const newColName = () => {
    let i = columns.length + 1;
    while (columns.some((c) => c.name === `col${i}`)) i++;
    return `col${i}`;
  };

  return (
    <Stack gap="xs">
      <Group gap="xs" align="flex-end">
        <Select
          size="xs"
          label="Nello stato come"
          w={220}
          data={SHAPES}
          value={value.shape}
          allowDeselect={false}
          onChange={(v) => onChange({ shape: v as DatasetInput['shape'], keyColumn: value.keyColumn || columns[0]?.name || '' })}
        />
        {value.shape !== 'array' && (
          <Select
            size="xs"
            label="Colonna chiave"
            w={160}
            data={columns.map((c) => c.name)}
            value={value.keyColumn || null}
            onChange={(v) => onChange({ keyColumn: v ?? '' })}
          />
        )}
        <Group gap="xs" ml="auto">
          <Button size="xs" variant="default" leftSection={<IconFileImport size={14} />} onClick={() => setImportOpen(true)}>
            Importa CSV / JSON
          </Button>
        </Group>
      </Group>
      <ScrollArea h="calc(100vh - 470px)" type="auto" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6 }}>
        <Table withColumnBorders stickyHeader fz="xs" verticalSpacing={2} horizontalSpacing={4}>
          <Table.Thead>
            <Table.Tr>
              {columns.map((c, i) => (
                <Table.Th key={i} miw={140}>
                  <Group gap={2} wrap="nowrap">
                    <TextInput
                      size="xs"
                      variant="unstyled"
                      fw={700}
                      className="mono"
                      value={c.name}
                      onChange={(e) => {
                        const name = e.currentTarget.value;
                        setColumns(
                          columns.map((x, j) => (j === i ? { ...x, name } : x)),
                          [c.name, name],
                        );
                      }}
                      style={{ flex: 1 }}
                    />
                    {value.keyColumn === c.name && value.shape !== 'array' && (
                      <Badge size="xs" variant="light">
                        chiave
                      </Badge>
                    )}
                    <Select
                      size="xs"
                      variant="unstyled"
                      w={74}
                      data={DATASET_COLUMN_TYPES as unknown as string[]}
                      value={c.type}
                      allowDeselect={false}
                      onChange={(v) => setColumns(columns.map((x, j) => (j === i ? { ...x, type: v as DatasetColumn['type'] } : x)))}
                    />
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="red"
                      onClick={() => {
                        setColumns(columns.filter((_, j) => j !== i));
                        setRows(rows.map(({ [c.name]: _drop, ...r }) => r));
                      }}
                    >
                      <IconTrash size={12} />
                    </ActionIcon>
                  </Group>
                </Table.Th>
              ))}
              <Table.Th w={36}>
                <Tooltip label="Aggiungi colonna">
                  <ActionIcon size="sm" variant="light" onClick={() => setColumns([...columns, { name: newColName(), type: 'string' }])}>
                    <IconPlus size={14} />
                  </ActionIcon>
                </Tooltip>
              </Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r, i) => (
              <Table.Tr key={i}>
                {columns.map((c) => (
                  <Table.Td key={c.name} p={0}>
                    <TextInput
                      size="xs"
                      variant="unstyled"
                      px={6}
                      className="mono"
                      value={cellText(r[c.name])}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        setRows(rows.map((x, j) => (j === i ? { ...x, [c.name]: v } : x)));
                      }}
                    />
                  </Table.Td>
                ))}
                <Table.Td>
                  <ActionIcon size="sm" variant="subtle" color="red" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                    <IconTrash size={14} />
                  </ActionIcon>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea>
      <Group justify="space-between">
        <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setRows([...rows, {}])} disabled={!columns.length}>
          Aggiungi riga
        </Button>
        <Text size="xs" c="dimmed">
          {rows.length} righe · {columns.length} colonne
        </Text>
      </Group>
      <ImportModal
        opened={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={(t, replace) => {
          if (replace) onChange({ columns: t.columns, data: t.data });
          else {
            const names = new Set(columns.map((c) => c.name));
            onChange({ columns: [...columns, ...t.columns.filter((c) => !names.has(c.name))], data: [...rows, ...(t.data as Row[])] });
          }
          setImportOpen(false);
        }}
      />
    </Stack>
  );
}

// ---------------------------------------------------------------- import

type ParsedTable = { columns: DatasetColumn[]; data: Row[] };

function inferType(values: unknown[]): DatasetColumn['type'] {
  const present = values.filter((v) => v !== undefined && v !== null && v !== '');
  if (!present.length) return 'string';
  if (present.some((v) => typeof v === 'object')) return 'json';
  if (present.every((v) => typeof v === 'number')) return 'number';
  if (present.every((v) => typeof v === 'boolean')) return 'boolean';
  return 'string';
}

/** A JSON array of objects becomes a table (columns = union of keys, in order of appearance). */
function tableFromJson(v: unknown): (ParsedTable & { shape: 'array'; keyColumn: string }) | null {
  if (!Array.isArray(v) || !v.length || !v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return null;
  const names: string[] = [];
  for (const r of v as Row[]) for (const k of Object.keys(r)) if (!names.includes(k)) names.push(k);
  return {
    columns: names.map((name) => ({ name, type: inferType((v as Row[]).map((r) => r[name])) })),
    data: v as Row[],
    shape: 'array',
    keyColumn: '',
  };
}

/** CSV with header row; delimiter guessed among , ; tab; supports "quoted, fields" and "" escapes. */
function parseCsv(text: string): ParsedTable {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const delim = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delim) row.push(field), (field = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((x) => x !== '')) records.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((x) => x !== '')) records.push(row);
  const [header = [], ...body] = records;
  const names = header.map((h, i) => h.trim() || `col${i + 1}`);
  const data = body.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ''])));
  return { columns: names.map((name) => ({ name, type: 'string' })), data };
}

function ImportModal({ opened, onClose, onImport }: { opened: boolean; onClose: () => void; onImport: (t: ParsedTable, replace: boolean) => void }) {
  const [text, setText] = useState('');
  const [replace, setReplace] = useState(true);
  const parsed = useMemo((): ParsedTable | string | null => {
    const t = text.trim();
    if (!t) return null;
    if (t.startsWith('[') || t.startsWith('{')) {
      try {
        const v = JSON.parse(t);
        return tableFromJson(Array.isArray(v) ? v : [v]) ?? 'Il JSON deve essere una lista di oggetti';
      } catch (e) {
        return 'JSON non valido: ' + (e as Error).message;
      }
    }
    const csv = parseCsv(text);
    return csv.columns.length ? csv : 'CSV vuoto';
  }, [text]);

  return (
    <Modal opened={opened} onClose={onClose} title="Importa righe" size="lg">
      <Stack>
        <Text size="sm" c="dimmed">
          Incolla un CSV (prima riga = nomi delle colonne; separatore <Code>,</Code> <Code>;</Code> o tab) oppure un array JSON di
          oggetti.
        </Text>
        <Textarea
          autosize
          minRows={8}
          maxRows={18}
          className="mono"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          placeholder={'cf;titleid;amount\nCODICE_FISCALE_1;12313212;123.3\nCODICE_FISCALE_1;222332;1223.3'}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
        />
        {typeof parsed === 'string' && (
          <Alert color="red" p="xs">
            {parsed}
          </Alert>
        )}
        {parsed && typeof parsed === 'object' && (
          <Text size="sm">
            {parsed.data.length} righe · colonne: <Code>{parsed.columns.map((c) => c.name).join(', ')}</Code>
          </Text>
        )}
        <Group justify="space-between">
          <Switch label="Sostituisci la tabella attuale" checked={replace} onChange={(e) => setReplace(e.currentTarget.checked)} />
          <Button disabled={!parsed || typeof parsed === 'string'} onClick={() => parsed && typeof parsed === 'object' && (onImport(parsed, replace), setText(''))}>
            Importa
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
