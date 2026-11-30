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
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers';
import { askToLeave } from '@/lib/unsavedPrompt';
import { varsKind } from '@/config/varsFile';
import { workflowSkeleton } from '@/config/workflowFile';
import { newYamlText, savedTexts } from '@/lib/newYamlText';
import {
  EXPLORER_WIDTH,
  explorerWidthAfterDrag,
  explorerFolded,
  explorerColumns,
  openFirstExplorerItem,
} from '@/config/fileExplorer';
import { inventoryOf, inventoryFileRole, inInventory } from '@/config/inventoryTree';
import { treeRows, emptyFolders, explorerRoot, newItemFolder, SECTION_FOLDERS } from '@/lib/fileTree';
import { repositoryOfFile } from '@/lib/pushTarget';
import { useExplorer } from '@/composables/useExplorer';
import {
  uploadPathProblem,
  inventoryNameProblem as nameProblemOf,
  inventoryNameFrom,
  inventoryFormatOf,
} from '@/lib/importEntries';

const { t } = useI18n();
const router = useRouter();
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
const loading = ref(false);
const working = ref(false);
const dirty = computed(() => !!selected.value && content.value !== loadedContent.value);
const busy = computed(() => loading.value || working.value);
// listed at least once : until then, an empty listing only means not loaded yet
const listed = ref(false);
// a section with nothing in it shows no explorer (its New file is in the toolbar)
const sectionEmpty = computed(() => listed.value && !listing.value.files.length && !extraFolders.value.length);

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
const root = computed(() =>
  explorerRoot(
    listing.value.files.map((f) => f.path),
    { roots: roots.value, folders: extraFolders.value, descend: !isInventories.value },
  ),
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
  treeRows(
    listing.value.files.map((f) => f.path),
    { collapsed: collapsed.value, filter: filter.value, folders: extraFolders.value, root: root.value },
  ),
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
 * Loads the list of files ; the file open stays open while it is still there.
 */
async function loadList() {
  loading.value = true;
  try {
    const result = await axios.get(api.value);
    listing.value = result.data;
    listed.value = true;
    const paths = new Set(result.data.files.map((f) => f.path));
    extraFolders.value = emptyFolders(extraFolders.value, [...paths]);
    if (selected.value && !paths.has(selected.value)) {
      selected.value = '';
      content.value = loadedContent.value = '';
    }
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to list the files'));
  } finally {
    loading.value = false;
  }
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
  loading.value = true;
  try {
    const result = await axios.get(`${api.value}/file`, { params: { path } });
    selected.value = result.data.path;
    content.value = loadedContent.value = result.data.content;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to open the file'));
  } finally {
    loading.value = false;
  }
}

/** Loads the list and the file open again ; its changes are dropped. */
async function reload() {
  const path = selected.value;
  selected.value = '';
  content.value = loadedContent.value = '';
  await loadList();
  if (path && listing.value.files.some((f) => f.path === path)) await open(path, true);
}

/** Drops the changes of the file open : the file as saved. */
function revert() {
  content.value = loadedContent.value;
}

// ─── write ────────────────────────────────────────────────────────────────────
/** Saves the file open. */
async function save() {
  if (!dirty.value || props.readOnly) return;
  working.value = true;
  try {
    const sent = content.value;
    const res = await axios.put(`${api.value}/file`, { path: selected.value, content: sent });
    // a workflow named as one in another file : said now, not when a form fails to start it
    const shared = res.data?.sharedNames || [];
    if (shared.length) toast.warning(t('designer.files.sharedWorkflowNames', { names: shared.join(', ') }));
    // the text written (a YAML file given the document start marker, ---) : the editor's, while it
    // still has the text sent, so it shows it and the file is not seen as changed (savedTexts)
    const after = savedTexts(sent, content.value, res.data?.content);
    loadedContent.value = after.saved;
    content.value = after.shown;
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
    // a folder row's own, else the default folder (newFolderPath)
    const dir = folder || newFolderPath.value;
    creating.value = { kind, path: dir ? `${dir}/` : '' };
  }
}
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
  await loadList();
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

/** Creates the file (empty, or '---' for YAML) and opens it, or keeps the new folder. */
async function create() {
  const c = creating.value;
  if (c.kind === 'inventory') {
    const name = createValue.value;
    if (!name || inventoryNameProblem.value) return;
    working.value = true;
    try {
      // its inventory.yaml and group_vars/all.yaml, in the local inventories folder
      await postFile(`${name}/inventory.yaml`, INVENTORY_SKELETON);
      await postFile(`${name}/group_vars/all.yaml`, newYamlText(''));
      creating.value = null;
      await loadList();
      await open(`${name}/inventory.yaml`, true);
    } catch (err) {
      toast.error(Helpers.parseAxiosResponseError(err, 'Failed to create the inventory'));
    } finally {
      working.value = false;
    }
    return;
  }
  if (asksName.value) {
    const name = createValue.value;
    if (!name) return;
    working.value = true;
    try {
      // web or web.yaml : web.yaml, never web.yaml.yaml
      const file = /\.ya?ml$/i.test(name) ? name : `${name}.yaml`;
      const opened = await postFile(`${c.inventory}/${c.kind}/${file}`, newYamlText(''));
      creating.value = null;
      await loadList();
      await open(opened, true);
    } catch (err) {
      toast.error(Helpers.parseAxiosResponseError(err, 'Failed to create'));
    } finally {
      working.value = false;
    }
    return;
  }
  // a path typed in an inventory goes under its folder (group_vars/ : production/group_vars)
  const path = c.inventory ? inInventory(c.inventory, c.path) : (c.path || '').trim().replace(/^\/+|\/+$/g, '');
  if (!path) return;
  if (c.kind === 'folder') {
    extraFolders.value = [...new Set([...extraFolders.value, path])];
    creating.value = null;
    return;
  }
  working.value = true;
  try {
    // a new workflow file starts as one workflow (named after the file), to add nodes to
    const yaml = /\.ya?ml$/i.test(path);
    const content =
      yaml && isWorkflows.value
        ? workflowSkeleton(
            path
              .split('/')
              .pop()
              .replace(/\.ya?ml$/i, ''),
          )
        : yaml
          ? newYamlText('')
          : '';
    const result = await axios.post(`${api.value}/file`, { path, content });
    creating.value = null;
    await loadList();
    await open(result.data.path, true);
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to create the file'));
  } finally {
    working.value = false;
  }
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
    await axios.delete(`${api.value}/file`, { params: { path } });
    deleting.value = '';
    if (selected.value === path) {
      selected.value = '';
      content.value = loadedContent.value = '';
    }
    toast.success(t('designer.files.deleted', { path }));
    await loadList();
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, 'Failed to delete the file'));
  } finally {
    working.value = false;
  }
}

// ─── the explorer's width (as the forms') ─────────────────────────────────────
const treeWidthPct = ref(EXPLORER_WIDTH.start);
function startResize(e) {
  e.preventDefault();
  const layout = e.target.closest('.af-files');
  const startX = e.clientX;
  const width = layout.getBoundingClientRect().width;
  const startPct = treeWidthPct.value;
  const onMove = (ev) => {
    treeWidthPct.value = explorerWidthAfterDrag(startPct, ev.clientX - startX, width);
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// ─── leaving with changes ─────────────────────────────────────────────────────
// another file, another page, or another section or tab of the designer : asked first, in the
// app's Unsaved changes dialog as every page that saves. The designer asks before it switches
// (leave, exposed) ; an address asks through the router.
/**
 * Asks before a step that closes the file open with changes : Save and leave (unless the
 * designer is read only : the dialog then says the changes cannot be saved here), Leave
 * without saving (the changes dropped), or Cancel to stay.
 *
 * Args:
 *   go (function): the step (open another file, switch the section, the tab, go to a page).
 */
async function askThenGo(go) {
  const leave = await askToLeave(props.readOnly ? null : save, () => dirty.value);
  if (!leave) return;
  // left without saving : the changes dropped, so the step finds the file clean
  content.value = loadedContent.value;
  go();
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
function guard(to, from) {
  if (!dirty.value) return true;
  // the YAML, Visual and Preview tabs of a section show the same file : only their address changes
  // (/designer/inventories/yaml, /visual), so no question, and the tab never moves without it
  const section = (r) => r.path.split('/')[2];
  if (section(to) === section(from) && to.path.startsWith('/designer/')) return true;
  askThenGo(() => router.push(to.fullPath));
  return false;
}
onBeforeRouteUpdate(guard);
onBeforeRouteLeave(guard);
function onBeforeUnload(e) {
  if (dirty.value) e.preventDefault();
}
window.addEventListener('beforeunload', onBeforeUnload);
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload));

/**
 * Loads the files and opens the first the explorer lists (for the inventories, the first
 * inventory's inventory.yaml) : the section opens on a file rather than on nothing.
 */
async function loadAndOpen() {
  await loadList();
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
    selected.value = '';
    content.value = loadedContent.value = '';
    extraFolders.value = [];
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
  <div class="af-files" :style="{ gridTemplateColumns: sectionEmpty ? '1fr' : explorerColumns(treeWidthPct) }">
    <div class="af-files-editor">
      <AppDesignerEmpty
        v-if="!selected"
        :icon="kind === 'playbooks' ? 'file-code' : 'file-lines'"
        :title="sectionEmpty ? t('designer.noFiles') : t('designer.files.noneOpen')"
        :text="
          listing.exists
            ? listing.files.length
              ? t('designer.files.pickOne')
              : isInventories
                ? t('designer.files.noInventories')
                : t('designer.files.noFiles')
            : t('designer.files.noFolder')
        "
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
    <!-- nothing in the section : no explorer at all -->
    <div v-if="!sectionEmpty" class="af-files-resize" @mousedown="!explorerFolded && startResize($event)"></div>
    <!-- folded away : only its < remains, to bring it back -->
    <div v-if="!sectionEmpty && explorerFolded" class="af-explorer-folded">
      <span role="button" class="tree-add-btn" :title="t('designer.files.showExplorer')" @click="explorerFolded = false"
        ><FaIcon icon="chevron-left"
      /></span>
    </div>
    <AppExplorerColumn v-else-if="!sectionEmpty" class="af-files-tree">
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
            :class="{ 'tree-active': item.path === selected, 'tree-dirty': item.path === selected && dirty }"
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
                @click.stop="deleting = item.path"
                :title="t('designer.deleteFile')"
                ><FaIcon icon="times"
              /></span>
            </span>
          </div>
        </template>
      </AppFileExplorer>
    </AppExplorerColumn>

    <!-- a new file or folder : its path in the section's folder -->
    <BsModal v-if="creating" size="md" :icon="createLook.icon" @close="creating = null">
      <template #title>{{ t(createLook.title) }}</template>
      <template #default>
        <!-- the label above a field of the usual height, as the designer's other dialogs -->
        <BsInput
          v-if="asksName"
          :isFloating="false"
          v-model="creating.name"
          :label="t(createLook.label || 'designer.newFileLabel')"
          :placeholder="createLook.placeholder || 'file.yaml'"
          :icon="createLook.icon"
          :help="createHelp"
          :hasError="!!inventoryNameProblem"
          :errors="inventoryNameProblem ? [inventoryNameProblem] : []"
          @keyup_enter="create()"
        />
        <BsInput
          v-else
          :isFloating="false"
          v-model="creating.path"
          :label="t('designer.files.path')"
          :placeholder="createLook.placeholder || ''"
          :icon="createLook.icon"
          :help="createHelp"
          @keyup_enter="create()"
        />
      </template>
      <template #footer>
        <BsButton
          :icon="createLook.icon"
          :disabled="!createValue || !!inventoryNameProblem || working"
          @click="create()"
          >{{ t('designer.files.create') }}</BsButton
        >
      </template>
    </BsModal>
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
    <!-- a delete, asked first -->
    <BsModal v-if="deleting" size="md" icon="trash" @close="deleting = ''">
      <template #title>{{ t('designer.deleteFile') }}</template>
      <template #default>
        <p class="mb-0 fs-6">
          <i18n-t keypath="designer.files.deleteConfirm" scope="global">
            <template #name
              ><strong>{{ deleting }}</strong></template
            >
          </i18n-t>
        </p>
      </template>
      <template #footer>
        <BsButton icon="trash" :disabled="working" @click="remove()">{{ t('common.delete') }}</BsButton>
      </template>
    </BsModal>
  </div>
</template>
<style lang="scss" scoped>
/* the editor and, on its right, the explorer : as the forms' (designer.vue) */
.af-files {
  display: grid;
  align-items: stretch;
  flex: 1 1 auto;
  min-height: 0;
  /* one row, as tall as the card leaves : the Visual tab scrolls inside it, never the card */
  grid-template-rows: minmax(0, 1fr);
}
.af-files-editor {
  min-width: 0;
  /* a column, so the empty message can fill it and sit in its middle */
  display: flex;
  flex-direction: column;
}
/* the Visual tab : the height the card leaves (whatever the banners above take), scrolling inside
   itself ; room for a field's focus ring */
.af-files-visual {
  margin-top: 0.5rem;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 0.25rem 0.5rem 0.25rem 0.25rem;
  margin-left: -0.25rem;
}
.af-files-resize {
  cursor: col-resize;
  align-self: stretch;
  margin-top: 0.5rem;
  position: relative;
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    top: 0;
    bottom: 0;
    width: 2px;
    border-radius: 1px;
    background: transparent;
    transition: background 0.15s;
  }
  &:hover::after {
    background: var(--bs-border-color);
  }
}
.af-explorer-folded {
  margin-top: 0.5rem;
  display: flex;
  justify-content: center;
}
/* its height is the editor's column (AppExplorerColumn), never more : a long list scrolls inside */
.af-files-tree {
  margin-top: 0.5rem;
}
@media (max-width: 991.98px) {
  .af-files {
    grid-template-columns: 1fr !important;
  }
  .af-files-resize {
    display: none;
  }
}
</style>
