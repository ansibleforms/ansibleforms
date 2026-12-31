<script setup>
/******************************************************************/
/*                                                                */
/*  The Designer's credential types (server                       */
/*  lib/credentialTypes.js) : the kinds of custom credentials,    */
/*  each an entry of a controller_credential_types: list in a     */
/*  repository used for them. An explorer of them on the right,   */
/*  the one open on the left : Visual (the fields a credential of */
/*  the type asks, and what a job gets from them), YAML (the      */
/*  whole file holding it, as it is on disk) and Preview (those   */
/*  fields as the credential's dialog asks them, and what a job   */
/*  gets with the values typed). The file's text is what is       */
/*  edited : the Visual tab reads the type from it and writes it  */
/*  back into its entry, the rest of the file as it is. Save      */
/*  writes the file whole (PUT /api/v2/credential-types/file),    */
/*  Push commits and pushes. The credentials made from a type are */
/*  in Settings > Access > Credentials.                           */
/*  Its toolbar actions are read by the Designer (actions).       */
/*                                                                */
/*  Props                                                         */
/*    view          'visual', 'yaml' or 'preview'                 */
/*    readOnly      nothing can be changed (no lock, or no role   */
/*                  option)                                       */
/*    theme         the editors' theme                            */
/*    editorStyle   the editors' size                             */
/*                                                                */
/******************************************************************/
import { ref, computed, watch, onMounted, nextTick } from 'vue';
import axios from 'axios';
import YAML from 'yaml';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import { noteSectionChange } from '@/composables/useSectionCounts';
import { pushRepository } from '@/lib/repositoryPush';
import { askConfirm } from '@/lib/confirmPrompt';
import {
  TYPES_KEY,
  FIELD_KINDS,
  draftOf,
  fieldDraft,
  typeOf,
  typeListIn,
  typeEntryLine,
  withTypeFields,
  typesFromYaml,
  jobPreview,
} from '@/lib/credentialTypeEdit';
import { treeRows, explorerRoot, SECTION_FOLDERS } from '@/lib/fileTree';
import { pickEntries } from '@/lib/importEntries';
import { useExplorer } from '@/composables/useExplorer';
import { usePendingFile } from '@/composables/usePendingFile';
import { useExplorerResize } from '@/composables/useExplorerResize';
import { useSectionSave } from '@/composables/useSectionSave';
import { useImportPick } from '@/composables/useImportPick';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { useSectionTools } from '@/composables/useSectionTools';
import { useWholeFileYaml } from '@/composables/useWholeFileYaml';
import { leavesDesignerSection } from '@/config/designerTabs';
import { explorerFolded, explorerColumns, openFirstExplorerItem } from '@/config/fileExplorer';

const props = defineProps({
  view: { type: String, default: 'visual' },
  readOnly: { type: Boolean, default: false },
  theme: { type: String, default: 'chrome' },
  editorStyle: { type: [String, Object], default: '' },
});
const { t } = useI18n();
const api = '/api/v2/credential-types';
// the save of the file read whole, and the question before entries are taken out (useSectionSave)
const { putHashed, confirmRemovals } = useSectionSave();
// the YAML file an import picks, read (useImportPick)
const { readYamlFile } = useImportPick();

// ===========================================================================
// STATE
// ===========================================================================

// the types as the server lists them : { name, repository, file, type, error, credentials }
const types = ref([]);
const repositories = ref([]);
const busy = ref(false);
// the type open : its name as saved (null for a new one) and its fields as edited
const selected = ref(null);
const draft = ref(null);
const original = ref('');
// a new type not saved yet : listed and open at once, written by Save (usePendingFile)
const pendingFile = usePendingFile();
const isNew = computed(() => !!pendingFile.pending.value);
// a new type's repository, when there are several
const newRepository = ref('');
// a new type's entry as YAML (its YAML tab, until it is in a file), and why the YAML does not read
const yamlText = ref('');
const yamlError = ref('');
// the file holding the type open ({ repository, file }), and the type's place in its list
const fileAt = ref(null);
const entryIndex = ref(-1);
// the file's text, the one source of truth : the Visual tab reads the type from it and writes it
// back into it, only what changed (useWholeFileYaml)
const typeFile = useWholeFileYaml({
  entryOf: (text) => {
    const read = typeListIn(text);
    const entry = read.list?.[entryIndex.value];
    if (!entry || typeof entry !== 'object') return { error: read.error || 'no entry' };
    return { value: typeOf(draftOf(entry)) };
  },
  withEntry: (text, before, now) => withTypeFields(text, entryIndex.value, before || {}, now),
  // the text typed in (the YAML tab, a restore, the text saved) : the type read from it again
  onRead: (text) => {
    if (fileMode.value) readEntry(text, selected.value, entryIndex.value);
  },
});
const { text: fileText, read: fileRead } = typeFile;
// commits not pushed yet (a save since the last push)
const unpushed = ref(false);
// the first load done : until then the section's placeholders (AppSkeleton)
const firstLoaded = ref(false);

/**
 * An error's message as the API said it.
 *
 * Args:
 *   e (Error): the error.
 *
 * Returns:
 *   string: its message.
 */
const why = (e) => e?.response?.data?.message || e?.response?.data?.error || e?.message || String(e);

const current = computed(() => (draft.value ? typeOf(draft.value) : null));
// the type open is in a file : its text is edited (a new one is not, until it is saved)
const fileMode = computed(() => !!draft.value && !isNew.value && !!fileAt.value);
const dirty = computed(() =>
  fileMode.value ? typeFile.dirty.value : !!draft.value && JSON.stringify(current.value) !== original.value,
);
// how many credentials are made from the one open : its fields' ids are then in use
const usedBy = computed(() => types.value.find((x) => x.name === selected.value)?.credentials || 0);

// ===========================================================================
// THE EXPLORER
// ===========================================================================

const explorer = useExplorer();
const { collapsed, toggle, allCollapsed, toggleAll, filter, query } = explorer;
const { treeWidthPct, startResize } = useExplorerResize('.af-files');

/**
 * A new type's file, as the server names it (lib/credentialTypes.js) : its name in lower case, in the
 * section's folder.
 *
 * Args:
 *   name (string): the type's name.
 *
 * Returns:
 *   string: the path in the repository.
 */
function newFileOf(name) {
  const slug = String(name || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `${SECTION_FOLDERS.credential_types}/${slug || '…'}.yaml`;
}

// the explorer's rows : the root, the folders, each file - the type itself when it holds one, else
// its types under it (lib/fileTree.js) ; the search keeps the types it finds, all open
const root = computed(() => {
  const names = [...new Set(types.value.map((x) => x.repository))];
  const repository = (names.length ? names : repositories.value).join(', ');
  return explorerRoot(
    types.value.map((x) => x.file),
    { roots: [{ prefix: '', repository, folder: '' }], folders: [] },
  );
});
const rows = computed(() => {
  const f = query.value;
  const listed = types.value.filter((x) => !f || x.name.toLowerCase().includes(f));
  if (isNew.value && draft.value) {
    listed.push({ name: draft.value.name || '…', file: newFileOf(draft.value.name), pending: true });
  }
  const byFile = new Map();
  for (const x of listed) byFile.set(x.file, [...(byFile.get(x.file) || []), x]);
  const typeRow = (item, label, depth) => ({
    type: 'type',
    key: `type:${item.repository}/${item.file}/${item.name}`,
    name: item.name,
    label,
    depth,
    item,
  });
  const shape = { collapsed: f ? new Set() : collapsed.value, folders: [], root: root.value };
  return treeRows([...byFile.keys()], shape).flatMap((row) => {
    if (row.type === 'folder') return [row.root ? row : { ...row, title: row.path }];
    const list = byFile.get(row.path);
    if (list.length === 1) return [typeRow(list[0], row.name, row.depth)];
    const under = row.open ? list : [];
    return [{ ...row, title: row.path }, ...under.map((x) => typeRow(x, x.name, row.depth + 1))];
  });
});
// the folders and the files under the root, for Collapse all (the root stays open)
const folders = computed(() => rows.value.filter((r) => r.type !== 'type' && !r.root).map((r) => r.key));
const allFolded = computed(() => allCollapsed(folders.value));

// ===========================================================================
// LOADING
// ===========================================================================

/** Reads the types and the repositories used for them. */
async function load() {
  busy.value = true;
  try {
    const [list, repos] = await Promise.all([axios.get(`${api}/`), axios.get(`${api}/repositories`)]);
    types.value = list.data.records || [];
    repositories.value = repos.data.records || [];
    if (!repositories.value.includes(newRepository.value)) newRepository.value = repositories.value[0] || '';
    // the designer's menu counts the types : read again now (useSectionCounts)
    noteSectionChange('CredentialTypes');
  } catch (e) {
    toast.error(t('designer.credentialTypes.loadFailed', { error: why(e) }));
  } finally {
    busy.value = false;
  }
}

/**
 * Opens a type (asks first when the one open has changes, unless it is in the same file : its text
 * stays as it is typed).
 *
 * Args:
 *   item (object): the type, as the list gives it.
 */
async function open(item) {
  if (!item) return;
  const sameFile = fileMode.value && fileAt.value.repository === item.repository && fileAt.value.file === item.file;
  if (!sameFile && !(await mayLeave())) return;
  if (!(sameFile && dirty.value) && !(await readFile(item.repository, item.file))) return;
  selected.value = item.name;
  pendingFile.drop();
  showEntry(item.name);
}

/**
 * Reads a file of the types as it is on disk.
 *
 * Args:
 *   repository (string): its repository.
 *   file (string): its path in it.
 *
 * Returns:
 *   Promise<boolean>: false when it could not be read (said).
 */
async function readFile(repository, file) {
  try {
    const res = await axios.get(`${api}/file`, { params: { repository, file } });
    fileAt.value = { repository, file };
    typeFile.load(res.data);
    return true;
  } catch (e) {
    toast.error(t('designer.credentialTypes.loadFailed', { error: why(e) }));
    return false;
  }
}

/**
 * Puts a type of the file's text in the fields : the one at the place given while it is there (its
 * name typed in the YAML), else the one of that name.
 *
 * Args:
 *   text (string): the file's text.
 *   name (string): the type's name.
 *   index (number): its place in the list (-1 : by its name).
 *
 * Returns:
 *   boolean: false when the text does not read or holds no such type (yamlError says why).
 */
function readEntry(text, name, index = -1) {
  const read = typeListIn(text);
  if (!read.list) {
    yamlError.value = read.error || t('designer.keyFiles.noKey', { key: `${TYPES_KEY}:` });
    return false;
  }
  let at = index >= 0 && read.list[index] && typeof read.list[index] === 'object' ? index : -1;
  if (at < 0) at = read.list.findIndex((e) => e && typeof e === 'object' && String(e.name ?? '').trim() === name);
  if (at < 0) {
    yamlError.value = t('designer.rte.entryGone', { name });
    return false;
  }
  entryIndex.value = at;
  draft.value = draftOf(read.list[at]);
  original.value = JSON.stringify(typeOf(draft.value));
  yamlError.value = '';
  return true;
}

/**
 * Shows a type of the file open : its fields, and the YAML tab's cursor on its entry.
 *
 * Args:
 *   name (string): its name.
 */
function showEntry(name) {
  entryIndex.value = -1;
  // a file that does not read : its name alone in the fields, the YAML tab saying why
  if (!readEntry(fileText.value, name)) draft.value = draftOf({ name });
  nextTick(goToEntry);
}

// the YAML tab's editor, to put its cursor on the type open
let aceEditor = null;

/**
 * The YAML tab's editor made : the designer's toolbar told, its cursor on the type open.
 *
 * Args:
 *   editor (object): the ace editor.
 */
function onEditorInit(editor) {
  aceEditor = editor;
  emit('init', editor);
  nextTick(goToEntry);
}

/** Puts the YAML tab's cursor on the type open (a file of several types opens on its entry). */
function goToEntry() {
  if (!aceEditor || !fileMode.value || props.view !== 'yaml') return;
  const line = typeEntryLine(fileText.value, entryIndex.value);
  if (!line) return;
  aceEditor.gotoLine(line, 0, false);
  aceEditor.scrollToLine(line - 1, true, false, () => {});
}

// ===========================================================================
// A NEW ONE, AND AN IMPORT
// ===========================================================================

// the New dialog : its name, and its repository when there are several
const asking = ref(false);
const newName = ref('');
const newNameError = computed(() =>
  types.value.some((x) => x.name === newName.value.trim())
    ? t('designer.credentialTypes.nameTaken', { name: newName.value.trim() })
    : '',
);

/** New : its name asked first ; refused without a repository to keep it in. */
async function newType() {
  if (!(await mayLeave())) return;
  if (!repositories.value.length) {
    toast.error(t('designer.credentialTypes.noRepository'));
    return;
  }
  newName.value = '';
  asking.value = true;
}

/** Create : the new type opened with its name and a first field, a token, to change as needed. */
function createType() {
  const name = newName.value.trim();
  if (!name || newNameError.value) return;
  asking.value = false;
  selected.value = null;
  pendingFile.start(newFileOf(name));
  draft.value = draftOf({
    name,
    inputs: { fields: [{ id: 'token', label: 'Token', type: 'string', secret: true }], required: ['token'] },
  });
  original.value = '';
  yamlError.value = '';
}

// the file picker (hidden, openImport clicks it), and the import under way : { entries, skipped }
const importInput = ref(null);
const importing = ref(null);

/** Import : the file picker (refused without a repository to save them to). */
function openImport() {
  if (props.readOnly || busy.value) return;
  if (!repositories.value.length) {
    toast.error(t('designer.credentialTypes.noRepository'));
    return;
  }
  importInput.value?.click();
}

/**
 * Reads the file picked : its types offered in the shared dialog (AppImportPickDialog), a name that
 * is there already unchecked and marked.
 *
 * Args:
 *   event (Event): the file input's change.
 */
async function onImportFile(event) {
  const picked = await readYamlFile(event);
  if (!picked) return;
  const read = typesFromYaml(picked.text);
  if (read.error) {
    toast.error(t('designer.importBadYaml'));
    return;
  }
  if (!read.definitions.length) {
    toast.warning(t('designer.imports.noTypes'));
    return;
  }
  const entries = pickEntries(
    read.definitions.map((d) => d.name),
    types.value.map((x) => x.name),
    t('designer.imports.takenBadge'),
  );
  entries.forEach((e, i) => (e.definition = read.definitions[i]));
  importing.value = { entries, skipped: read.skipped };
}

/** Saves each type checked as a new one, then opens the first ; the names there already are said. */
async function doImport() {
  const imp = importing.value;
  if (!imp || props.readOnly || busy.value) return;
  const skipped = imp.entries.filter((e) => e.disabled).map((e) => e.name);
  const added = [];
  busy.value = true;
  try {
    for (const e of imp.entries.filter((x) => x.include && !x.disabled)) {
      try {
        const res = await axios.post(`${api}/`, { type: e.definition, repository: newRepository.value });
        added.push(res.data.name);
      } catch (err) {
        toast.error(`${e.name}: ${why(err)}`);
      }
    }
  } finally {
    busy.value = false;
  }
  importing.value = null;
  if (skipped.length) toast.warning(t('designer.imports.entriesSkipped', { names: skipped.join(', ') }));
  if (!added.length) return;
  unpushed.value = true;
  toast.success(t('designer.imports.typesDone', { count: added.length }, added.length));
  await load();
  await open(types.value.find((x) => x.name === added[0]));
}

// ===========================================================================
// THE YAML TAB, AND THE FIELDS WRITTEN BACK
// ===========================================================================

// a new type (no file yet) : the YAML tab shows its entry as the fields make it, whatever tab shows ;
// typed in, it sets the fields when it reads
watch(
  () => [props.view, current.value, isNew.value],
  () => {
    if (fileMode.value || !current.value || (props.view === 'yaml' && yamlText.value && isNew.value)) return;
    yamlText.value = YAML.stringify(current.value);
    yamlError.value = '';
  },
  { immediate: true, deep: true },
);
// another new one : its own text
watch(isNew, (now) => {
  yamlText.value = now && current.value ? YAML.stringify(current.value) : '';
});
watch(yamlText, (text) => {
  if (props.view !== 'yaml' || !draft.value || fileMode.value) return;
  try {
    const parsed = YAML.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(t('designer.credentialTypes.yamlMap'));
    }
    draft.value = draftOf(parsed);
    yamlError.value = '';
  } catch (e) {
    yamlError.value = e.message;
  }
});
// the fields edited (the Visual tab) : written back into the file's text
watch(
  current,
  () => {
    if (fileMode.value && !yamlError.value) typeFile.writeEntry(current.value);
  },
  { deep: true },
);
// the YAML tab's text : the file's whole, a new type's entry
const yamlModel = computed({
  get: () => (fileMode.value ? fileText.value : yamlText.value),
  set: (v) => {
    if (fileMode.value) fileText.value = v;
    else yamlText.value = v;
  },
});

// ===========================================================================
// THE VISUAL TAB
// ===========================================================================

const addField = () => draft.value.fields.push(fieldDraft({ id: '' }));
// the injectors that are a name and a value, each with its words
const PAIRS = computed(() => [
  {
    key: 'extra_vars',
    icon: 'sliders-h',
    title: t('designer.credentialTypes.extraVars'),
    help: t('designer.credentialTypes.extraVarsHelp', { example: '{{ host }}' }),
    add: t('designer.credentialTypes.addVar'),
    placeholder: 'api_url',
  },
  {
    key: 'env',
    icon: 'terminal',
    title: t('designer.credentialTypes.env'),
    help: t('designer.credentialTypes.envHelp'),
    add: t('designer.credentialTypes.addVar'),
    placeholder: 'API_TOKEN',
  },
]);
// (its braces kept out of the template, which would read them as its own)
const filesHelp = computed(() => t('designer.credentialTypes.filesHelp', { example: '{{ tower.filename.key }}' }));
// what a value may name : the fields, and the files' paths
const placeholders = computed(() => [
  ...draft.value.fields.filter((f) => f.id.trim()).map((f) => `{{ ${f.id.trim()} }}`),
  ...draft.value.files.map((f) => `{{ tower.filename${f.name.trim() ? `.${f.name.trim()}` : ''} }}`),
]);

/**
 * Whether a field of the type has a default typed as a text : not a boolean (On by default), nor a
 * secret, which would be plain in git.
 *
 * Args:
 *   f (object): the field, as the Visual tab holds it.
 *
 * Returns:
 *   boolean: true when it has one.
 */
const hasDefault = (f) => f.kind !== 'boolean' && !(f.secret && f.kind !== 'choice');

// ─── the Preview tab : its fields tried, and what a job gets with them ───
const tryInputs = ref({});
const trySecrets = ref({});
watch([selected, isNew], () => {
  tryInputs.value = {};
  trySecrets.value = {};
});
// its parts with something in them, each its title and its rows
const previewParts = computed(() => {
  const out = jobPreview(current.value, { ...tryInputs.value, ...trySecrets.value });
  return [
    { key: 'extra_vars', title: t('designer.credentialTypes.extraVars'), rows: out.extra_vars },
    { key: 'env', title: t('designer.credentialTypes.env'), rows: out.env },
    { key: 'files', title: t('designer.credentialTypes.files'), rows: out.files },
  ].filter((p) => p.rows.length);
});

// ===========================================================================
// THE ACTIONS
// ===========================================================================

/** The one open closed : gone, or never saved. */
function close() {
  selected.value = null;
  draft.value = null;
  fileAt.value = null;
  original.value = '';
  yamlError.value = '';
}

/**
 * Saves : the file open whole, as its text is (the hash it was read with sent back) ; a new type to a
 * file of its own, then opened as its file.
 */
async function save() {
  if (!dirty.value || busy.value) return;
  busy.value = true;
  try {
    if (isNew.value) {
      const res = await axios.post(`${api}/`, { type: current.value, repository: newRepository.value });
      const { name, repository, file } = res.data;
      toast.success(t('designer.rte.saved', { name, file: `${repository}/${file}` }));
      unpushed.value = true;
      await load();
      if (await readFile(repository, file)) {
        selected.value = name;
        pendingFile.drop();
        showEntry(name);
      }
      return;
    }
    const at = fileAt.value;
    // types taken out of the file (or renamed) : asked first, named
    const namesOf = (text) => (typeListIn(text).list || []).map((e) => String(e?.name ?? '')).filter(Boolean);
    const kept = new Set(namesOf(fileText.value));
    const gone = namesOf(fileRead.value.text).filter((name) => !kept.has(name));
    if (gone.length > 0 && kept.size < namesOf(fileRead.value.text).length) {
      busy.value = false;
      const question = t('designer.keyFiles.removeTypes', { count: gone.length }, gone.length);
      if (!(await confirmRemovals(gone, question, t('common.remove')))) return;
      busy.value = true;
    }
    const sent = fileText.value;
    const path = `${at.repository}/${at.file}`;
    const res = await putHashed(`${api}/file`, { text: sent, hash: fileRead.value.hash }, at, path);
    // the text written : the file's from now on, and the editor's while it still has the text sent
    typeFile.applySaved(sent, res.data);
    const name = draft.value?.name.trim() || selected.value;
    toast.success(t('designer.rte.saved', { name, file: path }));
    unpushed.value = true;
    await load();
    const inFile = types.value.filter((x) => x.repository === at.repository && x.file === at.file);
    const next = inFile.find((x) => x.name === name) || inFile[0];
    if (!next || res.data.removed) {
      close();
      await openFirst();
      return;
    }
    selected.value = next.name;
    readEntry(fileText.value, next.name, next.name === name ? entryIndex.value : -1);
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/**
 * Removes a type from its file, once asked (the server refuses one that credentials are made from).
 *
 * Args:
 *   item (object): the type, as the list gives it.
 */
async function remove(item) {
  if (busy.value) return;
  const inOpenFile = fileMode.value && item.repository === fileAt.value.repository && item.file === fileAt.value.file;
  // of the file open while it has changes : they are saved first (its file changes)
  if (dirty.value && inOpenFile) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  const { name } = item;
  if (!(await askConfirm(t('designer.rte.removeAsk', { name }), { title: t('common.remove'), icon: 'trash' }))) return;
  busy.value = true;
  try {
    await axios.delete(`${api}/${encodeURIComponent(name)}`);
    toast.success(t('designer.rte.removed', { name }));
    unpushed.value = true;
    if (name === selected.value) close();
    await load();
    // the file open lost a type : read again
    if (fileMode.value && inOpenFile && (await readFile(item.repository, item.file))) showEntry(selected.value);
    if (!draft.value) await openFirst();
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/** Commits and pushes the types' repositories. */
async function push() {
  busy.value = true;
  try {
    await pushRepository(`${api}/push`);
    unpushed.value = false;
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/** The type as it was saved ; a new one goes. */
function revert() {
  if (isNew.value) {
    pendingFile.drop();
    close();
    return;
  }
  if (!fileMode.value) return;
  typeFile.revert();
  readEntry(fileText.value, selected.value, entryIndex.value);
}

// leaving with changes : asked first in the app's Unsaved changes dialog, as every section
// (useUnsavedGuard) ; its YAML, Visual and Preview tabs show the same type, no question between them
const { ask: askToLeave } = useUnsavedGuard(dirty, () => save(), {
  canSave: () => !props.readOnly && !yamlError.value,
  discard: revert,
  asksOnUpdate: leavesDesignerSection,
});

/**
 * Asks before a step that closes the type open with changes ; without changes it goes on at once.
 *
 * Returns:
 *   Promise<boolean>: true to go on (saved, or its changes dropped), false to stay.
 */
async function mayLeave() {
  return dirty.value ? askToLeave() : true;
}

/**
 * Runs a step that closes the type open (another section of the designer), after the question.
 *
 * Args:
 *   go (function): what to do once agreed.
 */
async function leave(go) {
  if (await mayLeave()) go();
}

// the toolbar's actions (config/designerActions.js), as the Designer shows them
const actions = computed(() => [
  {
    key: 'newFile',
    run: newType,
    disabled: busy.value || props.readOnly,
    title: t('designer.credentialTypes.new'),
  },
  { key: 'import', run: openImport, disabled: busy.value || props.readOnly },
  { key: 'save', run: save, disabled: !dirty.value || busy.value || props.readOnly || !!yamlError.value },
  {
    key: 'push',
    run: push,
    disabled: dirty.value || busy.value || props.readOnly || !unpushed.value,
    color: unpushed.value && !dirty.value ? 'orange' : undefined,
  },
  { key: 'reload', run: load, disabled: busy.value },
]);

// ─── the text tools : Format, Diff, Download and Revert, as every section gives them ───
const openName = computed(() => (draft.value ? selected.value || draft.value.name || 'new' : ''));
const savedText = () => (fileMode.value ? fileRead.value?.text || '' : '');
const tools = useSectionTools({
  getText: () => yamlModel.value,
  setText: (text) => (yamlModel.value = text),
  diffTexts: () => (openName.value ? { saved: savedText(), current: yamlModel.value || '' } : null),
  downloadFile: () => (openName.value ? { text: yamlModel.value, name: `${openName.value}.yaml` } : null),
  // Revert on a new one, never saved : it goes, and the first one opens
  revert: () => {
    const wasNew = isNew.value;
    revert();
    if (wasNew) openFirst();
  },
  canFormat: () => !busy.value && !!openName.value && !props.readOnly,
  canDiff: () => !busy.value && !!openName.value && dirty.value,
  canDownload: () => !busy.value && !!openName.value,
  canRevert: () => dirty.value && !busy.value,
});

// ===========================================================================
// RESTORE : AN EARLIER VERSION OF ITS DEFINITION (AppRestoreVersionDialog, from the designer)
// ===========================================================================

/**
 * A definition's YAML in the shape the editor gives it : an earlier version compared with the one
 * open line by line.
 *
 * Args:
 *   text (string): the definition's YAML.
 *
 * Returns:
 *   string: its YAML as the editor writes it (the text as it is when it is no map).
 */
function shapeText(text) {
  try {
    const parsed = YAML.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;
    return YAML.stringify(typeOf(draftOf(parsed)));
  } catch {
    return text;
  }
}

/**
 * Puts an earlier version of the type open in the editor, unsaved, its name kept.
 *
 * Args:
 *   text (string): the definition's YAML, or a whole file's (its entry not in that version).
 *
 * Raises:
 *   Error: the text is no map of a type's keys.
 */
function restoreText(text) {
  const parsed = YAML.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(t('designer.credentialTypes.yamlMap'));
  }
  if (fileMode.value && TYPES_KEY in parsed) {
    fileText.value = text;
    return;
  }
  draft.value = draftOf({ ...parsed, name: draft.value?.name || parsed.name });
}

/** Opens the first type the explorer lists, when none is open. */
async function openFirst() {
  const at = (x) => `${x.repository}/${x.file}/${x.name}`;
  await openFirstExplorerItem({
    isOpen: () => !!draft.value,
    paths: types.value.map(at),
    open: (path) => open(types.value.find((x) => at(x) === path)),
  });
}

onMounted(async () => {
  await load();
  await openFirst();
  firstLoaded.value = true;
});
// the designer's toolbar : the YAML tab's text actions, Validate, Diff and Download on the type open
const emit = defineEmits(['init']);
defineExpose({
  actions,
  dirty,
  leave,
  load,
  busy,
  readOnly: computed(() => props.readOnly),
  selected: openName,
  getText: () => yamlModel.value,
  isFile: fileMode,
  // the top keys its file may give (the designer's Validate)
  fileKeys: [TYPES_KEY],
  // the type open as its entry, as an earlier version of it is compared (Restore)
  entryText: () => (current.value ? YAML.stringify(current.value) : ''),
  // its name as saved ('' for a new one) : the one whose versions Restore lists
  savedName: computed(() => (draft.value && !isNew.value ? selected.value || '' : '')),
  unpushed,
  shapeText,
  restoreText,
  savedText,
  tools,
});
</script>

<template>
  <!-- its first load : its editor and its explorer as grey placeholders (AppSkeleton) -->
  <AppSkeleton v-if="!firstLoaded" shape="section" :count="40" :columns="explorerColumns(treeWidthPct)" />
  <!-- the editor and, on its right, the explorer, as the other sections' (AppProjectFiles) -->
  <div v-else class="af-files" :style="{ gridTemplateColumns: explorerColumns(treeWidthPct) }">
    <div class="af-files-editor">
      <AppDesignerEmpty
        v-if="!draft"
        icon="id-card"
        :title="t('designer.noFiles')"
        :text="t('designer.files.noFiles', { button: t('designer.credentialTypes.new') })"
      />
      <!-- YAML : the file holding it, whole, as it is on disk (a new one : its entry) -->
      <div v-else-if="view === 'yaml'">
        <div v-if="yamlError" class="alert alert-warning py-2 mb-2">{{ yamlError }}</div>
        <BsInput
          type="editor"
          :isFloating="false"
          v-model="yamlModel"
          :readonly="readOnly"
          @init="onEditorInit"
          lang="yaml"
          :theme="theme"
          :liveSync="true"
          :style="editorStyle"
        />
      </div>
      <!-- the YAML does not read : nothing to show nor to edit until it does -->
      <div v-else-if="yamlError" class="af-files-visual">
        <div class="alert alert-warning">{{ yamlError }}</div>
      </div>
      <!-- Preview : its fields as a credential asks them, and what a job gets with the values typed -->
      <div v-else-if="view === 'preview'" class="af-files-visual">
        <h6 class="fw-bold mb-3">{{ t('designer.credentialTypes.previewAsks') }}</h6>
        <AppCredentialInputs :type="current" v-model:inputs="tryInputs" v-model:secrets="trySecrets" />
        <hr />
        <h6 class="fw-bold mb-3">{{ t('designer.credentialTypes.previewGets') }}</h6>
        <p v-if="!previewParts.length" class="text-body-secondary fst-italic">
          {{ t('designer.credentialTypes.previewValues') }}
        </p>
        <div v-for="part in previewParts" :key="part.key" class="mb-3">
          <div class="fw-semibold mb-1">{{ part.title }}</div>
          <table class="table table-sm mb-0">
            <tbody>
              <tr v-for="row in part.rows" :key="row.key">
                <td class="font-monospace af-type-name">{{ row.key }}</td>
                <td class="font-monospace af-type-value">{{ row.value }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <!-- Visual : its fields, then what a job gets from them -->
      <form v-else class="af-files-visual" @submit.prevent="save">
        <fieldset :disabled="readOnly">
          <!-- its name, then its description under it -->
          <div class="af-type-details mb-4">
            <div class="mb-3">
              <label class="form-label fw-bold" for="ctype-name"
                >{{ t('designer.rte.name') }}<span class="text-danger ms-1">*</span></label
              >
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="font" /></span>
                <input
                  id="ctype-name"
                  v-model="draft.name"
                  class="form-control"
                  placeholder="ServiceNow"
                  :readonly="usedBy > 0"
                />
              </div>
              <!-- in use : it keeps its name, which its credentials give -->
              <div class="form-text">
                {{
                  usedBy
                    ? t('designer.credentialTypes.inUse', { count: usedBy }, usedBy)
                    : t('designer.credentialTypes.nameHelp')
                }}
              </div>
            </div>
            <div>
              <label class="form-label fw-bold" for="ctype-desc">{{ t('designer.rte.description') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="info-circle" /></span>
                <input id="ctype-desc" v-model="draft.description" class="form-control" />
              </div>
            </div>
          </div>
          <!-- the fields a credential of the type asks -->
          <h6 class="fw-bold mb-1">
            {{ t('designer.credentialTypes.fields') }}<span class="text-danger ms-1">*</span>
          </h6>
          <div class="form-text mt-0 mb-2">{{ t('designer.credentialTypes.fieldsHelp') }}</div>
          <div v-for="(f, i) in draft.fields" :key="i" class="card mb-2">
            <div class="card-body p-3">
              <div class="row g-2">
                <div class="col-md-6">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-id-' + i">{{
                    t('designer.credentialTypes.id')
                  }}</label>
                  <input
                    :id="'ctype-id-' + i"
                    v-model="f.id"
                    class="form-control font-monospace"
                    placeholder="api_token"
                  />
                </div>
                <div class="col-md-6">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-label-' + i">{{
                    t('designer.credentialTypes.label')
                  }}</label>
                  <input :id="'ctype-label-' + i" v-model="f.label" class="form-control" :placeholder="f.id" />
                </div>
                <div class="col-md-6">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-kind-' + i">{{
                    t('designer.credentialTypes.kind')
                  }}</label>
                  <select :id="'ctype-kind-' + i" v-model="f.kind" class="form-select">
                    <option v-for="k in FIELD_KINDS" :key="k" :value="k">
                      {{ t(`designer.credentialTypes.kind_${k}`) }}
                    </option>
                  </select>
                </div>
                <!-- a secret has none : it would be plain in git -->
                <div v-if="hasDefault(f)" class="col-md-6">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-default-' + i">{{
                    t('designer.credentialTypes.defaultValue')
                  }}</label>
                  <input :id="'ctype-default-' + i" v-model="f.default" class="form-control" />
                </div>
                <div v-if="f.kind === 'choice'" class="col-md-6">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-choices-' + i">{{
                    t('designer.credentialTypes.choices')
                  }}</label>
                  <textarea :id="'ctype-choices-' + i" v-model="f.choices" class="form-control" rows="3"></textarea>
                </div>
                <!-- a line of its own where nothing is left beside it (Type and Default fill theirs) -->
                <div :class="hasDefault(f) && f.kind !== 'choice' ? 'col-12' : 'col-md-6'">
                  <label class="form-label fw-bold small mb-1" :for="'ctype-help-' + i">{{
                    t('designer.credentialTypes.about')
                  }}</label>
                  <input :id="'ctype-help-' + i" v-model="f.help_text" class="form-control" />
                </div>
                <div class="col-12 d-flex flex-wrap align-items-center gap-4">
                  <div v-if="['text', 'multiline'].includes(f.kind)" class="form-check mb-0">
                    <input :id="'ctype-secret-' + i" v-model="f.secret" class="form-check-input" type="checkbox" />
                    <label class="form-check-label" :for="'ctype-secret-' + i">{{
                      t('designer.credentialTypes.secret')
                    }}</label>
                  </div>
                  <div v-if="f.kind === 'boolean'" class="form-check mb-0">
                    <input :id="'ctype-on-' + i" v-model="f.default" class="form-check-input" type="checkbox" />
                    <label class="form-check-label" :for="'ctype-on-' + i">{{
                      t('designer.credentialTypes.onByDefault')
                    }}</label>
                  </div>
                  <div v-else class="form-check mb-0">
                    <input :id="'ctype-required-' + i" v-model="f.required" class="form-check-input" type="checkbox" />
                    <label class="form-check-label" :for="'ctype-required-' + i">{{
                      t('designer.credentialTypes.required')
                    }}</label>
                  </div>
                  <BsButton
                    class="ms-auto"
                    icon="trash"
                    :title="t('common.remove')"
                    @click="draft.fields.splice(i, 1)"
                  />
                </div>
              </div>
            </div>
          </div>
          <BsButton icon="plus" @click="addField">{{ t('designer.credentialTypes.addField') }}</BsButton>
          <hr class="my-4" />
          <!-- what a job gets : its values under the credential's name always, and these -->
          <h6 class="fw-bold mb-1">{{ t('designer.credentialTypes.previewGets') }}</h6>
          <div class="form-text mt-0 mb-2">{{ t('designer.credentialTypes.injectorsHelp') }}</div>
          <div v-if="placeholders.length" class="mb-3">
            <code v-for="p in placeholders" :key="p" class="d-inline-block me-3">{{ p }}</code>
          </div>
          <div v-for="part in PAIRS" :key="part.key" class="mb-4">
            <div class="form-label fw-bold">
              <FaIcon :icon="part.icon" class="me-2 text-gray-500" />{{ part.title }}
            </div>
            <div v-for="(row, i) in draft[part.key]" :key="i" class="d-flex gap-2 mb-2">
              <input
                v-model="row.key"
                class="form-control font-monospace af-type-key"
                :placeholder="part.placeholder"
                :aria-label="t('designer.credentialTypes.variable')"
              />
              <input
                v-model="row.value"
                class="form-control font-monospace"
                :placeholder="placeholders[0]"
                :aria-label="t('designer.credentialTypes.value')"
              />
              <BsButton icon="trash" :title="t('common.remove')" @click="draft[part.key].splice(i, 1)" />
            </div>
            <BsButton icon="plus" @click="draft[part.key].push({ key: '', value: '' })">{{ part.add }}</BsButton>
            <div class="form-text">{{ part.help }}</div>
          </div>
          <!-- files, each its name (none for the only one) and its text -->
          <div>
            <div class="form-label fw-bold">
              <FaIcon icon="file-lines" class="me-2 text-gray-500" />{{ t('designer.credentialTypes.files') }}
            </div>
            <div v-for="(file, i) in draft.files" :key="i" class="card mb-2">
              <div class="card-body p-3">
                <!-- its name and the delete button, then its content at the card's full width -->
                <label class="form-label fw-bold small mb-1" :for="'ctype-file-' + i">{{
                  t('designer.rte.name')
                }}</label>
                <div class="d-flex justify-content-between gap-2 mb-2">
                  <input
                    :id="'ctype-file-' + i"
                    v-model="file.name"
                    class="form-control font-monospace af-type-key"
                    placeholder="key"
                  />
                  <BsButton icon="trash" :title="t('common.remove')" @click="draft.files.splice(i, 1)" />
                </div>
                <label class="form-label fw-bold small mb-1" :for="'ctype-content-' + i">{{
                  t('designer.credentialTypes.fileContent')
                }}</label>
                <textarea
                  :id="'ctype-content-' + i"
                  v-model="file.content"
                  class="form-control font-monospace"
                  rows="5"
                  :placeholder="placeholders[0]"
                ></textarea>
              </div>
            </div>
            <BsButton icon="plus" @click="draft.files.push({ name: '', content: '' })">{{
              t('designer.credentialTypes.addFile')
            }}</BsButton>
            <div class="form-text">
              {{ filesHelp }}
            </div>
          </div>
        </fieldset>
      </form>
    </div>
    <!-- the line between the editor and the explorer -->
    <AppExplorerHandle @resize="startResize" />
    <!-- the types, in the folders of their files -->
    <AppExplorerColumn v-if="!explorerFolded" class="af-files-tree">
      <AppFileExplorer
        :explorer="explorer"
        :rows="rows"
        :allCollapsed="allFolded"
        :collapseAll="folders.length > 0"
        even
        :indent="0.25"
        :newFolder="false"
        :newFile="!readOnly"
        @toggleAll="toggleAll(folders)"
        @newFile="newType()"
      >
        <template #row="{ row: item }">
          <!-- a file : its types under it -->
          <div
            v-if="item.type === 'file'"
            class="d-flex justify-content-between align-items-center py-1 tree-node"
            role="button"
            :style="{ paddingLeft: item.depth * 1.25 + 0.25 + 'rem' }"
            @click="toggle(item.key)"
          >
            <span class="d-flex align-items-center min-w-0">
              <FaIcon
                :icon="item.open ? 'chevron-down' : 'chevron-right'"
                class="me-1 flex-shrink-0 tree-chevron"
                size="xs"
              />
              <FaIcon icon="file-code" class="text-secondary me-2 flex-shrink-0" />
              <span class="fw-semibold text-truncate" :title="item.title">{{ item.name }}</span>
            </span>
          </div>
          <!-- a type : its file in the tooltip, or why it is not valid -->
          <div
            v-else
            class="d-flex justify-content-between align-items-center py-1 tree-node tree-file"
            :class="{
              'tree-active': item.item.pending || (item.name === selected && !isNew),
              'tree-dirty': item.item.pending || (item.name === selected && dirty),
            }"
            role="button"
            :style="{ paddingLeft: item.depth * 1.25 + 1 + 'rem' }"
            @click="item.item.pending || open(item.item)"
          >
            <span class="d-flex align-items-center min-w-0">
              <FaIcon
                :icon="item.item.error ? 'triangle-exclamation' : item.label !== item.name ? 'file-code' : 'id-card'"
                :class="item.item.error ? 'text-warning' : 'text-secondary'"
                class="me-2 flex-shrink-0"
              />
              <span class="text-truncate" :title="item.item.error || item.item.file">{{ item.label }}</span>
            </span>
            <span v-if="!readOnly" class="d-flex gap-2 flex-shrink-0 ms-2">
              <span
                role="button"
                class="tree-del-btn"
                @click.stop="item.item.pending ? revert() : remove(item.item)"
                :title="t('common.remove')"
                ><FaIcon icon="times"
              /></span>
            </span>
          </div>
        </template>
        <template #after>
          <div v-if="filter && !rows.some((r) => !r.root)" class="small text-body-secondary py-2">
            {{ t('common.noFilterMatch') }}
          </div>
        </template>
      </AppFileExplorer>
    </AppExplorerColumn>
    <!-- New : its name, and its repository when there are several (AppNameDialog) -->
    <AppNameDialog
      v-if="asking"
      v-model="newName"
      :title="t('designer.credentialTypes.new')"
      icon="plus"
      inputIcon="font"
      :label="t('designer.rte.name')"
      placeholder="ServiceNow"
      :help="t('designer.credentialTypes.nameHelp')"
      :problem="newNameError"
      buttonIcon="check"
      :buttonText="t('common.create')"
      :disabled="!newName.trim() || !!newNameError"
      @create="createType()"
      @close="asking = false"
    >
      <BsInput
        v-if="repositories.length > 1"
        :isFloating="false"
        type="select"
        icon="code-branch"
        v-model="newRepository"
        :values="repositories.map((r) => ({ value: r, label: r }))"
        name="credentialTypeRepository"
        :label="t('designer.rte.repository')"
      />
    </AppNameDialog>
    <!-- Import : the types of a YAML file, into a repository when there are several -->
    <input ref="importInput" type="file" accept=".yaml,.yml,text/yaml" class="d-none" @change="onImportFile" />
    <AppImportPickDialog
      v-if="importing"
      :title="t('designer.imports.typesTitle')"
      :help="t('designer.imports.rteHelp')"
      :entries="importing.entries"
      :targets="repositories.length > 1 ? repositories.map((r) => ({ value: r, label: r })) : []"
      v-model:target="newRepository"
      :targetLabel="t('designer.rte.repository')"
      targetIcon="code-branch"
      :skipped="importing.skipped > 0 ? t('designer.imports.entriesNotRead', importing.skipped) : ''"
      :busy="busy"
      @import="doImport()"
      @close="importing = null"
    />
  </div>
</template>

<style lang="scss" scoped>
/* the editor and, on its right, the explorer, as every section's (styles/_designer.scss) */
@use '@/styles/designer';
/* its name and its description : as wide as a record page's fields */
.af-type-details {
  max-width: 40rem;
}
/* a variable's or a file's name : a short field beside its value */
.af-type-key {
  max-width: 14rem;
}
/* the Preview tab's tables : the names one width, a file's lines kept */
.af-type-name {
  width: 14rem;
}
.af-type-value {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
