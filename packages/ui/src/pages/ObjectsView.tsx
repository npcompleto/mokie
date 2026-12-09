import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  Grid,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Tabs,
  TagsInput,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { IconBox, IconDeviceFloppy, IconPencil, IconPlus, IconRefresh, IconRestore, IconTrash, IconUpload } from '@tabler/icons-react';
import {
  defaultObjectTemplate,
  isRandomKind,
  type Collection,
  type LoadStatus,
  type ObjectField,
  type ObjectFieldKind,
  type ObjectInstanceStatus,
  type ObjectTypeInput,
  type ObjectTypeStatus,
} from '@mokie/shared';
import { useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import { attempt, navigate, useEvent, useLoad } from '../hooks.ts';
import { CodeEditor } from '../components/common.tsx';

/** Dataset | Oggetti, at the top of the list column of Test Data */
export function TestDataSwitch({ value }: { value: 'datasets' | 'objects' }) {
  return (
    <SegmentedControl
      size="xs"
      fullWidth
      value={value}
      onChange={(v) => navigate(v === 'objects' ? 'testdata/objects' : 'testdata')}
      data={[
        { value: 'datasets', label: 'Dataset' },
        { value: 'objects', label: 'Oggetti' },
      ]}
    />
  );
}

const STATUS: Record<LoadStatus, { label: string; color: string; help: string }> = {
  loaded: { label: 'caricato', color: 'teal', help: 'lo stato coincide con le istanze' },
  modified: { label: 'modificato', color: 'orange', help: 'le richieste hanno cambiato questi dati: "Carica" li riporta alle istanze' },
  notLoaded: { label: 'non caricato', color: 'gray', help: 'nello stato non ci sono ancora questi dati' },
};
const StatusBadge = ({ s }: { s: LoadStatus }) => (
  <Tooltip label={STATUS[s].help}>
    <Badge size="xs" variant="light" color={STATUS[s].color}>
      {STATUS[s].label}
    </Badge>
  </Tooltip>
);

const KINDS: { group: string; items: { value: ObjectFieldKind; label: string }[] }[] = [
  {
    group: "Valore scritto nell'istanza",
    items: [
      { value: 'text', label: 'Testo' },
      { value: 'number', label: 'Numero' },
      { value: 'boolean', label: 'Sì / No' },
      { value: 'date', label: 'Data' },
    ],
  },
  {
    group: 'Casuale (generato alla creazione)',
    items: [
      { value: 'pattern', label: 'Schema (es. POL-######)' },
      { value: 'list', label: 'Valore da un elenco' },
      { value: 'randomNumber', label: 'Numero in un intervallo' },
      { value: 'randomDate', label: 'Data in un intervallo' },
      { value: 'uuid', label: 'UUID' },
      { value: 'fiscalCode', label: 'Codice fiscale' },
    ],
  },
  { group: 'Altro', items: [{ value: 'reference', label: "Riferimento a un'istanza" }] },
];

// ids only need to be unique within a type; crypto.randomUUID needs a secure context (not plain http)
const newId = () => Math.random().toString(36).slice(2, 10);
const newField = (n: number): ObjectField => ({
  id: newId(),
  name: `campo${n}`,
  kind: 'text',
  pattern: '',
  values: [],
  min: 0,
  max: 1000,
  decimals: 0,
  from: '-1y',
  to: 'oggi',
  withTime: false,
  surnameField: '',
  nameField: '',
  birthDateField: '',
  sexField: '',
  birthPlace: '',
  refType: '',
});

const NEW_TYPE: ObjectTypeInput = {
  name: '',
  description: '',
  fields: [{ ...newField(1), name: 'numero', kind: 'pattern', pattern: 'POL-######' }],
  template: '',
  target: '',
  keyField: 'numero',
  collectionId: null,
  loadOnStart: false,
};

const toInput = (t: ObjectTypeStatus): ObjectTypeInput => {
  const { id, updatedAt, status, instances, ...rest } = t;
  return rest;
};

// ---------------------------------------------------------------- page

export function ObjectsView({ typeId }: { typeId?: string }) {
  const list = useLoad(api.objectTypes);
  const cols = useLoad(api.collections);
  useEvent('state', () => list.reload());
  useEvent('config', (w: string) => {
    if (w === 'datasets' || w === 'import') list.reload();
    if (w === 'collections' || w === 'import') cols.reload();
  });
  const types = list.data ?? [];
  const selected = typeId && typeId !== 'new' ? types.find((t) => String(t.id) === typeId) : undefined;

  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 3 }}>
        <Stack gap="sm">
          <Group justify="space-between">
            <Title order={3}>Test Data</Title>
            <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => navigate('testdata/objects/new')}>
              Nuovo tipo
            </Button>
          </Group>
          <TestDataSwitch value="objects" />
          <Text size="xs" c="dimmed">
            Un <b>tipo</b> (es. Polizza) definisce i campi e il JSON che ogni istanza scrive nello stato. Le <b>istanze</b> hanno valori
            propri, anche casuali, fissati alla creazione: ricaricarle riporta lo stato sempre agli stessi dati. Un campo{' '}
            <i>riferimento</i> richiama i valori di un'istanza di un altro tipo.
          </Text>
          {types.map((t) => (
            <UnstyledButton
              key={t.id}
              onClick={() => navigate(`testdata/objects/${t.id}`)}
              p="xs"
              style={{
                borderRadius: 6,
                border: '1px solid var(--mantine-color-default-border)',
                background: String(t.id) === typeId ? 'var(--mantine-color-violet-light)' : undefined,
              }}
            >
              <Group justify="space-between" wrap="nowrap" gap={6}>
                <Text size="sm" fw={600} truncate>
                  {t.name}
                </Text>
                <StatusBadge s={t.status} />
              </Group>
              <Text size="xs" c="dimmed" ff="monospace" truncate>
                state.{t.target} · {t.instances.length} {t.instances.length === 1 ? 'istanza' : 'istanze'}
              </Text>
            </UnstyledButton>
          ))}
          {list.data?.length === 0 && (
            <Text size="sm" c="dimmed">
              Nessun tipo.
            </Text>
          )}
        </Stack>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
        {typeId === 'new' || selected ? (
          <TypeEditor
            key={selected?.id ?? 'new'}
            type={selected}
            types={types}
            collections={cols.data ?? []}
            onSaved={(t) => list.reload().then(() => navigate(`testdata/objects/${t.id}`))}
            onDeleted={() => list.reload().then(() => navigate('testdata/objects'))}
            onChanged={() => list.reload()}
          />
        ) : (
          <Stack align="center" mt={80} c="dimmed">
            <IconBox size={40} stroke={1.3} />
            <Text>Seleziona un tipo o creane uno nuovo.</Text>
          </Stack>
        )}
      </Grid.Col>
    </Grid>
  );
}

// ---------------------------------------------------------------- type editor

function TypeEditor({
  type,
  types,
  collections,
  onSaved,
  onDeleted,
  onChanged,
}: {
  type?: ObjectTypeStatus;
  types: ObjectTypeStatus[];
  collections: Collection[];
  onSaved: (t: ObjectTypeStatus) => void;
  onDeleted: () => void;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState<ObjectTypeInput>(type ? toInput(type) : NEW_TYPE);
  const set = (p: Partial<ObjectTypeInput>) => setDraft((d) => ({ ...d, ...p }));
  const dirty = !type || JSON.stringify(toInput(type)) !== JSON.stringify(draft);
  const [tab, setTab] = useState<string | null>(type ? 'instances' : 'fields');

  const save = async () => {
    const r = await attempt(() => (type ? api.updateObjectType(type.id, draft) : api.createObjectType(draft)), 'Tipo salvato');
    if (r) onSaved(r);
  };
  const remove = async () => {
    if (!type || !confirm(`Eliminare il tipo "${type.name}" e tutte le sue istanze?`)) return;
    if (await attempt(() => api.deleteObjectType(type.id), 'Tipo eliminato')) onDeleted();
  };
  const loadAll = async () => {
    if (!type) return;
    if (await attempt(() => api.loadObjectType(type.id), `Istanze caricate in state.${type.target}`)) onChanged();
  };

  return (
    <Stack>
      <Group justify="space-between" align="flex-end">
        <Group align="flex-end">
          <TextInput label="Nome del tipo" placeholder="Polizza" value={draft.name} onChange={(e) => set({ name: e.currentTarget.value })} w={220} />
          {type && <StatusBadge s={type.status} />}
        </Group>
        <Group gap="xs">
          {type && (
            <Tooltip label={`Scrive tutte le istanze in state.${type.target}, sostituendo quello che c'è`}>
              <Button size="xs" variant="default" leftSection={<IconRestore size={14} />} onClick={loadAll} disabled={dirty}>
                Carica tutte
              </Button>
            </Tooltip>
          )}
          {type && (
            <ActionIcon variant="default" color="red" size="lg" onClick={remove} aria-label="Elimina tipo">
              <IconTrash size={16} />
            </ActionIcon>
          )}
          <Button size="xs" leftSection={<IconDeviceFloppy size={14} />} onClick={save} disabled={!dirty}>
            Salva
          </Button>
        </Group>
      </Group>

      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="instances">Istanze{type ? ` (${type.instances.length})` : ''}</Tabs.Tab>
          <Tabs.Tab value="fields">Campi ({draft.fields.length})</Tabs.Tab>
          <Tabs.Tab value="json">JSON</Tabs.Tab>
          <Tabs.Tab value="state">Stato</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="instances" pt="md">
          {type ? (
            <Instances type={type} types={types} dirty={dirty} onChanged={onChanged} />
          ) : (
            <Text c="dimmed" size="sm">
              Salva il tipo per aggiungere le istanze.
            </Text>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="fields" pt="md">
          <FieldsEditor draft={draft} set={set} types={types} />
        </Tabs.Panel>

        <Tabs.Panel value="json" pt="md">
          <TemplateEditor draft={draft} set={set} type={type} />
        </Tabs.Panel>

        <Tabs.Panel value="state" pt="md">
          <Stack maw={620}>
            <TextInput
              label="Percorso nello stato"
              description="Le istanze diventano gli elementi di un array a questo percorso, es. rinnovi.polizze"
              placeholder="rinnovi.polizze"
              className="mono"
              value={draft.target}
              onChange={(e) => set({ target: e.currentTarget.value })}
            />
            <TextInput
              label="Campo chiave nel JSON"
              description="Riconosce l'elemento di un'istanza nell'array, per caricarne una sola. Di solito il numero (es. numero o polizza.numero)."
              placeholder="numero"
              className="mono"
              value={draft.keyField}
              onChange={(e) => set({ keyField: e.currentTarget.value })}
            />
            <Textarea label="Descrizione" autosize minRows={2} value={draft.description} onChange={(e) => set({ description: e.currentTarget.value })} />
            <Select
              label="Collection"
              description="Con una collection, le istanze vengono caricate quando la attivi e solo se è attiva"
              clearable
              placeholder="nessuna"
              data={collections.map((c) => ({ value: String(c.id), label: c.name }))}
              value={draft.collectionId === null ? null : String(draft.collectionId)}
              onChange={(v) => set({ collectionId: v ? Number(v) : null })}
            />
            <Switch
              label="Carica all'avvio di Mokie"
              description="Altrimenti all'avvio resta lo stato salvato dall'esecuzione precedente"
              checked={draft.loadOnStart}
              onChange={(e) => set({ loadOnStart: e.currentTarget.checked })}
            />
          </Stack>
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

// ---------------------------------------------------------------- fields

function FieldsEditor({ draft, set, types }: { draft: ObjectTypeInput; set: (p: Partial<ObjectTypeInput>) => void; types: ObjectTypeStatus[] }) {
  const update = (i: number, p: Partial<ObjectField>) => set({ fields: draft.fields.map((f, n) => (n === i ? { ...f, ...p } : f)) });
  const names = draft.fields.map((f) => f.name);
  const others = (self: string) => names.filter((n) => n !== self);
  const typeNames = [...new Set([...types.map((t) => t.name), draft.name].filter(Boolean))];
  return (
    <Stack>
      <Text size="xs" c="dimmed">
        I campi casuali ricevono un valore quando crei un'istanza, diverso da quello delle altre istanze; poi restano fissi finché
        non premi <b>Rigenera</b>. Rinominare un campo mantiene i valori delle istanze; un nuovo campo casuale riceve subito un
        valore in tutte le istanze.
      </Text>
      {draft.fields.map((f, i) => (
        <Group key={f.id} align="flex-start" wrap="nowrap" gap="xs" p="xs" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6 }}>
          <TextInput label="Nome" className="mono" w={170} value={f.name} onChange={(e) => update(i, { name: e.currentTarget.value })} />
          <Select
            label="Tipo"
            w={230}
            allowDeselect={false}
            data={KINDS}
            value={f.kind}
            onChange={(v) => v && update(i, { kind: v as ObjectFieldKind })}
          />
          <Group gap="xs" align="flex-start" style={{ flex: 1 }}>
            {f.kind === 'pattern' && (
              <TextInput
                label="Schema"
                description="# cifra · ? lettera · * lettera o cifra · \ carattere letterale"
                className="mono"
                placeholder="POL-######"
                style={{ flex: 1 }}
                value={f.pattern}
                onChange={(e) => update(i, { pattern: e.currentTarget.value })}
              />
            )}
            {f.kind === 'list' && (
              <TagsInput
                label="Valori"
                placeholder="aggiungi e premi Invio"
                style={{ flex: 1 }}
                value={f.values}
                onChange={(v) => update(i, { values: v })}
              />
            )}
            {f.kind === 'randomNumber' && (
              <>
                <NumberInput label="Da" w={110} value={f.min} onChange={(v) => update(i, { min: Number(v) || 0 })} />
                <NumberInput label="A" w={110} value={f.max} onChange={(v) => update(i, { max: Number(v) || 0 })} />
                <NumberInput label="Decimali" w={90} min={0} max={6} value={f.decimals} onChange={(v) => update(i, { decimals: Number(v) || 0 })} />
              </>
            )}
            {f.kind === 'randomDate' && (
              <>
                <TextInput label="Da" placeholder="-1y" className="mono" w={130} value={f.from} onChange={(e) => update(i, { from: e.currentTarget.value })} />
                <TextInput label="A" placeholder="oggi" className="mono" w={130} value={f.to} onChange={(e) => update(i, { to: e.currentTarget.value })} />
                <Stack gap={6} mt={4}>
                  <Switch label="con ora" checked={f.withTime} onChange={(e) => update(i, { withTime: e.currentTarget.checked })} />
                  <Text size="xs" c="dimmed">
                    AAAA-MM-GG · oggi · -30d · +2m · -1y
                  </Text>
                </Stack>
              </>
            )}
            {f.kind === 'fiscalCode' && (
              <Stack gap={4} style={{ flex: 1 }}>
                <Text size="xs" c="dimmed">
                  Calcolato dai campi indicati dell'istanza (vuoto = casuale). Sesso: un valore che inizia con F o M.
                </Text>
                <Group gap="xs">
                  {(
                    [
                      ['surnameField', 'Cognome'],
                      ['nameField', 'Nome'],
                      ['birthDateField', 'Data di nascita'],
                      ['sexField', 'Sesso'],
                    ] as const
                  ).map(([k, label]) => (
                    <Select
                      key={k}
                      label={label}
                      w={140}
                      clearable
                      placeholder="casuale"
                      data={others(f.name)}
                      value={f[k] || null}
                      onChange={(v) => update(i, { [k]: v ?? '' })}
                    />
                  ))}
                  <TextInput
                    label="Comune"
                    placeholder="H501"
                    className="mono"
                    w={90}
                    value={f.birthPlace}
                    onChange={(e) => update(i, { birthPlace: e.currentTarget.value.toUpperCase() })}
                  />
                </Group>
              </Stack>
            )}
            {f.kind === 'reference' && (
              <Select
                label="Istanza di"
                description={`nel JSON: {{${f.name}.campo}}`}
                w={240}
                allowDeselect={false}
                placeholder="scegli il tipo"
                data={typeNames}
                value={f.refType || null}
                onChange={(v) => update(i, { refType: v ?? '' })}
              />
            )}
          </Group>
          <ActionIcon
            variant="subtle"
            color="red"
            mt={26}
            aria-label="Rimuovi campo"
            onClick={() => set({ fields: draft.fields.filter((_, n) => n !== i) })}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Group>
      ))}
      <Group>
        <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={() => set({ fields: [...draft.fields, newField(draft.fields.length + 1)] })}>
          Aggiungi campo
        </Button>
      </Group>
    </Stack>
  );
}

// ---------------------------------------------------------------- JSON template

function TemplateEditor({ draft, set, type }: { draft: ObjectTypeInput; set: (p: Partial<ObjectTypeInput>) => void; type?: ObjectTypeStatus }) {
  const [instanceId, setInstanceId] = useState<string | null>(type?.instances[0] ? String(type.instances[0].id) : null);
  const [preview, setPreview] = useState<{ json?: unknown; error?: string } | null>(null);
  const template = draft.template || defaultObjectTemplate(draft.fields);
  useEffect(() => {
    if (!type || !instanceId) return setPreview(null);
    const t = setTimeout(() => {
      api
        .previewObject(type.id, template, draft.fields, Number(instanceId))
        .then(setPreview)
        .catch((e: Error) => setPreview({ error: e.message }));
    }, 300);
    return () => clearTimeout(t);
  }, [type, template, draft.fields, instanceId]);

  return (
    <Grid>
      <Grid.Col span={{ base: 12, lg: 7 }}>
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="sm" fw={600}>
              JSON di un'istanza nello stato
            </Text>
            <Button size="compact-xs" variant="default" onClick={() => set({ template: defaultObjectTemplate(draft.fields) })}>
              Rigenera dai campi
            </Button>
          </Group>
          <CodeEditor value={template} onChange={(v) => set({ template: v })} height="360px" />
          <Text size="xs" c="dimmed">
            Template Handlebars, come nelle risposte dei mock. <Code>{'{{json campo}}'}</Code> scrive il valore con le virgolette
            giuste (testo, numero, null); <Code>{'{{riferimento.campo}}'}</Code> legge un campo dell'istanza collegata,{' '}
            <Code>{'{{json riferimento}}'}</Code> tutti i suoi valori; <Code>{'{{_name}}'}</Code> è il nome dell'istanza. Valgono gli
            helper dei mock (<Code>upper</Code>, <Code>concat</Code>, <Code>add</Code>, …).
          </Text>
        </Stack>
      </Grid.Col>
      <Grid.Col span={{ base: 12, lg: 5 }}>
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="sm" fw={600}>
              Anteprima
            </Text>
            {type && type.instances.length > 0 && (
              <Select
                size="xs"
                w={180}
                allowDeselect={false}
                data={type.instances.map((i) => ({ value: String(i.id), label: i.name }))}
                value={instanceId}
                onChange={setInstanceId}
              />
            )}
          </Group>
          {!type || !type.instances.length ? (
            <Text size="sm" c="dimmed">
              L'anteprima usa un'istanza: salva il tipo e creane una.
            </Text>
          ) : preview?.error ? (
            <Alert color="red" p="xs">
              <Text size="xs" ff="monospace" style={{ whiteSpace: 'pre-wrap' }}>
                {preview.error}
              </Text>
            </Alert>
          ) : (
            <CodeEditor readOnly value={preview ? JSON.stringify(preview.json, null, 2) : ''} height="360px" />
          )}
        </Stack>
      </Grid.Col>
    </Grid>
  );
}

// ---------------------------------------------------------------- instances

const shown = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function Instances({ type, types, dirty, onChanged }: { type: ObjectTypeStatus; types: ObjectTypeStatus[]; dirty: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<ObjectInstanceStatus | 'new' | null>(null);
  const instanceName = new Map(types.flatMap((t) => t.instances.map((i) => [i.id, i.name] as const)));
  const cell = (f: ObjectField, v: unknown) => (f.kind === 'reference' ? (typeof v === 'number' ? (instanceName.get(v) ?? '?') : '') : shown(v));
  const load = async (i: ObjectInstanceStatus) => {
    if (await attempt(() => api.loadObjectInstance(i.id), `"${i.name}" caricata in state.${type.target}`)) onChanged();
  };
  const remove = async (i: ObjectInstanceStatus) => {
    if (!confirm(`Eliminare l'istanza "${i.name}"?`)) return;
    if (await attempt(() => api.deleteObjectInstance(i.id), 'Istanza eliminata')) onChanged();
  };

  return (
    <Stack>
      {dirty && (
        <Alert color="yellow" p="xs">
          <Text size="xs">Il tipo ha modifiche non salvate: salvalo prima di lavorare sulle istanze.</Text>
        </Alert>
      )}
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          Ogni istanza diventa un elemento di <Code>state.{type.target}</Code>. <b>Carica</b> su una riga riscrive solo il suo
          elemento (riconosciuto da <Code>{type.keyField || 'campo chiave non impostato'}</Code>); <b>Carica tutte</b> riscrive l'array.
        </Text>
        <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setEditing('new')} disabled={dirty}>
          Nuova istanza
        </Button>
      </Group>
      {type.instances.length > 0 && (
        <Table.ScrollContainer minWidth={500}>
          <Table fz="sm" striped="even" verticalSpacing={4}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Istanza</Table.Th>
                {type.fields.map((f) => (
                  <Table.Th key={f.id} ff="monospace">
                    {f.name}
                  </Table.Th>
                ))}
                <Table.Th>Stato</Table.Th>
                <Table.Th w={110} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {type.instances.map((i) => (
                <Table.Tr key={i.id}>
                  <Table.Td fw={600}>{i.name}</Table.Td>
                  {type.fields.map((f) => (
                    <Table.Td key={f.id} ff="monospace" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cell(f, i.values[f.name])}
                    </Table.Td>
                  ))}
                  <Table.Td>
                    {i.error ? (
                      <Tooltip label={i.error} multiline w={360}>
                        <Badge size="xs" color="red" variant="light">
                          errore nel JSON
                        </Badge>
                      </Tooltip>
                    ) : (
                      <StatusBadge s={i.status} />
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Group gap={2} wrap="nowrap">
                      <Tooltip label={type.keyField ? 'Carica nello stato' : 'Imposta il campo chiave (scheda Stato) per caricare una sola istanza'}>
                        <ActionIcon variant="subtle" onClick={() => load(i)} disabled={dirty || !type.keyField || !!i.error} aria-label="Carica">
                          <IconUpload size={16} />
                        </ActionIcon>
                      </Tooltip>
                      <Tooltip label="Modifica">
                        <ActionIcon variant="subtle" onClick={() => setEditing(i)} disabled={dirty} aria-label="Modifica">
                          <IconPencil size={16} />
                        </ActionIcon>
                      </Tooltip>
                      <Tooltip label="Elimina">
                        <ActionIcon variant="subtle" color="red" onClick={() => remove(i)} aria-label="Elimina">
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {editing && (
        <InstanceModal
          type={type}
          types={types}
          instance={editing === 'new' ? undefined : (type.instances.find((i) => i.id === editing.id) ?? editing)}
          onClose={() => setEditing(null)}
          onChanged={onChanged}
        />
      )}
    </Stack>
  );
}

function InstanceModal({
  type,
  types,
  instance,
  onClose,
  onChanged,
}: {
  type: ObjectTypeStatus;
  types: ObjectTypeStatus[];
  instance?: ObjectInstanceStatus;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState(instance?.name ?? '');
  const [values, setValues] = useState<Record<string, unknown>>(instance?.values ?? {});
  useEffect(() => {
    // after "Rigenera" the instance comes back with new values
    if (instance) setValues(instance.values);
  }, [instance]);
  const setValue = (k: string, v: unknown) => setValues((cur) => ({ ...cur, [k]: v }));

  const save = async () => {
    // a random field left empty in a new instance is generated by the server
    const clean = Object.fromEntries(Object.entries(values).filter(([k, v]) => !(v === '' && !instance && isRandomKind(type.fields.find((f) => f.name === k)?.kind ?? 'text'))));
    const r = instance
      ? await attempt(() => api.updateObjectInstance(instance.id, { name, values: clean }), 'Istanza salvata')
      : await attempt(() => api.createObjectInstance(type.id, { name, values: clean }), 'Istanza creata');
    if (r) {
      onChanged();
      onClose();
    }
  };
  const regenerate = async (fields?: string[]) => {
    if (instance && (await attempt(() => api.regenerateObjectInstance(instance.id, fields)))) onChanged();
  };

  return (
    <Modal opened onClose={onClose} title={instance ? `Istanza "${instance.name}"` : `Nuova istanza di ${type.name}`} size="xl">
      <Grid>
        <Grid.Col span={{ base: 12, md: instance ? 6 : 12 }}>
          <Stack gap="xs">
            <TextInput label="Nome dell'istanza" placeholder="polizza-mario" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
            {type.fields.map((f) => (
              <FieldInput
                key={f.id}
                field={f}
                value={values[f.name]}
                onChange={(v) => setValue(f.name, v)}
                types={types}
                isNew={!instance}
                onRegenerate={instance && isRandomKind(f.kind) ? () => regenerate([f.name]) : undefined}
              />
            ))}
            {instance && type.fields.some((f) => isRandomKind(f.kind)) && (
              <Group>
                <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} onClick={() => regenerate()}>
                  Rigenera tutti i valori casuali
                </Button>
              </Group>
            )}
          </Stack>
        </Grid.Col>
        {instance && (
          <Grid.Col span={{ base: 12, md: 6 }}>
            <Stack gap={4}>
              <Text size="sm" fw={600}>
                JSON nello stato (valori salvati)
              </Text>
              {instance.error ? (
                <Alert color="red" p="xs">
                  <Text size="xs" ff="monospace" style={{ whiteSpace: 'pre-wrap' }}>
                    {instance.error}
                  </Text>
                </Alert>
              ) : (
                <CodeEditor readOnly value={JSON.stringify(instance.json, null, 2)} height="420px" />
              )}
            </Stack>
          </Grid.Col>
        )}
      </Grid>
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>
          Annulla
        </Button>
        <Button onClick={save} disabled={!name.trim()}>
          {instance ? 'Salva' : 'Crea'}
        </Button>
      </Group>
    </Modal>
  );
}

function FieldInput({
  field: f,
  value,
  onChange,
  types,
  isNew,
  onRegenerate,
}: {
  field: ObjectField;
  value: unknown;
  onChange: (v: unknown) => void;
  types: ObjectTypeStatus[];
  isNew: boolean;
  onRegenerate?: () => void;
}) {
  const label = (
    <Text span size="sm" fw={500} ff="monospace">
      {f.name}
    </Text>
  );
  if (f.kind === 'boolean') return <Switch label={label} checked={value === true} onChange={(e) => onChange(e.currentTarget.checked)} />;
  if (f.kind === 'number' || f.kind === 'randomNumber')
    return (
      <Group gap={4} align="flex-end" wrap="nowrap">
        <NumberInput
          label={label}
          style={{ flex: 1 }}
          placeholder={isNew && f.kind === 'randomNumber' ? 'generato alla creazione' : undefined}
          value={typeof value === 'number' ? value : ''}
          onChange={(v) => onChange(v === '' ? '' : Number(v))}
        />
        {onRegenerate && <RegenerateButton onClick={onRegenerate} />}
      </Group>
    );
  if (f.kind === 'reference') {
    const target = types.find((t) => t.name === f.refType);
    return (
      <Select
        label={label}
        description={`istanza di ${f.refType}`}
        clearable
        placeholder={target?.instances.length ? 'scegli' : `nessuna istanza di ${f.refType}`}
        data={(target?.instances ?? []).map((i) => ({ value: String(i.id), label: i.name }))}
        value={typeof value === 'number' ? String(value) : null}
        onChange={(v) => onChange(v ? Number(v) : null)}
      />
    );
  }
  const random = isRandomKind(f.kind);
  return (
    <Group gap={4} align="flex-end" wrap="nowrap">
      <TextInput
        label={label}
        description={random ? 'casuale: puoi anche scriverlo a mano' : f.kind === 'date' ? 'AAAA-MM-GG' : undefined}
        className="mono"
        style={{ flex: 1 }}
        placeholder={random && isNew ? 'generato alla creazione' : undefined}
        value={shown(value)}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
      {onRegenerate && <RegenerateButton onClick={onRegenerate} />}
    </Group>
  );
}

const RegenerateButton = ({ onClick }: { onClick: () => void }) => (
  <Tooltip label="Nuovo valore casuale">
    <ActionIcon variant="default" size="lg" onClick={onClick} aria-label="Rigenera">
      <IconRefresh size={16} />
    </ActionIcon>
  </Tooltip>
);
