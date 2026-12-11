<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's Playbooks, Vars files and Inventories          */
/*  sections : the files of their folder (or of their             */
/*  repositories) in an explorer on                               */
/*  the right, the file chosen in the editor. Its actions sit in  */
/*  the designer's toolbar (exposed) : save, push, new file,      */
/*  import (a file from the computer as a new one), reload,       */
/*  revert ; a file is deleted from its row.                      */
/*                                                                */
/*  @props:                                                       */
/*      kind: String - 'playbooks', 'vars' or 'inventories'       */
/*         (/api/v2/files/...) ; the inventories one folder each  */
/*         (inventory.yaml, group_vars/, host_vars/)              */
/*      readOnly: Boolean - the designer lock is not ours, or a   */
/*         playbook without the role's allowPlaybookDesign        */
/*      theme: String - the editor's theme                        */
/*      editorStyle: String|Object - the editor's size            */
/*      view: String - 'yaml' (the text) or 'visual' (a           */
/*         vars file's variables, an inventory's groups and       */
/*         hosts)                                                 */
/*                                                                */
/*  @emit:                                                        */
/*      init: the editor, for the toolbar's undo, find ...        */
/*      reveal: the Visual tab asks for the YAML (on a line)      */
/*                                                                */
/******************************************************************/
import { noteSectionChange } from '@/composables/useSectionCounts';
import { ref, computed, watch, onMounted } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { useSectionTools } from '@/composables/useSectionTools';
import { leavesDesignerSection } from '@/config/designerTabs';
import { varsKind } from '@/config/varsFile';
import { workflowSkeleton } from '@/config/workflowFile';
import { newYamlText, savedTexts } from '@/lib/newYamlText';
import { explorerFolded, explorerColumns, openFirstExplorerItem } from '@/config/fileExplorer';
import { inventoryOf, inventoryFileRole, inInventory } from '@/config/inventoryTree';
import { treeRows, emptyFolders, explorerRoot, newItemFolder, SECTION_FOLDERS } from '@/lib/fileTree';
import { repositoryOfFile } from '@/lib/pushTarget';
import { useExplorer } from '@/composables/useExplorer';
import { usePendingFile } from '@/composables/usePendingFile';
import { useSectionSave } from '@/composables/useSectionSave';
import { useExplorerResize } from '@/composables/useExplorerResize';
import {
  uploadPathProblem,
  inventoryNameProblem as nameProblemOf,
  inventoryNameFrom,
  inventoryFormatOf,
} from '@/lib/importEntries';

const { t } = useI18n();
const emit = defineEmits(['init', 'reveal']);
const props = defineProps({
  kind: { type: String, required: true },
  // the tab shown : 'yaml' (the text) or 'visual' (a vars file's variables)
  view: { type: String, default: 'yaml' },
  readOnly: { type: Boolean, default: false },
  theme: { type: String, default: null },
  editorStyle: { type: [String, Object], default: 'width: 100%;height: 75vh;font-size:1rem' },
  // the designer's forms ({ name, text }) : a vars file's Preview says which load it
  forms: { type: Array, default: () => [] },
});

// ─── state ────────────────────────────────────────────────────────────────────
const api = computed(() => `/api/v2/files/${props.kind}`);
const listing = ref({ repository: null, exists: true, truncated: false, dirty: false, files: [] });
const extraFolders = ref([]); // folders made here, still without a file
const selected = ref('');
const content = ref('');
const loadedContent = ref('');
// the hash the file open was read with (sent back with its save and its delete : a file changed
// meanwhile refused, useSectionSave) ; '' for a new file
const loadedHash = ref('');
// a new file : listed and open at once, written by Save (usePendingFile, as every section's)
const pendingFile = usePendingFile();
const { sendHashed } = useSectionSave();
const loading = ref(false);
const working = ref(false);
const dirty = computed(
  () => !!selected.value && (content.value !== loadedContent.value || pendingFile.is(selected.value)),
);
const busy = computed(() => loading.value || working.value);
// listed at least once : until then, an empty listing only means not loaded yet
const listed = ref(false);
// the section's first load done (its list read, its first file open) : until then its placeholders
// (AppSkeleton), never its empty state ; a reload keeps what shows
const firstLoaded = ref(false);
// a section with nothing in it shows no explorer (its New file is in the toolbar)
// the toolbar's New button, as its tooltip names it : the empty section says which to use
const newButton = computed(() =>
  isInventories.value
    ? t('designer.files.newInventory')
    : isWorkflows.value
      ? t('designer.files.newWorkflow')
      : t('designer.newFile'),
);

// the dialogs : a new file, a new folder, a delete (leaving a file with changes : the app's
// Unsaved changes dialog, see askThenGo)
// { kind: 'file' | 'folder', path } (in the inventories, with the inventory the path is typed in :
// { kind, path, inventory }) ; an inventory's : { kind: 'inventory', name, repo }, or
// { kind: 'group_vars' | 'host_vars', inventory, name }
const creating = ref(null);
const deleting = ref('');

// ─── the explorer ─────────────────────────────────────────────────────────────
// one folder per inventory at the top (production/inventory.yaml, group_vars/, host_vars/) : a
// folder of the local inventories folder, or a repository that is an inventory
const isInventories = computed(() => props.kind === 'inventories');
// the folders folded, and the search (its magnifying glass) : the files whose name or path has it
const explorer = useExplorer();
const { collapsed, allCollapsed, toggleAll, filter } = explorer;

/**
 * The explorer's root row (lib/fileTree.js explorerRoot) : the folder the section's files are in,
 * in reality. In a repository the deepest folder they all share (the playbooks folder of the
 * first playbooks repository, a workflows repository's), or the repository at its root ; local,
 * the local folder's own name. The inventories keep it at the top : each folder there is one.
 */
// the section's roots (explorerRoot's) : its own (its repository, the one of prefix '', else the
// local folder), then each repository listed under its name
const roots = computed(() => {
  const repos = listing.value.repositories || [];
  const own = repos.find((r) => !r.prefix);
  return [
    { prefix: '', repository: own?.name || null, folder: own?.folder || '', path: listing.value.path || '' },
    ...repos.filter((r) => r.prefix).map((r) => ({ prefix: r.prefix, repository: r.name, folder: r.folder || '' })),
  ];
});
// the paths the explorer lists : the files there, and the new one not saved yet
const shownPaths = computed(() => pendingFile.withPending(listing.value.files.map((f) => f.path)));
const root = computed(() =>
  explorerRoot(shownPaths.value, { roots: roots.value, folders: extraFolders.value, descend: !isInventories.value }),
);
/**
 * Where a new file goes by default (lib/fileTree.js newItemFolder) : beside the section's files, in
 * the root's folder ; the first one of a repository in the section's own folder there (playbooks/,
 * workflows/) ; local, the local folder. The inventories make theirs their own way (one folder each).
 */
const newFolderPath = computed(() =>
  isInventories.value
    ? ''
    : newItemFolder(
        listing.value.files.map((f) => f.path),
        { roots: roots.value, folders: extraFolders.value, convention: SECTION_FOLDERS[props.kind] },
      ),
);
// a path in the default folder ('' : the top)
const inNewFolder = (name) => (newFolderPath.value ? `${newFolderPath.value}/${name}` : name);

/**
 * The explorer's rows : the root, then the folders and files under it, a folder before its
 * content, each with its depth (lib/fileTree.js). A filter shows the files whose path has it, with
 * their folders, all open ; the folders made here without a file yet are listed while nothing is
 * searched.
 */
const rows = computed(() =>
  treeRows(shownPaths.value, {
    collapsed: collapsed.value,
    filter: filter.value,
    folders: extraFolders.value,
    root: root.value,
  }),
);
// the folders listed under the root, for Collapse all (the root stays open, its top level shown)
const shownFolders = computed(() => rows.value.filter((r) => r.type === 'folder' && !r.root).map((r) => r.key));
const allFolded = computed(() => allCollapsed(shownFolders.value));

/** The editor's language for a file : YAML for .yml / .yaml, plain text otherwise. */
const lang = computed(() => (/\.ya?ml$/i.test(selected.value) ? 'yaml' : 'text'));

// ─── the Visual tab ───────────────────────────────────────────────────────────
// what the file open is : variables the Visual tab shows, or not
const fileKind = computed(() => (props.view === 'visual' && lang.value === 'yaml' ? varsKind(content.value) : null));

// ─── the inventories ──────────────────────────────────────────────────────────

// the workflows : a file is job templates and workflows (the AWX export syntax), drawn as a graph
const isWorkflows = computed(() => props.kind === 'workflows');
// the inventories' folders : right under the root row
const inventoryDepth = computed(() => 1);
// the inventories that are repositories : their folder shows git's mark
const repositoryInventories = computed(() => (listing.value.repositories || []).map((r) => r.name));
// the repository the selected file is in : the one its first folder names (a workflow node's
// playbook_repository: __self__) ; none : the local folder
const selectedRepository = computed(() => {
  const first = String(selected.value || '').split('/')[0];
  return (listing.value.repositories || []).find((r) => r.prefix && r.prefix === first)?.name || '';
});
// what the file open is in its inventory : the inventory, a group's or a host's vars, other
const fileRole = computed(() => (isInventories.value ? inventoryFileRole(selected.value) : null));
// the inventory file open : edited in the Visual tab, drawn as a tree in the Preview
const isInventoryFile = computed(() => fileRole.value?.role === 'inventory');
// the inventory selected : the one of the file open ('' : none) ; the header's New folder and New
// file make theirs in it, and wait (greyed out) while there is none
const selectedInventory = computed(() => fileRole.value?.inventory || '');
const inventory = computed(() =>
  props.view === 'preview' && isInventoryFile.value ? inventoryOf(content.value) : null,
);
// the groups and hosts of the inventory open that have a vars file
const varsFilesOf = (role) =>
  listing.value.files
    .map((f) => inventoryFileRole(f.path))
    .filter((r) => r.role === role && r.inventory === fileRole.value?.inventory)
    .map((r) => r.name);
const groupVars = computed(() => (inventory.value ? varsFilesOf('group_vars') : []));
const hostVars = computed(() => (inventory.value ? varsFilesOf('host_vars') : []));
/** Opens a group's or a host's vars file of the inventory open. */
function openVars({ role, name }) {
  const base = `${fileRole.value.inventory}/${role}/${name}`;
  const file = listing.value.files.find((f) => f.path === `${base}.yaml` || f.path === `${base}.yml`);
  if (file) open(file.path);
}
// a new inventory : its file and the variables of all its hosts
const INVENTORY_SKELETON = newYamlText('all:\n  hosts: {}\n  children: {}\n');
// a key's name opens the YAML on its line : the designer shows the YAML tab, whose new
// editor goes to the line once it is there (onEditorInit)
const pendingLine = ref(null);
function reveal(line) {
  pendingLine.value = line || null;
  emit('reveal');
}
function onEditorInit(editor) {
  emit('init', editor);
  const line = pendingLine.value;
  pendingLine.value = null;
  if (!line) return;
  setTimeout(() => {
    editor.gotoLine(line, 0, false);
    editor.scrollToLine(line - 1, true, false, () => {});
    editor.focus();
  }, 50);
}
const varsEditor = ref(null);

// ─── load ─────────────────────────────────────────────────────────────────────
/**
 * Loads the list of files ; the file open stays open while it is still there, and when it is gone
 * (deleted, or a pull took it away) the section opens its first file again, as on its first load.
 *
 * Args:
 *   reopen (boolean, optional): open the first file when the one open is gone ; false when the
 *     caller opens one of its own next (the file just moved).
 */
async function loadList({ reopen = true } = {}) {
  let gone = false;
  loading.value = true;
  try {
    const result = await axios.get(api.value);
    listing.value = result.data;
    listed.value = true;
    // the designer's menu counts this section's files : read again now (useSectionCounts)
    noteSectionChange(props.kind);
    const paths = new Set(result.data.files.map((f) => f.path));
    extraFolders.value = emptyFolders(extraFolders.value, [...paths]);
    if (selected.value && !paths.has(selected.value) && !pendingFile.is(selected.value)) {
      selected.value = '';
      content.value = loadedContent.value = '';
      gone = true;
    }
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to list the files'));
  } finally {
    loading.value = false;
  }
  // the file open is gone : never an empty editor while the section has files
  if (gone && reopen) await openFirst();
}

/**
 * Opens a file in the editor ; the changes of the one open are dropped (asked first).
 *
 * Args:
 *   path (string): the file's path.
 *   force (boolean): drop the changes without asking.
 */
async function open(path, force = false) {
  if (path === selected.value) return;
  if (dirty.value && !force) {
    askThenGo(() => open(path, true));
    return;
  }
  // a new file not saved : dropped with its changes
  pendingFile.drop();
  await readFile(path);
}

/**
 * Reads a file into the editor, as it is saved : the one open, or another.
 *
 * Args:
 *   path (string): the file's path.
 */
async function readFile(path) {
  loading.value = true;
  try {
    const result = await axios.get(`${api.value}/file`, { params: { path } });
    selected.value = result.data.path;
    content.value = loadedContent.value = result.data.content;
    loadedHash.value = result.data.hash || '';
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to open the file'));
  } finally {
    loading.value = false;
  }
}

/**
 * Loads the list and the file open again ; its changes are dropped. The file stays on screen while
 * it is read again (no placeholders, no empty section between).
 */
async function reload() {
  const path = selected.value;
  // the list : a file gone from it is closed (loadList)
  await loadList();
  // the file open, still there : read again
  if (path && selected.value === path) await readFile(path);
}

/** Drops the changes of the file open : the file as saved ; a new file dropped whole. */
function revert() {
  if (pendingFile.is(selected.value)) {
    discardPending();
    return;
  }
  content.value = loadedContent.value;
}

/**
 * Starts a new file : listed in the explorer and open at once, marked as changed, written by Save
 * (usePendingFile). A file there already is said so instead.
 *
 * Args:
 *   path (string): its path.
 *   text (string): its first text.
 *   also (object[], optional): the files written with it ({ path, content } : a new inventory's
 *     group_vars/all.yaml).
 *   force (boolean, optional): drop the changes of the file open without asking.
 */
function beginFile(path, text, also = [], force = false) {
  if (listing.value.files.some((f) => f.path === path)) {
    toast.error(t('designer.newFileExists'));
    return;
  }
  // the changes of the file open : asked first, as opening another file asks
  if (dirty.value && !force) {
    creating.value = null;
    askThenGo(() => beginFile(path, text, also, true));
    return;
  }
  pendingFile.start(path, { also });
  selected.value = path;
  loadedContent.value = '';
  loadedHash.value = '';
  content.value = text;
  creating.value = null;
}

/** Drops the new file not saved yet (its × or Undo) : nothing written, the first file open. */
async function discardPending() {
  pendingFile.drop();
  selected.value = '';
  content.value = loadedContent.value = '';
  await openFirst();
}

// ─── write ────────────────────────────────────────────────────────────────────
/** Saves the file open. */
async function save() {
  if (!dirty.value || props.readOnly) return;
  working.value = true;
  try {
    const sent = content.value;
    const path = selected.value;
    // a new file : written now, with the files that go with it (a new inventory's) ; another : over
    // the one read, refused when it changed meanwhile (the hash it was read with)
    const fresh = pendingFile.is(path) ? pendingFile.pending.value : null;
    const res = fresh
      ? await sendHashed('post', `${api.value}/file`, { path, content: sent }, null, path)
      : await sendHashed('put', `${api.value}/file`, { path, content: sent, hash: loadedHash.value }, null, path);
    if (fresh) {
      for (const f of fresh.also || []) await postFile(f.path, f.content);
      pendingFile.drop();
      selected.value = res.data?.path || path;
    }
    loadedHash.value = res.data?.hash || '';
    // a workflow named as one in another file : said now, not when a form fails to start it
    const shared = res.data?.sharedNames || [];
    if (shared.length) toast.warning(t('designer.files.sharedWorkflowNames', { names: shared.join(', ') }));
    // the text written (a YAML file given the document start marker, ---) : the editor's, while it
    // still has the text sent, so it shows it and the file is not seen as changed (savedTexts)
    const after = savedTexts(sent, content.value, res.data?.content);
    loadedContent.value = after.saved;
    content.value = after.shown;
    // a workflow added to or taken out of the file : the menu's count read again
    if (isWorkflows.value) noteSectionChange(props.kind);
    toast.success(t('designer.files.saved', { path: selected.value }));
    await loadList();
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to save the file'));
  } finally {
    working.value = false;
  }
}

/** Commits and pushes the repository the files are in. */
async function push() {
  if (!listing.value.repository || props.readOnly) return;
  if (dirty.value) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  working.value = true;
  try {
    await axios.post(`${api.value}/push`);
    toast.success(t('designer.files.pushed', { repository: listing.value.repository }));
    await loadList();
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to push'));
  } finally {
    working.value = false;
  }
}

/**
 * Opens the dialog of a new file or folder, in a folder.
 *
 * Args:
 *   kind (string): 'file' or 'folder' ; 'inventory', 'group_vars' or 'host_vars' in the
 *     inventories.
 *   folder (string): the folder it goes in ('' for the top).
 */
function startCreate(kind, folder = '') {
  if (props.readOnly) return;
  if (isInventories.value && !folder && (kind === 'file' || kind === 'folder')) {
    // the header's New folder or New file : in the inventory selected (none : they wait), its path
    // typed relative to it (group_vars/, hosts.yaml), put under it by create (inInventory)
    if (!selectedInventory.value) return;
    creating.value = { kind, path: '', inventory: selectedInventory.value };
  } else if (kind === 'inventory') {
    // a new inventory : a folder of the local inventories folder, its name asked first ; its Push
    // moves it into a new repository (the designer's pushLocalFiles, adoptInto)
    creating.value = { kind, name: '' };
  } else if (kind === 'group_vars' || kind === 'host_vars') {
    creating.value = { kind, name: '', inventory: folder };
  } else {
    // a folder row's own, else the default folder (newFolderPath) ; with several places (the local
    // files or the first repository, then each repository under its name) the place is chosen in
    // the dialog, the path typed inside it
    const dir = folder || newFolderPath.value;
    const first = dir.split('/')[0];
    const where = whereChoices.value.some((w) => w.value && w.value === first) ? first : '';
    const inner = where ? dir.split('/').slice(1).join('/') : dir;
    creating.value = { kind, path: inner ? `${inner}/` : '', where };
  }
}
// the places a new file or folder may go in, when the section has several (the workflows, the
// playbooks) : its own (the local files, or its first repository) and each repository listed under
// its name ; none for the inventories (a new inventory is local, a file goes in the one selected)
const whereChoices = computed(() => {
  if (isInventories.value || roots.value.length < 2) return [];
  const own = roots.value[0];
  const ownName =
    own.repository ||
    String(listing.value.path || '')
      .split('/')
      .pop() ||
    props.kind;
  return [{ value: '', label: ownName }, ...roots.value.slice(1).map((r) => ({ value: r.prefix, label: r.prefix }))];
});
// the place's dropdown shown : a new file or folder of a section with several places
const asksWhere = computed(
  () =>
    whereChoices.value.length > 0 && !creating.value?.inventory && ['file', 'folder'].includes(creating.value?.kind),
);
// what the dialog asks : a path, or a name (a group's, a host's)
const asksName = computed(() => ['group_vars', 'host_vars', 'inventory'].includes(creating.value?.kind));
// the inventories at the top : the local folders and the repositories, a new one's name never one of them
const inventoryNames = computed(() => [
  ...new Set([
    ...listing.value.files.map((f) => f.path.split('/')[0]),
    ...extraFolders.value.map((f) => f.split('/')[0]),
    ...repositoryInventories.value,
  ]),
]);
/**
 * Why a new inventory's name is refused, in words (lib/importEntries.js inventoryNameProblem) : the
 * New inventory dialog's and the Import's.
 *
 * Args:
 *   name (string): the name typed.
 *
 * Returns:
 *   string: '' when it is fine (or empty), else the reason.
 */
function inventoryNameWords(name) {
  const why = nameProblemOf(name, inventoryNames.value);
  if (why === 'invalid') return t('designer.files.inventoryNameInvalid');
  if (why === 'taken') return t('designer.files.inventoryNameTaken');
  return '';
}
// why a new inventory's name is refused, as it is typed ('' : fine)
const inventoryNameProblem = computed(() =>
  creating.value?.kind === 'inventory' ? inventoryNameWords(creating.value.name) : '',
);
// the local inventory the open file is in ('' : none, or one of a repository)
const localInventory = computed(() => {
  if (!isInventories.value || !selected.value) return '';
  const top = selected.value.split('/')[0];
  return repositoryInventories.value.includes(top) ? '' : top;
});
// the local file open, in no repository ('' : none, one in a repository, or an inventory's - those
// move as a whole, localInventory) : its Push moves it into one (the designer's pushLocalFiles)
const localFile = computed(() =>
  isInventories.value ? '' : repositoryOfFile(selected.value, listing.value.repositories) ? '' : selected.value,
);
const createValue = computed(() => String((asksName.value ? creating.value?.name : creating.value?.path) || '').trim());
// the field the dialog edits : the name asked (an inventory, a vars file), else the path
const createField = computed({
  get: () => (asksName.value ? creating.value?.name : creating.value?.path) ?? '',
  set: (v) => {
    if (!creating.value) return;
    if (asksName.value) creating.value.name = v;
    else creating.value.path = v;
  },
});
const CREATE_LOOK = {
  // a new playbook or vars file : its file name as the placeholder
  file: { icon: 'file', title: 'designer.newFile', help: 'designer.files.pathHelp', placeholder: 'file.yaml' },
  folder: { icon: 'folder', title: 'designer.newFolder', help: 'designer.files.folderHelp' },
  group_vars: { icon: 'layer-group', title: 'designer.files.newGroupVars', help: 'designer.files.groupVarsHelp' },
  host_vars: { icon: 'server', title: 'designer.files.newHostVars', help: 'designer.files.hostVarsHelp' },
  inventory: {
    icon: 'sitemap',
    title: 'designer.files.newInventory',
    help: 'designer.files.inventoryNameHelp',
    placeholder: 'production',
    label: 'designer.files.inventoryName',
  },
  // a new workflow : a new file, an empty workflow named after it (createFile)
  workflow: {
    icon: 'diagram-project',
    title: 'designer.files.newWorkflow',
    help: 'designer.files.workflowPathHelp',
    placeholder: 'workflow.yaml',
  },
};
const createLook = computed(() => CREATE_LOOK[creating.value?.kind] || CREATE_LOOK.file);
// a path typed in an inventory : its help names the inventory (a group's or a host's has its own)
const createHelp = computed(() => {
  const c = creating.value;
  if (c?.inventory && c.kind === 'file') return t('designer.files.inventoryPathHelp', { inventory: c.inventory });
  if (c?.inventory && c.kind === 'folder') return t('designer.files.inventoryFolderHelp', { inventory: c.inventory });
  return t(createLook.value.help, { inventory: c?.inventory });
});

/**
 * A local inventory moved into a repository just made for it, then pushed and opened : the
 * designer's Push of a local inventory (pages/designer.vue pushLocalFiles).
 *
 * Args:
 *   inventory (string): the local inventory.
 *   repository (string): the repository, cloned.
 *
 * Returns:
 *   Promise<boolean>: false when the move or the push failed (the inventory may stay local).
 */
async function adoptInto(inventory, repository) {
  const done = await moveAndPush({ inventory, repository });
  await loadList({ reopen: !done });
  if (done) await open(`${repository}/inventory.yaml`, true);
  return done;
}

/**
 * A local playbook, vars file or workflow file moved into a repository of the section's usage (the
 * playbooks and the vars files all with it : the repository takes the local folder's place), then
 * pushed and opened again where it is now : the designer's Push of a local file (pushLocalFiles).
 *
 * Args:
 *   path (string): the local file open.
 *   repository (string): the repository, cloned.
 *
 * Returns:
 *   Promise<boolean>: false when the move or the push failed (the file stays local).
 */
async function adoptFile(path, repository) {
  const moved = await moveAndPush({ path, repository });
  selected.value = '';
  content.value = loadedContent.value = '';
  await loadList();
  await open(moved?.path || path, true);
  return !!moved;
}

/**
 * Moves local content into a repository (POST /api/v2/files/:kind/adopt), then pushes the kind's
 * repositories.
 *
 * Args:
 *   body (object): { inventory | path, repository }.
 *
 * Returns:
 *   Promise<object|null>: what moved ({ repository, path, files }) ; null when it failed (said).
 */
async function moveAndPush(body) {
  working.value = true;
  try {
    const moved = (await axios.post(`${api.value}/adopt`, body)).data || {};
    await axios.post(`${api.value}/push`);
    toast.success(t('designer.files.pushed', { repository: body.repository }));
    return moved;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to push'));
    return null;
  } finally {
    working.value = false;
  }
}

/** Posts a new file (its folders made by the server) ; its path as the server stored it. */
async function postFile(path, content) {
  return (await axios.post(`${api.value}/file`, { path, content })).data.path;
}

/**
 * Starts the new file (empty, or '---' for YAML), open and listed, written by Save (beginFile) ; or
 * keeps the new folder.
 */
async function create() {
  const c = creating.value;
  if (c.kind === 'inventory') {
    const name = createValue.value;
    if (!name || inventoryNameProblem.value) return;
    // its inventory.yaml, with group_vars/all.yaml written by the same Save, in the local
    // inventories folder
    beginFile(`${name}/inventory.yaml`, INVENTORY_SKELETON, [
      { path: `${name}/group_vars/all.yaml`, content: newYamlText('') },
    ]);
    return;
  }
  if (asksName.value) {
    const name = createValue.value;
    if (!name) return;
    // web or web.yaml : web.yaml, never web.yaml.yaml
    const file = /\.ya?ml$/i.test(name) ? name : `${name}.yaml`;
    beginFile(`${c.inventory}/${c.kind}/${file}`, newYamlText(''));
    return;
  }
  // a path typed in an inventory goes under its folder (group_vars/ : production/group_vars)
  const typed = (c.path || '').trim().replace(/^\/+|\/+$/g, '');
  const path = c.inventory ? inInventory(c.inventory, c.path) : typed && [c.where, typed].filter(Boolean).join('/');
  if (!path) return;
  if (c.kind === 'folder') {
    extraFolders.value = [...new Set([...extraFolders.value, path])];
    creating.value = null;
    return;
  }
  // a new workflow file starts as one workflow (named after the file), to add nodes to
  const yaml = /\.ya?ml$/i.test(path);
  const name = path
    .split('/')
    .pop()
    .replace(/\.ya?ml$/i, '');
  beginFile(path, yaml && isWorkflows.value ? workflowSkeleton(name) : yaml ? newYamlText('') : '');
}

// ─── import : a file from the computer as a new one ───────────────────────────
// the Import dialog open (AppImportFileDialog) ; a playbook any text file, a vars file or a workflow
// file a YAML file, an inventory a YAML or INI file made a new local inventory
const importing = ref(false);
const IMPORT_LOOK = {
  playbooks: {
    icon: 'file-code',
    title: 'designer.imports.playbookTitle',
    help: 'designer.imports.pathHelp',
    placeholder: 'site.yml',
  },
  vars: {
    icon: 'file-lines',
    title: 'designer.imports.varsTitle',
    help: 'designer.imports.pathHelp',
    placeholder: 'vars.yaml',
    accept: '.yaml,.yml',
    extensions: ['yaml', 'yml'],
  },
  workflows: {
    icon: 'diagram-project',
    title: 'designer.imports.workflowTitle',
    help: 'designer.imports.pathHelp',
    placeholder: 'workflow.yaml',
    accept: '.yaml,.yml',
    extensions: ['yaml', 'yml'],
  },
  inventories: {
    icon: 'sitemap',
    title: 'designer.imports.inventoryTitle',
    help: 'designer.imports.inventoryHelp',
    placeholder: 'production',
    label: 'designer.files.inventoryName',
  },
};
const importLook = computed(() => IMPORT_LOOK[props.kind] || IMPORT_LOOK.playbooks);

/** Import : its dialog, once the changes of the file open are saved or dropped (asked first). */
function startImport() {
  if (props.readOnly || busy.value) return;
  if (dirty.value) {
    askThenGo(() => (importing.value = true));
    return;
  }
  importing.value = true;
}

/**
 * Why the path (or the inventory's name) of the file imported is refused, as it is typed.
 *
 * Args:
 *   value (string): the path, or the name.
 *
 * Returns:
 *   string: '' when it is fine (or empty), else the reason.
 */
function importProblem(value) {
  if (isInventories.value) return inventoryNameWords(value);
  const why = uploadPathProblem(
    value,
    listing.value.files.map((f) => f.path),
    !!importLook.value.extensions,
  );
  if (why === 'invalid') return t('designer.imports.pathInvalid');
  if (why === 'notYaml') return t('designer.imports.pathNotYaml');
  if (why === 'taken') return t('designer.imports.pathTaken');
  return '';
}

/**
 * The path (or the inventory's name) the file imported starts with : its name, in the default
 * folder (newFolderPath).
 *
 * Args:
 *   fileName (string): the file's name.
 *
 * Returns:
 *   string: the path, or the name.
 */
const importSuggest = (fileName) => (isInventories.value ? inventoryNameFrom(fileName) : inNewFolder(fileName));

/**
 * Creates the file imported, then opens it : a playbook, vars file or workflow file at its path
 * (its folders made by the server) ; an inventory as <name>/inventory.yaml (or .ini) with its
 * group_vars/all.yaml, in the local inventories folder, as New inventory makes one.
 *
 * Args:
 *   upload (object): { fileName, text, value (the path, or the inventory's name) }.
 */
async function doImport({ fileName, text, value }) {
  if (props.readOnly) return;
  working.value = true;
  try {
    let opened;
    if (isInventories.value) {
      const ext = inventoryFormatOf(fileName, text) === 'ini' ? 'ini' : 'yaml';
      opened = await postFile(`${value}/inventory.${ext}`, text);
      await postFile(`${value}/group_vars/all.yaml`, newYamlText(''));
    } else {
      opened = await postFile(value, text);
    }
    importing.value = false;
    toast.success(t('designer.imports.fileDone', { path: opened }));
    await loadList();
    await open(opened, true);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to import the file'));
  } finally {
    working.value = false;
  }
}

/** Deletes the file asked about, and closes it when it was open. */
async function remove() {
  const path = deleting.value;
  working.value = true;
  try {
    // the file open : with the hash it was read with, refused when it changed meanwhile
    const params = path === selected.value && !dirty.value ? { path, hash: loadedHash.value } : { path };
    await sendHashed('delete', `${api.value}/file`, null, params, path);
    deleting.value = '';
    // the file open deleted : loadList finds it gone, and opens the first file instead
    toast.success(t('designer.files.deleted', { path }));
    await loadList();
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to delete the file'));
  } finally {
    working.value = false;
  }
}

// ─── the explorer's width (useExplorerResize, as every section's) ──────────────
const { treeWidthPct, startResize } = useExplorerResize('.af-files');

// ─── leaving with changes ─────────────────────────────────────────────────────
// another file, another page, or another section of the designer : asked first, in the app's
// Unsaved changes dialog as every section and every page that saves (useUnsavedGuard) : Save and
// leave (unless the designer is read only : the dialog then says the changes cannot be saved here),
// Leave without saving (the changes dropped), or Cancel to stay. The designer asks before it
// switches (leave, exposed) ; an address (Back, Forward, a link) asks through the router, whose
// guard waits for the answer : the address and the history stay as they were on Cancel. The YAML,
// Visual and Preview tabs show the same file : no question between them (leavesDesignerSection).
const { ask: askToLeaveFile } = useUnsavedGuard(dirty, () => save(), {
  canSave: () => !props.readOnly,
  discard: () => (content.value = loadedContent.value),
  asksOnUpdate: leavesDesignerSection,
});
/**
 * Asks before a step that closes the file open with changes, then runs it unless the answer is to
 * stay ; left without saving, the changes are dropped first, so the step finds the file clean.
 *
 * Args:
 *   go (function): the step (open another file, switch the section, the tab, go to a page).
 */
async function askThenGo(go) {
  if (await askToLeaveFile()) go();
}
/**
 * Runs a step that closes the file open : at once without changes, after the question with.
 *
 * Args:
 *   go (function): the step (switch the section, the tab, go to a page).
 *
 * Returns:
 *   boolean: true when it ran at once.
 */
function leave(go) {
  if (!dirty.value) {
    go();
    return true;
  }
  askThenGo(go);
  return false;
}

// ─── the text tools : Format, Diff, Download and Revert, as every section gives them ───
// the file open, by its own name ; the designer's toolbar calls them (useSectionTools)
const tools = useSectionTools({
  getText: () => content.value,
  setText: (text) => (content.value = text),
  diffTexts: () => (selected.value ? { saved: loadedContent.value || '', current: content.value || '' } : null),
  downloadFile: () => (selected.value ? { text: content.value, name: selected.value.split('/').pop() } : null),
  revert,
  canFormat: () => !busy.value && !!selected.value,
  canDiff: () => !busy.value && !!selected.value && dirty.value,
  canDownload: () => !busy.value && !!selected.value,
  canRevert: () => dirty.value && !busy.value,
});

/**
 * Loads the files and opens the first the explorer lists (for the inventories, the first
 * inventory's inventory.yaml) : the section opens on a file rather than on nothing.
 */
async function loadAndOpen() {
  await loadList();
  await openFirst();
  firstLoaded.value = true;
}

/**
 * Opens the first file the explorer lists (for the inventories, the first inventory's
 * inventory.yaml), when none is open : a section with files never shows an empty editor.
 */
async function openFirst() {
  await openFirstExplorerItem({
    isOpen: () => !!selected.value,
    paths: listing.value.files.map((f) => f.path),
    accept: isInventories.value ? (p) => inventoryFileRole(p).role === 'inventory' : undefined,
    open: (path) => open(path, true),
  });
}

watch(
  () => props.kind,
  () => {
    pendingFile.drop();
    selected.value = '';
    content.value = loadedContent.value = '';
    extraFolders.value = [];
    // another kind of file : its own first load, its placeholders meanwhile
    firstLoaded.value = false;
    loadAndOpen();
  },
);
onMounted(loadAndOpen);
defineExpose({
  save,
  push,
  reload,
  revert,
  newFile: () => startCreate(isInventories.value ? 'inventory' : isWorkflows.value ? 'workflow' : 'file'),
  // a file from the computer as a new one (an inventory : a new local inventory)
  importFile: startImport,
  // the file open's text, as the toolbar's format, compare and download need it
  getText: () => content.value,
  setText: (text) => {
    content.value = text;
  },
  savedText: () => loadedContent.value,
  isYaml: computed(() => lang.value === 'yaml'),
  // the Visual tab of a vars file : a new key at its top
  addVar: () => varsEditor.value?.add(),
  canAddVar: computed(() => !!varsEditor.value),
  leave,
  dirty,
  busy,
  selected,
  // Format, Diff, Download and Revert (useSectionTools)
  tools,
  repository: computed(() => listing.value.repository),
  unpushed: computed(() => listing.value.dirty),
  localInventory,
  localFile,
  // the section's repositories ([{ name, prefix }]) : where a local file may go
  repositories: computed(() => listing.value.repositories || []),
  adoptInto,
  adoptFile,
});
</script>
<template>
  <!-- its first load : its editor and its explorer as grey placeholders (AppSkeleton), never its
       empty state -->
  <AppSkeleton v-if="!firstLoaded" shape="section" :count="40" :columns="explorerColumns(treeWidthPct)" />
  <div v-else class="af-files" :style="{ gridTemplateColumns: explorerColumns(treeWidthPct) }">
    <div class="af-files-editor">
      <AppDesignerEmpty
        v-if="!selected"
        :icon="kind === 'playbooks' ? 'file-code' : 'file-lines'"
        :title="t('designer.noFiles')"
        :text="listing.exists ? t('designer.files.noFiles', { button: newButton }) : t('designer.files.noFolder')"
      />
      <!-- the Preview tab of a playbook : its outline, read only -->
      <div v-else-if="view === 'preview' && kind === 'playbooks'" class="af-files-visual">
        <AppPlaybookOutline :modelValue="content" @reveal="reveal" />
      </div>
      <!-- the Preview tab of an inventory : its groups and hosts as a tree ; a vars file's (an
           inventory's, or one of Vars files) : its variables, as a playbook reads them -->
      <div v-else-if="view === 'preview' && (isInventories || kind === 'vars')" class="af-files-visual">
        <div v-if="lang !== 'yaml'" class="empty-state">
          <FaIcon icon="file-lines" class="empty-state-icon" />
          <span>{{ t('designer.files.visualNotYaml') }}</span>
        </div>
        <AppInventoryTree
          v-else-if="inventory && inventory.kind !== 'invalid'"
          :inventory="inventory"
          :groupVars="groupVars"
          :hostVars="hostVars"
          :fileName="selected.split('/').pop()"
          @reveal="reveal"
          @open="openVars"
        />
        <div v-else-if="inventory" class="alert alert-warning d-flex align-items-center gap-2">
          <FaIcon icon="triangle-exclamation" />
          <span class="flex-grow-1">{{ t('designer.files.visualInvalid', { error: inventory.error }) }}</span>
          <BsButton icon="code" @click="reveal(inventory.line)">{{ t('designer.files.showInYaml') }}</BsButton>
        </div>
        <AppValuesPreview v-else :text="content" mode="vars" :file="selected" :forms="forms" @reveal="reveal" />
      </div>
      <!-- the Preview tab of a workflow file : a dry run of its workflows -->
      <AppWorkflowEditor
        v-else-if="view === 'preview' && isWorkflows"
        :modelValue="content"
        :ownRepository="selectedRepository"
        readOnly
        preview
      />
      <!-- the Visual tab : a vars file as its variables -->
      <div v-else-if="view === 'visual'" class="af-files-visual">
        <div v-if="lang !== 'yaml'" class="empty-state">
          <FaIcon icon="file-lines" class="empty-state-icon" />
          <span>{{ t('designer.files.visualNotYaml') }}</span>
        </div>
        <!-- a playbook : its plays and tasks, field by field -->
        <AppPlaybookEditor v-else-if="kind === 'playbooks'" v-model="content" :readOnly="readOnly" @reveal="reveal" />
        <!-- a workflow file : its workflows as graphs, its job templates -->
        <AppWorkflowEditor
          v-else-if="isWorkflows"
          v-model="content"
          :ownRepository="selectedRepository"
          :readOnly="readOnly"
          @reveal="reveal"
        />
        <!-- an inventory : its groups and hosts, edited -->
        <AppInventoryEditor v-else-if="isInventoryFile" v-model="content" :readOnly="readOnly" @reveal="reveal" />
        <div v-else-if="fileKind.kind === 'invalid'" class="alert alert-warning d-flex align-items-center gap-2">
          <FaIcon icon="triangle-exclamation" />
          <span class="flex-grow-1">{{ t('designer.files.visualInvalid', { error: fileKind.error }) }}</span>
          <BsButton icon="code" @click="reveal(fileKind.line)">{{ t('designer.files.showInYaml') }}</BsButton>
        </div>
        <AppVarsEditor
          v-else-if="fileKind.kind === 'vars' || fileKind.kind === 'empty'"
          ref="varsEditor"
          v-model="content"
          :readOnly="readOnly"
          @reveal="reveal"
        />
        <div v-else class="empty-state">
          <FaIcon icon="file-code" class="empty-state-icon" />
          <span>{{ t('designer.files.visualOther') }}</span>
        </div>
      </div>
      <BsInput
        v-else
        :key="selected"
        type="editor"
        :isFloating="false"
        v-model="content"
        :readonly="readOnly"
        :lang="lang"
        :theme="theme"
        :liveSync="true"
        :style="editorStyle"
        @save="save()"
        @init="onEditorInit"
      />
    </div>
    <!-- the line to drag, or the chevron of the explorer folded away (AppExplorerHandle) -->
    <AppExplorerHandle @resize="startResize" />
    <AppExplorerColumn v-if="!explorerFolded" class="af-files-tree">
      <AppFileExplorer
        :explorer="explorer"
        :rows="rows"
        :allCollapsed="allFolded"
        :newFolder="!readOnly"
        :newFile="!readOnly"
        :newDisabled="isInventories && !selectedInventory ? t('designer.files.selectInventoryFirst') : ''"
        even
        @toggleAll="toggleAll(shownFolders)"
        @newFolder="startCreate('folder')"
        @newFile="startCreate('file')"
      >
        <!-- the inventories' New inventory, after New folder and New file (those in the inventory
             selected) -->
        <template #actions>
          <span
            v-if="!readOnly && isInventories"
            role="button"
            class="tree-add-btn"
            @click="startCreate('inventory')"
            :title="t('designer.files.newInventory')"
            ><FaIcon icon="sitemap"
          /></span>
        </template>
        <template #before>
          <div v-if="listing.truncated" class="small text-warning-emphasis py-1">
            {{ t('designer.files.truncated') }}
          </div>
        </template>
        <!-- an inventory that is a repository : the Inventories section's mark (its tooltip says it
             is a repository) -->
        <template #folder-icon="{ row: item }">
          <FaIcon
            v-if="isInventories && item.depth === inventoryDepth && repositoryInventories.includes(item.name)"
            icon="sitemap"
            class="text-secondary me-2 flex-shrink-0"
            :title="t('designer.files.inventoryRepository')"
          />
          <FaIcon v-else :icon="item.open ? 'folder-open' : 'folder'" class="tree-folder-icon me-2 flex-shrink-0" />
        </template>
        <!-- an inventory's folder : its group vars and its host vars ; any other : a new file (the
             inventories' root none : it holds inventories only, New inventory in the header) -->
        <template #folder-actions="{ row: item }">
          <span
            v-if="!readOnly && isInventories && item.depth === inventoryDepth"
            class="d-flex gap-2 flex-shrink-0 ms-2"
          >
            <span
              role="button"
              class="tree-add-btn"
              @click.stop="startCreate('group_vars', item.path)"
              :title="t('designer.files.newGroupVars')"
              ><FaIcon icon="layer-group"
            /></span>
            <span
              role="button"
              class="tree-add-btn"
              @click.stop="startCreate('host_vars', item.path)"
              :title="t('designer.files.newHostVars')"
              ><FaIcon icon="server"
            /></span>
          </span>
          <span v-else-if="!readOnly && !(isInventories && item.root)" class="d-flex gap-2 flex-shrink-0 ms-2">
            <span
              role="button"
              class="tree-add-btn"
              @click.stop="startCreate('file', item.path)"
              :title="t('designer.newFile')"
              ><FaIcon icon="file"
            /></span>
          </span>
        </template>
        <template #row="{ row: item }">
          <div
            class="d-flex justify-content-between align-items-center py-1 tree-node tree-file"
            :class="{
              'tree-active': item.path === selected,
              'tree-dirty': (item.path === selected && dirty) || pendingFile.is(item.path),
            }"
            role="button"
            :style="{ paddingLeft: item.depth * 1.25 + 1 + 'rem' }"
            @click="open(item.path)"
          >
            <span class="d-flex align-items-center min-w-0">
              <FaIcon
                :icon="/\.ya?ml$/i.test(item.name) ? 'file-code' : 'file-lines'"
                class="text-secondary me-2 flex-shrink-0"
              />
              <span class="text-truncate" :title="item.path">{{ item.name }}</span>
            </span>
            <span v-if="!readOnly" class="d-flex gap-2 flex-shrink-0 ms-2">
              <span
                role="button"
                class="tree-del-btn"
                @click.stop="pendingFile.is(item.path) ? discardPending() : (deleting = item.path)"
                :title="t('designer.deleteFile')"
                ><FaIcon icon="times"
              /></span>
            </span>
          </div>
        </template>
        <!-- a search that matches nothing says so ; no file at all, the editor's frame says it -->
        <template #after>
          <div v-if="filter && !rows.some((r) => !r.root)" class="small text-body-secondary py-2">
            {{ t('common.noFilterMatch') }}
          </div>
        </template>
      </AppFileExplorer>
    </AppExplorerColumn>

    <!-- a new file or folder : its path in the section's folder ; an inventory's or a vars file's
         name (AppNameDialog) -->
    <AppNameDialog
      v-if="creating"
      v-model="createField"
      :title="t(createLook.title)"
      :icon="createLook.icon"
      :label="asksName ? t(createLook.label || 'designer.newFileLabel') : t('designer.files.path')"
      :placeholder="asksName ? createLook.placeholder || 'file.yaml' : createLook.placeholder || ''"
      :help="createHelp"
      :problem="inventoryNameProblem"
      :buttonIcon="createLook.icon"
      :buttonText="t('designer.files.create')"
      :disabled="!createValue || !!inventoryNameProblem || working"
      @create="create()"
      @close="creating = null"
    >
      <!-- where it goes, when the section has several places -->
      <BsInput
        v-if="asksWhere"
        :isFloating="false"
        type="select"
        icon="code-branch"
        v-model="creating.where"
        :values="whereChoices"
        name="newFileWhere"
        :label="t('designer.pushRepoLabel')"
        :help="t('designer.files.whereHelp')"
      />
    </AppNameDialog>
    <!-- import : a file from the computer, its path (or its inventory's name) checked as typed -->
    <AppImportFileDialog
      v-if="importing"
      :title="t(importLook.title)"
      :icon="importLook.icon"
      :accept="importLook.accept || ''"
      :extensions="importLook.extensions || []"
      :label="t(importLook.label || 'designer.files.path')"
      :help="t(importLook.help)"
      :placeholder="importLook.placeholder"
      :suggest="importSuggest"
      :problem="importProblem"
      :busy="working"
      @import="doImport"
      @close="importing = false"
    />
    <!-- a delete, asked first (AppDeleteDialog) -->
    <AppDeleteDialog
      v-if="deleting"
      :title="t('designer.deleteFile')"
      keypath="designer.files.deleteConfirm"
      :name="deleting"
      :busy="working"
      @confirm="remove()"
      @close="deleting = ''"
    />
  </div>
</template>
<style lang="scss" scoped>
/* the editor and, on its right, the explorer, as every section's (styles/_designer.scss) */
@use '@/styles/designer';
</style>
