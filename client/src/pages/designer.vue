<script setup>
import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch } from 'vue';
import Form from '@/lib/Form';
import { slugOf, slugMatches, findBySlug } from '@/lib/formsPath';
import { DESIGNER_TABS } from '@/config/designerTabs';
import { designerViews } from '@/config/designerViews';
import getSettings from '@/config/settings';
import {
  EXPLORER_WIDTH,
  explorerWidthAfterDrag,
  explorerFolded,
  explorerColumns,
  firstExplorerFile,
} from '@/config/fileExplorer';
import Lock from '@/lib/Lock';
import { useAppStore } from '@/stores/app';
import { useLiveEvent } from '@/composables/useLiveEvent';
import Backup from '@/lib/Backup';
import Profile from '@/lib/Profile';
import YAML from 'yaml';
import { copyStatuses, clashingCopies, OTHER_VERSION, REPLACED, INVALID } from '@engine/appVersion.js';
import { toBlock, putKey, dropKey, yamlText } from '@/lib/yamlBlock';
import { toast } from 'vue-sonner';
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router';
import Helpers from '@/lib/Helpers';
import BaseUrl from '@/lib/BaseUrl';
import axios from 'axios';
import {
  KEY_SECTIONS,
  splitByFile,
  joinFiles,
  homesOf,
  namesIn,
  withEntry,
  withEntries,
  valueIn,
  entriesOf,
  textOf,
  isFileText,
  fileKeyOf,
  namesGone,
  fileTextProblem,
} from '@/lib/keyFiles';
import { askConfirm } from '@/lib/confirmPrompt';
import { RTE_KEY } from '@/lib/rteImageEdit';
import { keyEntriesFromYaml, pickEntries, fileAccepted } from '@/lib/importEntries';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { availableIcons } from '@/config/icons';
import { editorStyle } from '@/config/editorStyle';
import {
  coerceConstantValue,
  constantValueError,
  constantValueRows,
  constantsToArray,
  arrayToConstants,
  flattenConstants,
} from '@/config/constants';
import {
  isDefaultCategory,
  flattenCategories,
  canMoveUp,
  canMoveDown,
  canIndent,
  canOutdent,
  moveCategoryUp,
  moveCategoryDown,
  indentCategory,
  outdentCategory,
  movedCategoryPaths,
  categoryPaths,
} from '@/config/categories';
import { formPath } from '@/lib/formsPath';
import { skippedPulls } from '@/lib/pullResults';
import { EVERYONE_ROLES } from '@/composables/useRoleSupport';
import { mayOpen } from '@/lib/routePermission';
import { SECTION_USAGE, keyIsLocal, pushTargetChoices } from '@/lib/pushTarget';
import { askToLeave } from '@/lib/unsavedPrompt';
import { savedTexts } from '@/lib/newYamlText';
import { treeRows, treeFolders, explorerRoot, newItemFolder, SECTION_FOLDERS } from '@/lib/fileTree';
import { useExplorer } from '@/composables/useExplorer';

dayjs.extend(relativeTime);

const { t, locale } = useI18n();

const categories = ref('');
const roles = ref('');
const constants = ref('');
// the categories and the constants over the files of their repository (lib/keyFiles.js) : where they
// are (GET /api/v2/config/keyfiles), each file's text, and the file open in each section. A section
// whose key no repository holds, or whose entries cannot go to files of their own (config.yaml of
// before, a file not read, a ytt template), keeps its one text.
const keyInfo = ref({ categories: null, constants: null });
const keyBuffers = ref({ categories: {}, constants: {} });
const keySelected = ref({ categories: '', constants: '' });
// the files of a section saved whole (keyRaw : its files read as they are on disk, GET
// /api/v2/config/keyfiles/file) : each file's text and hash as last read or saved, what its save
// sends back and compares with (keyRead) ; a section without files of its own (the base
// configuration's) keeps the configuration's save
const keyRaw = ref({ categories: false, constants: false });
const keyRead = ref({ categories: {}, constants: {} });
// the whole text each section was last joined into : a change of it that is not the join (a revert,
// a category added from a form) is split into the files again
const keyJoined = { categories: null, constants: null };
const keyText = (key) => (key === 'categories' ? categories : constants);
const keySplit = (key) => !!keyInfo.value[key]?.splittable;
const forms = ref({});
const formMeta = ref({});
const loaded = ref(false);
// the last load of the configuration failed : a Retry is offered instead of the placeholders,
// which otherwise stayed on screen for ever
const loadFailed = ref(false);
const lockLoading = ref(false);
const currentForm = ref(null);
// the views (config/designerViews.js) : name is the internal key (warnings and the editors switch
// on it), label what the menu shows, description the line under the page title
const tabs = designerViews(t);
// the sections still to build : every section but the ones built
const BUILT_SECTIONS = [
  'Categories',
  'Constants',
  'Forms',
  'Inventories',
  'Playbooks',
  'VarsFiles',
  'Workflows',
  'RteImages',
];
// the RTE images (AppRteImages) ; their builds are jobs (the Jobs page), their builders Connections > Builders :
// each section its own component, its toolbar its actions
const RTE_SECTIONS = ['RteImages'];
const rteSection = ref(null);
// building an RTE image (allowRteBuild) : an admin's
// unless a role gives them ; the images themselves follow allowRteDesign
const canBuildRte = computed(() => !!store.profile?.options?.allowRteBuild);
const canDesignRte = computed(() => store.profile?.options?.allowRteDesign !== false);
const draftSections = tabs.map((x) => x.name).filter((name) => !BUILT_SECTIONS.includes(name));
// the views in the menu, alphabetically by their (translated) label
const sortedTabs = computed(() => [...tabs].sort((a, b) => a.label().localeCompare(b.label(), locale.value)));
// The designer's addresses : a view at /designer/<view> (/designer/categories), the form being
// edited at /designer/forms/<form> (/designer/forms/approval-demo), then the editor shown
// (/designer/categories/yaml, /designer/categories/visual, /designer/forms/approval-demo/preview),
// names written as in every address (lib/formsPath.js). The designer opens on what its address
// names, else on the first view of the menu, in its YAML.
const tabOfSlug = (slug) => tabs.find((x) => slugOf(x.name) === slugOf(slug))?.name;
// the editors, by their name in the address
const EDITORS = ['yaml', 'visual', 'preview'];
/**
 * What an address of the designer names.
 *
 * Args:
 *   params (object): the route's params : view, item, editor (/designer/:view?/:item?/:editor?).
 *
 * Returns:
 *   object: { view (Categories, Forms ...) or undefined, form (its name in the address) or
 *     undefined, editor ('yaml', 'visual' or 'preview') }.
 */
function addressOf(params) {
  const view = tabOfSlug(params.view);
  const rest = [params.item, params.editor].filter(Boolean);
  // the forms view : the form, then the editor ; the other views : the editor
  const form = view === 'Forms' && rest[0] && !EDITORS.includes(rest[0]) ? rest[0] : undefined;
  const editor = (form ? rest[1] : rest[0]) || 'yaml';
  return { view, form, editor: EDITORS.includes(editor) ? editor : 'yaml' };
}
/**
 * The address of a view, of a form in the forms view, and of the editor shown.
 *
 * Args:
 *   tab (string): the view (Categories, Roles, Constants, Forms).
 *   formName (string): the form being edited, in the forms view.
 *   editor (string): the editor shown : 'yaml', 'visual' or 'preview' ; none, the view itself
 *     (it opens on its YAML).
 *
 * Returns:
 *   string: /designer/<view>[/<form>][/<editor>].
 */
function designerPath(tab, formName, editor) {
  let path = `/designer/${slugOf(tab)}`;
  if (tab === 'Forms' && formName) path += `/${slugOf(formName)}`;
  if (EDITORS.includes(editor)) path += `/${editor}`;
  return path;
}
// The address the designer itself last wrote (the address following the view, form and editor
// shown, a form picked in the explorer) until the route watcher has seen it : that address
// changes nothing in the designer, it already shows what it names.
let designerAddress = null;
/**
 * Remembers an address the designer is about to write itself, for the route watcher.
 *
 * Args:
 *   path (string): the address (/designer/forms/<form>[/<editor>]).
 */
function markDesignerAddress(path) {
  designerAddress = path;
}
/**
 * Forgets the address the designer wrote when the router did not go there (a guard said no,
 * another navigation came first) : the next visit of it is the user's, not the designer's.
 *
 * Args:
 *   failure (object|undefined): the router's navigation failure, undefined when it went there.
 */
function clearFailedDesignerAddress(failure) {
  if (failure) designerAddress = null;
}
const startRoute = useRoute();
const currentTab = ref(addressOf(startRoute.params).view || sortedTabs.value[0].name);
const showWarnings = ref(false);
const action = ref(null);
const lock = ref(false);
// the lock read once (or its read failed) : until then the editor's lines as grey placeholders
const lockRead = ref(false);
const lockError = ref('');
const nextAction = ref(false);
const lockInterval = ref(null);
// set by onBeforeUnmount ; onMounted is async and checks it before arming the lock poll
const unmounted = ref(false);
const backups = ref([]);
const backupToRestore = ref(null);
const backupBeforeRestore = ref(false);
const authenticated = ref(false);

// ytt templating : any line starting (after optional whitespace) with '#@' is a ytt
// directive, so the stored config is a TEMPLATE. The test itself now lives on the server
// (GET /api/v2/config/templated) because only the raw stored text still carries the
// directives and this page cannot read it - see loadConfigTemplated.
const configTemplated = ref(false);

const editorTheme = ref(document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'monokai' : 'chrome');
const themeObserver = new MutationObserver(() => {
  editorTheme.value = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'monokai' : 'chrome';
});

// the playbooks, the vars files, the inventories and the workflows : their files
// (AppProjectFiles), driven by the toolbar
const FILE_SECTIONS = { Inventories: 'inventories', Playbooks: 'playbooks', VarsFiles: 'vars', Workflows: 'workflows' };
const projectFiles = ref(null);
// each kind of file is changed only with its own role option (else shown read-only)
const FILE_DESIGN_OPTIONS = {
  playbooks: 'allowPlaybookDesign',
  workflows: 'allowWorkflowDesign',
  inventories: 'allowInventoryDesign',
  vars: 'allowVarsFileDesign',
};
/**
 * Whether the user may change a kind of file in the designer.
 *
 * Args:
 *   kind (string): 'playbooks', 'workflows', 'inventories' or 'vars'.
 *
 * Returns:
 *   boolean: true unless the user's role option for it is off.
 */
function canDesignFiles(kind) {
  const option = FILE_DESIGN_OPTIONS[kind];
  return !option || store.profile?.options?.[option] !== false;
}

// ─── the Push of local content : the shared dialog (AppPushTargetDialog) ────────
// A section's Push on content still local (in no repository yet) asks where : the repositories of
// the section's usage, a New repository with it preset, and Push, which moves the content into the
// one chosen and pushes it (lib/pushTarget.js). The forms with several repositories choose theirs
// in the same dialog.
//
// a new repository needs the repositories (the connections settings, the route's own option) :
// without them the dialog's lists answer 403, so it is neither mounted nor offered ; the user then
// chooses among the repositories there are
const canCreateRepositories = computed(() => mayOpen('/settings/repositories', store.profile?.options));
// a local inventory goes only into a new repository (each IS one inventory) : with the inventories'
// role option and the repositories ; the existing inventories stay open to edit
const canCreateInventories = computed(
  () => canDesignFiles('inventories') && mayOpen('/settings/repositories', store.profile?.options),
);
// the dialog open : { section, title, help, repositories, selected, canCreate, pushAll, usage,
// name (a new repository's name preset), autoPush (pushed once its new repository is cloned),
// push (name) => Promise, pushEvery () => Promise } ; null : closed
const pushTarget = ref(null);
// a new repository's clone, or a push, under way : the dialog waits
const pushTargetBusy = ref(false);
// the repositories' New dialog (Settings > Repositories), its usage preset and not to change here
const repoDialog = ref(null);
const repoDialogSettings = computed(() => {
  const repositories = getSettings(t).repositories;
  const inventories = pushTarget.value?.section === 'Inventories';
  return {
    ...repositories,
    // the inventories' says what it makes : a new inventory (a repository, named as the section)
    ...(inventories ? { label: t('designer.formInventory'), labelPlural: t('designer.inventories') } : {}),
    fields: repositories.fields.map((f) => (f.step === 'usage' ? { ...f, readonly: true } : f)),
  };
});

/**
 * Opens the push dialog.
 *
 * Args:
 *   target (object): what it pushes (pushTarget's shape, without the defaults).
 */
function openPushTarget(target) {
  pushTarget.value = {
    title: t('designer.pushTarget.title'),
    help: '',
    repositories: [],
    selected: '',
    canCreate: false,
    pushAll: false,
    autoPush: false,
    name: '',
    ...target,
  };
}

/**
 * Pushes into the repository chosen in the dialog : the section's own push, the dialog closed once
 * it is done (it stays open, its choice kept, when it failed).
 *
 * Args:
 *   name (string): the repository.
 */
async function onPushTarget(name) {
  const target = pushTarget.value;
  if (!target || !name) return;
  pushTargetBusy.value = true;
  try {
    const done = await target.push(name);
    if (done !== false && pushTarget.value === target) pushTarget.value = null;
  } finally {
    pushTargetBusy.value = false;
  }
}

/** The forms' Push all, from the dialog. */
async function onPushTargetAll() {
  const target = pushTarget.value;
  if (!target?.pushEvery) return;
  pushTarget.value = null;
  await target.pushEvery();
}

/** The dialog's New repository : the repositories' New dialog, the section's usage preset. */
function onPushTargetNew() {
  const target = pushTarget.value;
  if (!target || !canCreateRepositories.value) return;
  repoDialog.value?.newItem({ [target.usage]: true, ...(target.name ? { name: target.name } : {}) });
}

/**
 * The new repository is created : once cloned, it is chosen in the dialog (a local inventory is
 * pushed into it at once : the repository is that inventory) ; a clone that failed is said.
 *
 * Args:
 *   name (string): the repository's name.
 */
async function onRepoCreated(name) {
  const target = pushTarget.value;
  pushTargetBusy.value = true;
  try {
    for (let i = 0; i < 60; i++) {
      let status;
      try {
        status = (await axios.get(`/api/v2/repository/${encodeURIComponent(name)}`)).data?.status;
      } catch {
        status = null;
      }
      if (status === 'success') {
        // the dialog closed meanwhile : nothing more to do
        if (!target || pushTarget.value !== target) return;
        target.repositories = [...new Set([...target.repositories, name])];
        target.selected = name;
        if (target.autoPush) {
          pushTargetBusy.value = false;
          await onPushTarget(name);
        }
        return;
      }
      if (status === 'failed') {
        // the content stays local
        toast.error(t('designer.pushTarget.cloneFailed', { name }));
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    pushTargetBusy.value = false;
  }
}

/**
 * The Push of a files section's local content : a local inventory (into a new repository, named
 * after it), a local playbook, vars file or workflow file (into a repository of the section's
 * usage, the playbooks and the vars files all with it).
 */
function pushLocalFiles() {
  const f = projectFiles.value;
  const section = currentTab.value;
  if (!f) return;
  if (f.dirty) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  const inventory = f.localInventory;
  const helps = {
    Inventories: 'designer.pushTarget.helpInventory',
    Playbooks: 'designer.pushTarget.helpFolder',
    VarsFiles: 'designer.pushTarget.helpFolder',
    Workflows: 'designer.pushTarget.helpFile',
  };
  const repositories = pushTargetChoices(section, {
    formsRepos: formsRepos.value,
    listingRepositories: f.repositories,
  });
  openPushTarget({
    section,
    usage: SECTION_USAGE[section],
    help: t(helps[section]),
    repositories,
    selected: repositories[0] || '',
    canCreate: section === 'Inventories' ? canCreateInventories.value : canCreateRepositories.value,
    name: inventory || '',
    autoPush: !!inventory,
    push: (name) => (inventory ? f.adoptInto(inventory, name) : f.adoptFile(f.localFile, name)),
  });
}

const activeEditor = ref(null);
function onEditorInit(editor) {
  activeEditor.value = editor;
}
function editorUndo() {
  activeEditor.value?.undo();
}
function editorRedo() {
  activeEditor.value?.redo();
}
function editorFind() {
  activeEditor.value?.execCommand('replace');
}
function editorCut() {
  if (!activeEditor.value) return;
  const text = activeEditor.value.getSelectedText();
  if (text) {
    // removed once it is really on the clipboard : a refused copy no longer loses the text
    const editor = activeEditor.value;
    const range = editor.getSelectionRange();
    Helpers.copyToClipboard(text)
      .then(() => editor.session.remove(range))
      .catch(() => {});
  }
}
function editorCopy() {
  if (!activeEditor.value) return;
  const text = activeEditor.value.getSelectedText();
  if (text) Helpers.copyToClipboard(text).catch(() => {});
}
async function editorPaste() {
  if (!activeEditor.value) return;
  // the browser may refuse to read the clipboard (permission denied, not a secure page, an
  // older Firefox without the API) : say so, rather than an unhandled rejection and a button
  // that silently does nothing - Ctrl+V in the editor still works there
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    toast.warning(t('designer.pasteNotAllowed'));
    return;
  }
  if (text) activeEditor.value.insert(text);
}
function editorFormat() {
  const fmt = (val) => {
    try {
      return YAML.stringify(YAML.parse(val));
    } catch {
      return null;
    }
  };
  if (currentTab.value === 'Categories') {
    const r = fmt(categoriesEdit.value);
    if (r) categoriesEdit.value = r;
  } else if (currentTab.value === 'Constants') {
    const r = fmt(constantsEdit.value);
    if (r) constantsEdit.value = r;
  } else if (currentTab.value === 'Forms' && currentForm.value) {
    const r = fmt(forms.value[currentForm.value]);
    if (r) forms.value[currentForm.value] = r;
  } else if (FILE_SECTIONS[currentTab.value] && projectFiles.value?.selected) {
    // a playbook, a vars file, an inventory's : its YAML laid out the same way
    const r = fmt(projectFiles.value.getText());
    if (r) projectFiles.value.setText(r);
  }
}

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const treeWidthPct = ref(EXPLORER_WIDTH.start);
function startResize(e) {
  e.preventDefault();
  const layout = e.target.closest('.designer-layout');
  if (!layout) return;
  const startX = e.clientX;
  const layoutRect = layout.getBoundingClientRect();
  const startPct = treeWidthPct.value;
  function onMove(ev) {
    const dx = ev.clientX - startX;
    treeWidthPct.value = explorerWidthAfterDrag(startPct, dx, layoutRect.width);
    layout.style.gridTemplateColumns = `1fr 1rem ${treeWidthPct.value}%`;
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

const isValid = computed(() => {
  return warnings.value.length == 0;
});

// change detection : the designer is "dirty" when the parsed content differs
// from the last saved/loaded baseline. Comparing the PARSED content (not the
// raw text) is robust to whitespace/newline noise from the editor and matches
// what a save persists, so reverting an edit (eg type a char then erase it)
// clears the dirty state. The ace editor live-syncs its v-model on every edit,
// so this computed re-evaluates as you type.
const dirtyBaseline = ref(null);
function contentSnapshot() {
  // h : the file of each category and constant, so moving one to another file is a change
  // t : the text of each file saved whole, so a comment typed in it is a change
  return JSON.stringify({
    c: categoriesObj.value,
    r: rolesObj.value,
    k: constantsObj.value,
    f: formsObj.value,
    h: keyHomes(),
    t: keyFileTexts(),
  });
}

/**
 * What the configuration's save (POST /api/v2/config) writes : the forms, and the categories and
 * the constants that have no files saved whole. A change only to such files saves them alone.
 *
 * Returns:
 *   string: its snapshot (JSON).
 */
function combinedSnapshot() {
  return JSON.stringify({
    c: keyRaw.value.categories ? null : categoriesObj.value,
    r: rolesObj.value,
    k: keyRaw.value.constants ? null : constantsObj.value,
    f: formsObj.value,
    h: savedHomes() || null,
  });
}
// the combined snapshot of the baseline (captureBaseline)
const combinedBaseline = ref(null);
const baselineRaw = ref({
  categories: '',
  roles: '',
  constants: '',
  forms: {},
  keyBuffers: { categories: {}, constants: {} },
});
// The baseline as the buffers are RIGHT NOW. Split from applying it so a save can take
// the snapshot before it awaits - see saveForms.
function captureBaseline() {
  return {
    snapshot: contentSnapshot(),
    combined: combinedSnapshot(),
    raw: {
      categories: categories.value,
      roles: roles.value,
      constants: constants.value,
      forms: { ...forms.value },
      keyBuffers: { categories: { ...keyBuffers.value.categories }, constants: { ...keyBuffers.value.constants } },
    },
  };
}
function applyBaseline(b) {
  dirtyBaseline.value = b.snapshot;
  combinedBaseline.value = b.combined;
  baselineRaw.value = b.raw;
}
function setDirtyBaseline() {
  applyBaseline(captureBaseline());
}
const isDirty = computed(() => dirtyBaseline.value !== null && contentSnapshot() !== dirtyBaseline.value);

// PARSED content, the same comparison isDirty uses.
//
// This compared the raw text, so the two disagreed: pressing Enter at the end of a form,
// reindenting a block or typing a `# comment` changed forms[id] and painted the tree
// entry blue and italic ("unsaved"), while isDirty - which parses - stayed false, so
// Save, Diff and Revert were all disabled and neither the reload guard nor the route
// guard warned. The UI claimed an unsaved change and offered no way to act on it, then
// dropped it without a prompt.
//
// Parsed is the honest side: assembleForms() serializes the PARSED objects, so a
// whitespace or comment-only edit can never reach the server anyway - marking it unsaved
// promises something the save path cannot deliver.
function parsedForm(raw) {
  if (raw === undefined) return undefined;
  try {
    return JSON.stringify(YAML.parse(raw));
  } catch {
    // unparsable: fall back to the text
    return raw;
  }
}
function isFormDirty(id) {
  if (!baselineRaw.value.forms[id] && forms.value[id]) return true;
  if (!forms.value[id]) return false;
  return parsedForm(forms.value[id]) !== parsedForm(baselineRaw.value.forms[id]);
}

function editorRevert() {
  if (KEY_SECTIONS[currentTab.value] && keySplit(KEY_SECTIONS[currentTab.value])) {
    // its files as they were : the open one again when it is still there
    const key = KEY_SECTIONS[currentTab.value];
    keyBuffers.value[key] = { ...baselineRaw.value.keyBuffers[key] };
    if (!(keySelected.value[key] in keyBuffers.value[key]))
      keySelected.value[key] = Object.keys(keyBuffers.value[key]).sort()[0] || '';
  } else if (currentTab.value === 'Categories') {
    categories.value = baselineRaw.value.categories;
  } else if (currentTab.value === 'Constants') {
    constants.value = baselineRaw.value.constants;
  } else if (currentTab.value === 'Forms' && currentForm.value) {
    if (baselineRaw.value.forms[currentForm.value] !== undefined) {
      forms.value[currentForm.value] = baselineRaw.value.forms[currentForm.value];
    }
  }
}

const showDiffModal = ref(false);
const diffSaved = ref('');
const diffCurrent = ref('');

// Read-modify-write the currently selected form through the yaml document API,
// so comments and formatting survive an edit made in one of the modals (a plain
// parse + stringify strips every comment the author typed). Same contract as
// the raw section helpers : a buffer that can't be parsed as a mapping aborts
// with a warning instead of being silently replaced. A list or a map the edit
// changes or creates is written one item per line (lib/yamlBlock.js).
function editCurrentFormDoc(mutate) {
  if (!currentForm.value || !forms.value[currentForm.value]) return false;
  try {
    const doc = YAML.parseDocument(forms.value[currentForm.value]);
    if (doc.errors.length > 0) throw new Error(doc.errors[0].message);
    if (!YAML.isMap(doc.contents)) throw new Error('form is not a mapping');
    mutate(doc);
    forms.value[currentForm.value] = yamlText(doc);
    return true;
  } catch {
    toast.error(t('designer.badYamlUpdate'));
    return false;
  }
}

// Set or remove a key on a yaml map/document node, keeping the position (and
// any trailing comment) of a key that is already there. The map, changed, is
// written one key per line.
function setDocValue(node, key, value) {
  const map = YAML.isDocument(node) ? node.contents : node;
  if (value === undefined) dropKey(map, key);
  else putKey(map, key, value);
}

// Same, but a value that did not change is left alone : node.set() REPLACES the
// value node, which drops its quoting style and any comment written next to it.
// Used by the editors that rewrite every property of a node they reuse, so an
// apply without edits is a real no-op.
function setDocValueIfChanged(node, key, value) {
  if (node.get(key) === value) return;
  setDocValue(node, key, value);
}

// A comment written between a key and the first '-' of its sequence belongs to
// the SEQUENCE, not to the first item (yaml puts it in seq.commentBefore). Any
// editor that rebuilds the item list would leave it pinned to the top, where it
// then documents whatever item ends up first (or survives the deletion of the
// item it described). Moving it onto the first item keeps it with that item :
// it travels along on a reorder and disappears with a delete.
function hoistSeqComment(seq) {
  if (!YAML.isSeq(seq) || !seq.commentBefore) return;
  const first = seq.items[0];
  if (!first || typeof first !== 'object') return;
  first.commentBefore = first.commentBefore ? `${seq.commentBefore}\n${first.commentBefore}` : seq.commentBefore;
  seq.commentBefore = null;
}

// A subform can only hold a small subset of the form properties (see the
// 'subform' branch of server/schema/form_schema.json) : icon/image/tileClass/
// categories/roles/order are all forbidden, so the modals that write them are
// disabled for a subform instead of producing an unsaveable config.
const currentFormIsSubform = computed(() => {
  if (currentTab.value !== 'Forms' || !currentForm.value) return false;
  try {
    return YAML.parse(forms.value[currentForm.value])?.type === 'subform';
  } catch {
    return false;
  }
});

// Icon picker
const showIconPicker = ref(false);
const iconSearch = ref('');
const iconColorOptions = computed(() => [
  { value: '', label: t('designer.colorDefault') },
  { value: 'primary', label: t('designer.colorPrimary') },
  { value: 'secondary', label: t('designer.colorSecondary') },
  { value: 'success', label: t('designer.colorSuccess') },
  { value: 'danger', label: t('designer.colorDanger') },
  { value: 'warning', label: t('designer.colorWarning') },
  { value: 'info', label: t('designer.colorInfo') },
  { value: 'dark', label: t('designer.colorDark') },
  { value: 'white', label: t('designer.colorWhite') },
]);

const iconSizeOptions = computed(() => [
  { value: '', label: t('designer.sizeDefault') },
  { value: 'xs', label: 'XS' },
  { value: 'sm', label: 'SM' },
  { value: 'lg', label: 'LG' },
  { value: '2x', label: '2x' },
  { value: '3x', label: '3x' },
  { value: '5x', label: '5x' },
  { value: '7x', label: '7x' },
  { value: '10x', label: '10x' },
]);

const overlayPositionOptions = computed(() => [
  { value: 'top-left', label: t('designer.posTopLeft') },
  { value: 'top-right', label: t('designer.posTopRight') },
  { value: 'bottom-left', label: t('designer.posBottomLeft') },
  { value: 'bottom-right', label: t('designer.posBottomRight') },
]);

const iconForm = ref({
  icon: '',
  iconColor: '',
  iconSize: '',
  overlayIcon: '',
  overlayIconColor: 'success',
  overlayIconCircle: true,
  overlayIconText: '',
  overlayIconTextPosition: 'bottom-left',
  overlayIconTextColor: 'success',
});

const iconSections = ref({ icons: true, style: false, overlay: false });

const filteredIcons = computed(() => {
  if (!iconSearch.value) return availableIcons;
  const q = iconSearch.value.toLowerCase();
  return availableIcons.filter((i) => i.includes(q));
});

function openIconPicker() {
  if (currentTab.value !== 'Forms' || !currentForm.value) {
    toast.warning(t('designer.selectFormFirst'));
    return;
  }
  if (currentFormIsSubform.value) {
    toast.warning(t('designer.notForSubforms'));
    return;
  }
  try {
    const parsed = YAML.parse(forms.value[currentForm.value]);
    iconForm.value = {
      icon: parsed.icon || '',
      iconColor: parsed.iconColor || '',
      iconSize: parsed.iconSize || '',
      overlayIcon: parsed.overlayIcon || '',
      overlayIconColor: parsed.overlayIconColor || 'success',
      overlayIconCircle: parsed.overlayIconCircle !== false,
      overlayIconText: parsed.overlayIconText || '',
      overlayIconTextPosition: parsed.overlayIconTextPosition || 'bottom-left',
      overlayIconTextColor: parsed.overlayIconTextColor || 'success',
    };
  } catch {
    /* defaults are fine */
  }
  iconSearch.value = '';
  showIconPicker.value = true;
}

function pickIcon(iconName) {
  iconForm.value.icon = iconName;
}

function applyIconForm() {
  editCurrentFormDoc((doc) => {
    const props = [
      'icon',
      'iconColor',
      'iconSize',
      'overlayIcon',
      'overlayIconColor',
      'overlayIconCircle',
      'overlayIconText',
      'overlayIconTextPosition',
      'overlayIconTextColor',
    ];
    const defaults = {
      overlayIconColor: 'success',
      overlayIconCircle: true,
      overlayIconTextPosition: 'bottom-left',
      overlayIconTextColor: 'success',
    };
    for (const p of props) {
      const v = iconForm.value[p];
      if (v === '' || v === undefined || v === null) {
        setDocValue(doc, p, undefined);
      } else if (p === 'overlayIconCircle') {
        setDocValue(doc, p, v === true ? undefined : v);
      } else if (defaults[p] && v === defaults[p] && !doc.get('overlayIcon') && !doc.get('overlayIconText')) {
        setDocValue(doc, p, undefined);
      } else {
        setDocValueIfChanged(doc, p, v);
      }
    }
    if (!doc.get('overlayIcon') && !doc.get('overlayIconText')) {
      setDocValue(doc, 'overlayIconColor', undefined);
      setDocValue(doc, 'overlayIconCircle', undefined);
      setDocValue(doc, 'overlayIconTransform', undefined);
      setDocValue(doc, 'overlayIconTextPosition', undefined);
      setDocValue(doc, 'overlayIconTextColor', undefined);
    }
  });
  showIconPicker.value = false;
}

// Add category
const showAddCategory = ref(false);
const newCatName = ref('');
const newCatIcon = ref('bars');
const newCatParent = ref('');
const catIconSearch = ref('');

const filteredCatIcons = computed(() => {
  if (!catIconSearch.value) return availableIcons;
  const q = catIconSearch.value.toLowerCase();
  return availableIcons.filter((i) => i.includes(q));
});

function flattenCatNames(cats, prefix) {
  const result = [];
  for (const c of cats) {
    if (!c || !c.name) continue;
    const path = prefix ? prefix + '/' + c.name : c.name;
    result.push({ label: path, value: path });
    if (c.items && c.items.length > 0) {
      result.push(...flattenCatNames(c.items, path));
    }
  }
  return result;
}

const parentCatOptions = computed(() => {
  const cats = parseSeqYaml(categories.value);
  if (!cats) return [];
  return [{ label: t('designer.topLevel'), value: '' }, ...flattenCatNames(cats, '')];
});

function openAddCategory() {
  newCatName.value = '';
  newCatIcon.value = 'bars';
  newCatParent.value = '';
  catIconSearch.value = '';
  showAddCategory.value = true;
}

function findCatByPath(cats, path) {
  const parts = path.split('/');
  let current = cats;
  let target = null;
  for (const part of parts) {
    target = current.find((c) => c && c.name === part);
    if (!target) return null;
    current = target.items || [];
  }
  return target;
}

function doAddCategory() {
  const name = newCatName.value.trim();
  if (!name) {
    toast.warning(t('designer.categoryNameRequired'));
    return;
  }
  const icon = newCatIcon.value || 'bars';
  const cats = parseSeqYaml(categories.value);
  if (cats === null) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  if (newCatParent.value) {
    const parent = findCatByPath(cats, newCatParent.value);
    if (!parent) {
      toast.error(t('designer.badYamlUpdate'));
      return;
    }
    const siblings = parent.items || [];
    if (siblings.some((c) => c && c.name === name)) {
      toast.warning(t('designer.categoryExists'));
      return;
    }
    if (!parent.items) parent.items = [];
    parent.items.push({ name, icon });
    categories.value = YAML.stringify(cats);
  } else {
    if (cats.some((c) => c && c.name === name)) {
      toast.warning(t('designer.categoryExists'));
      return;
    }
    categories.value = appendToSeqYaml(categories.value, { name, icon });
  }
  showAddCategory.value = false;
}

// Edit categories
const showEditCategories = ref(false);
const editCats = ref([]);
const editCatIconIdx = ref(null);
const editCatIconSearch = ref('');

const filteredEditCatIcons = computed(() => {
  if (!editCatIconSearch.value) return availableIcons;
  const q = editCatIconSearch.value.toLowerCase();
  return availableIcons.filter((i) => i.includes(q));
});

// `_path` is the index path of the yaml node the row was cloned from, so the
// apply can write back into that very node (and keep its comments) even after
// the name was changed or the row was dragged to another position.
function cloneCats(cats, path = []) {
  return cats.map((c, i) => {
    const clone = { name: c.name || '', icon: c.icon || 'bars', _path: [...path, i] };
    if (c.items && c.items.length > 0) clone.items = cloneCats(c.items, [...path, i, 'items']);
    return clone;
  });
}

const flatEditCats = computed(() => flattenCategories(editCats.value));

// Reorganizing the tree : nesting could be built but never changed, so moving a
// category under another one meant deleting it and typing the subtree back.
// The icon picker is keyed on a FLAT index, which every one of these shifts -
// it would end up writing into a different category (same reason as
// editCatRemove).
function editCatMove(op, cat) {
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  op(editCats.value, cat);
}

// Paths that the edit has moved or renamed away. A form points at a category by
// path, so those forms stop appearing under it - said out loud rather than
// refused, because reorganizing on purpose is the normal case.
const editCatMovedPaths = computed(() => {
  let before;
  try {
    before = YAML.parse(categories.value) || [];
  } catch {
    before = [];
  }
  if (!Array.isArray(before)) before = [];
  return movedCategoryPaths(before, editCats.value);
});

// base_schema.json pins one entry : `categories` must CONTAIN exactly
// {name: Default, icon: bars}. Renaming that row, restyling it, deleting it or
// giving it subcategories makes EVERY save fail on a raw schema error, so the
// row is locked here the same way the settings categories page locks it
// (config/categories.js, isDefaultCategory - which the move rules also apply).
function isDefaultEditCat(cat, depth) {
  return isDefaultCategory(cat, depth);
}

function openEditCategories() {
  // an alias can't be written back (see catsHaveAlias) : refuse before the
  // modal shows the resolved content as if it were editable
  const doc = parseDocOrNull(categories.value);
  if (doc && catsHaveAlias(doc.contents)) {
    toast.warning(t('designer.aliasNotSupported'));
    return;
  }
  let cats = [];
  if (categories.value) {
    try {
      cats = YAML.parse(categories.value) || [];
    } catch {
      cats = [];
    }
  }
  if (!Array.isArray(cats)) cats = [];
  editCats.value = cloneCats(cats);
  editCatIconIdx.value = null;
  editCatIconSearch.value = '';
  showEditCategories.value = true;
}

function editCatPickIcon(flatIdx) {
  const row = flatEditCats.value[flatIdx];
  // the icon of the Default category is part of what the schema pins
  if (row && isDefaultEditCat(row.cat, row.depth)) return;
  editCatIconIdx.value = editCatIconIdx.value === flatIdx ? null : flatIdx;
  editCatIconSearch.value = '';
}

function editCatSelectIcon(flatIdx, icon) {
  flatEditCats.value[flatIdx].cat.icon = icon;
  editCatIconIdx.value = null;
}

function editCatAddSub(cat) {
  // the flat indices shift as soon as a row is inserted, so an open icon picker
  // would end up writing into another category (same reason as editCatRemove)
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  if (!cat.items) cat.items = [];
  cat.items.push({ name: '', icon: 'bars' });
}

function editCatRemove(cat) {
  if (editCatIconIdx.value !== null) editCatIconIdx.value = null;
  function removeFrom(list) {
    const idx = list.indexOf(cat);
    if (idx >= 0) {
      list.splice(idx, 1);
      return true;
    }
    for (const item of list) {
      if (item.items && removeFrom(item.items)) return true;
    }
    return false;
  }
  removeFrom(editCats.value);
}

// An Alias ('- *catA', 'items: *subs') is neither a Map nor a Seq, so the
// rebuild below cannot address it : it would create a brand new node from the
// few properties the modal shows, dropping everything else the anchor carries
// and expanding the alias. Refuse the edit instead.
function catsHaveAlias(node) {
  if (YAML.isAlias(node)) return true;
  if (!YAML.isSeq(node)) return false;
  for (const item of node.items) {
    if (YAML.isAlias(item)) return true;
    if (YAML.isMap(item) && catsHaveAlias(item.get('items'))) return true;
  }
  return false;
}

// Rebuild the category sequence on top of the nodes it was cloned from, so the
// comments of the entries that were not touched survive the edit.
function buildCleanCatNodes(doc, cats) {
  const nodes = [];
  for (const c of cats) {
    const name = (c.name || '').trim();
    if (!name) continue;
    let node = Array.isArray(c._path) ? doc.getIn(c._path) : null;
    if (YAML.isMap(node)) {
      setDocValueIfChanged(node, 'name', name);
      setDocValueIfChanged(node, 'icon', c.icon);
    } else {
      node = doc.createNode({ name, icon: c.icon });
    }
    const children = c.items && c.items.length > 0 ? buildCleanCatNodes(doc, c.items) : [];
    if (children.length > 0) {
      const sub = node.get('items');
      if (YAML.isSeq(sub)) {
        hoistSeqComment(sub);
        sub.items = children;
        toBlock(sub);
      } else putKey(node, 'items', doc.createNode(children));
    } else {
      dropKey(node, 'items');
    }
    nodes.push(node);
  }
  return nodes;
}

function applyEditCategories() {
  const doc = parseDocOrNull(categories.value);
  if (!doc) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }
  // the buffer could have changed since the modal opened : an alias must never
  // reach the rebuild
  if (catsHaveAlias(doc.contents)) {
    toast.warning(t('designer.aliasNotSupported'));
    return;
  }
  hoistSeqComment(doc.contents);
  const nodes = buildCleanCatNodes(doc, editCats.value);
  if (YAML.isSeq(doc.contents)) toBlock(doc.contents).items = nodes;
  else doc.contents = doc.createNode(nodes);
  categories.value = yamlText(doc);
  showEditCategories.value = false;
}

// Parse a raw yaml sequence: [] when empty, null when unparsable or not a
// sequence (callers must abort then instead of silently wiping the section).
function parseSeqYaml(raw) {
  if (!raw || !raw.trim()) return [];
  try {
    const v = YAML.parse(raw);
    if (v === null || v === undefined) return [];
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// Parse a raw section as a yaml document (the node tree, comments included).
// null when it can't be parsed, so callers abort instead of replacing content.
function parseDocOrNull(raw) {
  try {
    const doc = YAML.parseDocument(raw || '');
    return doc.errors.length > 0 ? null : doc;
  } catch {
    return null;
  }
}

// Append one item to a raw yaml sequence, preserving comments/formatting of
// the existing content via the document API (a plain parse+stringify would
// strip in-session hand-typed comments).
function appendToSeqYaml(raw, item) {
  if (!raw || !raw.trim()) return YAML.stringify([item]);
  const doc = YAML.parseDocument(raw);
  toBlock(doc.contents).add(doc.createNode(item));
  return yamlText(doc);
}

// the edit modals only make sense when the raw yaml actually holds content ;
// (categoriesObj/rolesObj/constantsObj can't be used here : they inject
// defaults for an empty editor). Bad yaml also disables : the raw editor is
// the recovery tool then.
function parsedOrNull(raw) {
  if (!raw || !raw.trim()) return null;
  try {
    return YAML.parse(raw);
  } catch {
    return null;
  }
}
// the Add modals can only append to a parsable section (empty is fine) ;
// bad yaml disables Add so the modal can never wipe hand-edited content
const canAddCategories = computed(() => parseSeqYaml(categories.value) !== null);
const canAddConstants = computed(() => parseConstantsYaml() !== null);

const hasEditableCategories = computed(() => {
  const v = parsedOrNull(categories.value);
  return Array.isArray(v) && v.length > 0;
});
const hasEditableConstants = computed(() => {
  const v = parsedOrNull(constants.value);
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
});

// Constants : add / edit modals that read-modify-write the raw `constants` YAML
// string (a free-form key -> value object). Values round-trip through the same
// display/coerce rules as the admin constants page: objects/arrays show as
// JSON, unchanged values are preserved verbatim, edited/new values are coerced.

// {} when empty, null when unparsable or not a map (callers must abort then
// instead of silently wiping the section).
function parseConstantsYaml() {
  if (!constants.value || !constants.value.trim()) return {};
  try {
    const v = YAML.parse(constants.value);
    if (v === null || v === undefined) return {};
    return typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// Add constant
const showAddConstant = ref(false);
const newConstKey = ref('');
const newConstValue = ref('');
const newConstParent = ref('');

// The parent picker must NOT identify a constant by a dotted path : a key can
// itself contain a dot ('app.url'), and splitting that path apart invents a
// nested map instead of finding the parent the user picked. Each option
// therefore holds a direct reference to the map that owns it (the same row
// reference approach the settings constants page uses), and the select only
// carries its index. Both are captured when the modal opens, so the reference
// and the object the apply writes into are the same tree.
const addConstRoot = ref(null);
const addConstParents = ref([]);

function collectConstantParents(obj, prefix, result) {
  for (const [k, v] of Object.entries(obj)) {
    const label = prefix ? `${prefix}.${k}` : k;
    result.push({ label, owner: obj, key: k });
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      collectConstantParents(v, label, result);
    }
  }
  return result;
}

const hasAnyConstants = computed(() => {
  const obj = parseConstantsYaml();
  return obj && Object.keys(obj).length > 0;
});

// Forms reference a constant as $(path); nested ones use a dotted path, which the
// server resolves with Helpers.findExtravar (svm.lif.ip => data.svm.lif.ip). Only
// leaves are offered : inserting a reference to a whole map is never what a field
// wants.
function collectConstantLeaves(obj, prefix, result) {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      collectConstantLeaves(v, path, result);
    } else {
      result.push({ path, value: v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '') });
    }
  }
  return result;
}
const insertableConstants = computed(() => {
  const obj = parseConstantsYaml();
  return obj ? collectConstantLeaves(obj, '', []) : [];
});
const showInsertConstant = ref(false);

function openInsertConstant() {
  showInsertConstant.value = true;
}
function insertConstant(path) {
  showInsertConstant.value = false;
  const editor = activeEditor.value;
  if (!editor) return;
  editor.insert(`$(${path})`);
  editor.focus();
}
// creating one is the same flow the Constants tab uses : it edits the constants
// section, not the current form, so it works from here unchanged.
function newConstantFromInsert() {
  showInsertConstant.value = false;
  openAddConstant();
}

function openAddConstant() {
  newConstKey.value = '';
  newConstValue.value = '';
  newConstParent.value = '';
  const obj = parseConstantsYaml();
  addConstRoot.value = obj;
  addConstParents.value = obj ? collectConstantParents(obj, '', []) : [];
  showAddConstant.value = true;
}

function doAddConstant() {
  const key = newConstKey.value.trim();
  if (!key) {
    toast.warning(t('designer.constantKeyRequired'));
    return;
  }
  const root = addConstRoot.value;
  if (!root) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  // a list or a map that cannot be parsed would be stored as its own yaml source
  // text, so `$(KEY)` would hand a form a string that merely looks like a list
  const valueError = constantValueError(newConstValue.value);
  if (valueError) {
    toast.warning(t('designer.constantValueInvalid', { key, error: valueError }));
    return;
  }

  const value = coerceConstantValue(newConstValue.value);
  const parent = newConstParent.value === '' ? null : addConstParents.value[Number(newConstParent.value)];
  if (newConstParent.value !== '' && !parent) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  let target = root;
  let dropped = '';
  if (parent) {
    const existing = parent.owner[parent.key];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      // a constant holds either a value or subkeys : the parent becomes a map, so
      // tell the user its value goes away instead of dropping it silently
      if (existing !== undefined && existing !== null) dropped = parent.label;
      target = {};
      parent.owner[parent.key] = target;
    } else {
      target = existing;
    }
  }
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    toast.warning(t('designer.constantExists'));
    return;
  }
  target[key] = value;

  constants.value = YAML.stringify(root);
  if (dropped) toast.warning(t('designer.constantParentValueDropped', { key: dropped }));
  showAddConstant.value = false;
}

// Edit constants
const showEditConstants = ref(false);
const editConsts = ref([]);

// stable identity per row : the flat list is re-derived on every change, so an
// index key would make vue reuse an input for another row when one is inserted
// or removed
let editConstUid = 0;
function stampConstUids(rows) {
  for (const row of rows) {
    row._uid = ++editConstUid;
    if (row.children) stampConstUids(row.children);
  }
  return rows;
}

function openEditConstants() {
  editConsts.value = stampConstUids(constantsToArray(parseConstantsYaml() || {}));
  showEditConstants.value = true;
}

const flatEditConsts = computed(() => flattenConstants(editConsts.value));

function editConstAddSub(row) {
  if (!row.children) row.children = [];
  // a constant holds either a value or subkeys : the tree is serialized
  // children-first, so a value left on a row that just gained subkeys would be
  // dropped on apply. Clear it so the table shows what will actually persist.
  row.value = '';
  row.children.push({ _uid: ++editConstUid, key: '', value: '', children: [] });
}

function editConstRemove(target, list) {
  if (!list) list = editConsts.value;
  const idx = list.indexOf(target);
  if (idx !== -1) {
    list.splice(idx, 1);
    return true;
  }
  for (const item of list) {
    if (item.children && editConstRemove(target, item.children)) return true;
  }
  return false;
}

function validateConstKeys(arr) {
  const keys = arr.map((c) => c.key.trim());
  if (keys.some((k) => !k)) return false;
  if (new Set(keys).size !== keys.length) return 'duplicate';
  for (const row of arr) {
    if (row.children && row.children.length > 0) {
      const sub = validateConstKeys(row.children);
      if (sub !== true) return sub;
    }
  }
  return true;
}

function trimConstKeys(arr) {
  return arr.map((r) => ({
    ...r,
    key: r.key.trim(),
    children: r.children ? trimConstKeys(r.children) : [],
  }));
}

// The first row whose value is meant to be a list or a map but cannot be parsed.
// Stored as-is it would be its own yaml SOURCE, which reads back as a string.
function findInvalidConstValue(arr) {
  for (const row of arr) {
    if (!(row.children && row.children.length > 0)) {
      const error = constantValueError(row.value);
      if (error) return { key: (row.key || '').trim(), error };
    }
    if (row.children && row.children.length > 0) {
      const invalid = findInvalidConstValue(row.children);
      if (invalid) return invalid;
    }
  }
  return null;
}

function applyEditConstants() {
  const valid = validateConstKeys(editConsts.value);
  if (valid === false) {
    toast.warning(t('designer.constantKeyRequired'));
    return;
  }
  if (valid === 'duplicate') {
    toast.warning(t('designer.constantExists'));
    return;
  }
  const invalid = findInvalidConstValue(editConsts.value);
  if (invalid) {
    toast.warning(t('designer.constantValueInvalid', invalid));
    return;
  }
  constants.value = YAML.stringify(arrayToConstants(trimConstKeys(editConsts.value)));
  showEditConstants.value = false;
}

// Tile background picker
const showTilePicker = ref(false);
const tileOptions = computed(() => [
  // 'none' is what makes a background removable again : without it a tileClass
  // could be set but never cleared from the ui
  { label: t('designer.tileNone'), value: '', color: 'transparent' },
  { label: t('designer.tileBlue'), value: 'bg-primary-subtle', color: '#cfe2ff' },
  { label: t('designer.tileGreen'), value: 'bg-success-subtle', color: '#d1e7dd' },
  { label: t('designer.tileRed'), value: 'bg-danger-subtle', color: '#f8d7da' },
  { label: t('designer.tileYellow'), value: 'bg-warning-subtle', color: '#fff3cd' },
  { label: t('designer.tileCyan'), value: 'bg-info-subtle', color: '#cff4fc' },
  { label: t('designer.tileGray'), value: 'bg-secondary-subtle', color: '#e2e3e5' },
  { label: t('designer.tileLight'), value: 'bg-light-subtle', color: '#fcfcfd' },
  { label: t('designer.tileDark'), value: 'bg-dark-subtle', color: '#ced4da' },
  { label: t('designer.tilePrimary'), value: 'bg-primary', color: '#0d6efd' },
  { label: t('designer.tileSuccess'), value: 'bg-success', color: '#198754' },
  { label: t('designer.tileDanger'), value: 'bg-danger', color: '#dc3545' },
  { label: t('designer.tileWarning'), value: 'bg-warning', color: '#ffc107' },
  { label: t('designer.tileInfo'), value: 'bg-info', color: '#0dcaf0' },
  { label: t('designer.tileInfoLight'), value: 'has-background-info-light', color: '#d0ecf5' },
]);

const currentFormTile = computed(() => {
  if (!currentForm.value || !forms.value[currentForm.value]) return null;
  try {
    return YAML.parse(forms.value[currentForm.value])?.tileClass || null;
  } catch {
    return null;
  }
});

const selectedTile = ref('');

function openTilePicker() {
  if (currentTab.value !== 'Forms' || !currentForm.value) {
    toast.warning(t('designer.selectFormFirst'));
    return;
  }
  if (currentFormIsSubform.value) {
    toast.warning(t('designer.notForSubforms'));
    return;
  }
  selectedTile.value = currentFormTile.value || '';
  showTilePicker.value = true;
}

function applyTile() {
  editCurrentFormDoc((doc) => {
    setDocValue(doc, 'tileClass', selectedTile.value || undefined);
  });
  showTilePicker.value = false;
}

// Image picker
const showImagePicker = ref(false);
const imageUrl = ref('');

function openImagePicker() {
  if (currentTab.value !== 'Forms' || !currentForm.value) {
    toast.warning(t('designer.selectFormFirst'));
    return;
  }
  if (currentFormIsSubform.value) {
    toast.warning(t('designer.notForSubforms'));
    return;
  }
  try {
    imageUrl.value = YAML.parse(forms.value[currentForm.value])?.image || '';
  } catch {
    imageUrl.value = '';
  }
  showImagePicker.value = true;
}

function applyImage() {
  editCurrentFormDoc((doc) => {
    setDocValue(doc, 'image', imageUrl.value.trim() || undefined);
  });
  showImagePicker.value = false;
}

// Categories picker
const showCatPicker = ref(false);
const selectedCats = ref([]);

function openCatPicker() {
  if (currentTab.value !== 'Forms' || !currentForm.value) {
    toast.warning(t('designer.selectFormFirst'));
    return;
  }
  if (currentFormIsSubform.value) {
    toast.warning(t('designer.notForSubforms'));
    return;
  }
  try {
    selectedCats.value = [...(YAML.parse(forms.value[currentForm.value])?.categories || [])];
  } catch {
    selectedCats.value = [];
  }
  showCatPicker.value = true;
}

function toggleCat(name) {
  const idx = selectedCats.value.indexOf(name);
  if (idx >= 0) selectedCats.value.splice(idx, 1);
  else selectedCats.value.push(name);
}

function applyCats() {
  editCurrentFormDoc((doc) => {
    setDocValue(doc, 'categories', selectedCats.value.length > 0 ? [...selectedCats.value] : undefined);
  });
  showCatPicker.value = false;
}

// Roles picker
const showRolePicker = ref(false);
const selectedRoles = ref([]);

function openRolePicker() {
  if (currentTab.value !== 'Forms' || !currentForm.value) {
    toast.warning(t('designer.selectFormFirst'));
    return;
  }
  if (currentFormIsSubform.value) {
    toast.warning(t('designer.notForSubforms'));
    return;
  }
  try {
    selectedRoles.value = [...(YAML.parse(forms.value[currentForm.value])?.roles || [])];
  } catch {
    selectedRoles.value = [];
  }
  showRolePicker.value = true;
}

function toggleRole(name) {
  const idx = selectedRoles.value.indexOf(name);
  if (idx >= 0) selectedRoles.value.splice(idx, 1);
  else selectedRoles.value.push(name);
}

function applyRoles() {
  editCurrentFormDoc((doc) => {
    setDocValue(doc, 'roles', selectedRoles.value.length > 0 ? [...selectedRoles.value] : undefined);
  });
  showRolePicker.value = false;
}

// Download YAML
function downloadYaml() {
  let content = '';
  let filename = 'config.yaml';
  if (currentTab.value === 'Categories') {
    content = categories.value;
    filename = 'categories.yaml';
  } else if (currentTab.value === 'Constants') {
    content = constants.value;
    filename = 'constants.yaml';
  } else if (currentTab.value === 'Forms' && currentForm.value) {
    content = forms.value[currentForm.value] || '';
    const mapping = idmapping.value.find((x) => x.id === currentForm.value);
    filename = mapping?.source || 'form.yaml';
  } else if (FILE_SECTIONS[currentTab.value] && projectFiles.value?.selected) {
    // the file open, by its own name
    content = projectFiles.value.getText();
    filename = projectFiles.value.selected.split('/').pop();
  } else if (RTE_SECTIONS.includes(currentTab.value) && rteSection.value?.selected) {
    // the runtime environment open, by its name
    content = rteSection.value.getText();
    filename = `${rteSection.value.selected}.yaml`;
  }
  if (!content) return;
  const blob = new Blob([content], { type: 'text/yaml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Import YAML : the counterpart of the three downloads above. There is no server
// side import, so the forms are brought into the editor BUFFERS and the normal
// validate/save path applies to them like to anything else typed here. Nothing
// is touched before the whole file parses, and an existing form or file is never
// overwritten : a name that is taken is renamed, and the target file is picked
// in the modal.
const importInput = ref(null);
const showImportModal = ref(false);
const importFileName = ref('');
const importCandidates = ref([]);
const importTarget = ref('');
const importSkipped = ref(0);

// the files the import can go into. The base config is deliberately absent : since
// 7.0.0 every form lives in a file of its own.
const importFileOptions = computed(() => {
  const opts = files.value.filter(Boolean).map((f) => ({ value: f, label: f }));
  if (importFileName.value && !files.value.includes(importFileName.value)) {
    opts.unshift({ value: importFileName.value, label: `${importFileName.value} (${t('designer.importNewFile')})` });
  }
  return opts;
});

// the uploaded filename as a forms file the designer would accept (addFile uses
// the same shape) : anything else becomes a '-', an unusable result falls back
function importFileNameFrom(name) {
  const cleaned = String(name || '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/^[-.]+/, '');
  return /^[A-Za-z0-9._-]+\.(yaml|yml)$/.test(cleaned) ? cleaned : 'imported.yaml';
}

// Every form a yaml file holds, whatever shape it was downloaded in : one form
// per document (a single form download), several documents separated by '---' (a
// whole file), a full config with a `forms` list, or a bare list of forms.
function collectImportForms(docs) {
  const found = [];
  let skipped = 0;
  const push = (node) => {
    if (!YAML.isMap(node)) {
      skipped++;
      return;
    }
    const name = node.get('name');
    // a form without a name has nothing to be identified by, and the designer
    // would only flag it as a warning right after the import
    if (typeof name !== 'string' || !name.trim()) {
      skipped++;
      return;
    }
    found.push({ name: name.trim(), yaml: YAML.stringify(node) });
  };
  for (const doc of docs) {
    const contents = doc.contents;
    if (contents === null || contents === undefined) continue;
    if (YAML.isMap(contents)) {
      const list = contents.get('forms');
      if (YAML.isSeq(list)) {
        hoistSeqComment(list);
        list.items.forEach(push);
        continue;
      }
      push(contents);
    } else if (YAML.isSeq(contents)) {
      hoistSeqComment(contents);
      contents.items.forEach(push);
    } else {
      skipped++;
    }
  }
  return { found, skipped };
}

function openImport() {
  if (busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  importInput.value?.click();
}

async function onImportFile(event) {
  const file = event.target.files?.[0];
  // clear the input, otherwise picking the very same file again fires no change
  event.target.value = '';
  if (!file) return;
  if (!/\.(yaml|yml)$/i.test(file.name)) {
    toast.error(t('designer.importNotYaml'));
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch {
    toast.error(t('designer.importReadFailed'));
    return;
  }
  let docs;
  try {
    docs = YAML.parseAllDocuments(text);
  } catch {
    docs = [];
  }
  // it must parse as a whole before anything is offered : a half-read file would
  // import the forms it managed to read and silently drop the rest
  if (docs.length === 0 || docs.some((d) => d.errors.length > 0)) {
    toast.error(t('designer.importBadYaml'));
    return;
  }
  // the documents parse, but their SHAPE is still whatever was in the file :
  // walking it can throw on anything unexpected, and an uncaught throw here
  // leaves the file input half-consumed with no message at all
  let found, skipped;
  try {
    ({ found, skipped } = collectImportForms(docs));
  } catch {
    toast.error(t('designer.importBadYaml'));
    return;
  }
  if (found.length === 0) {
    toast.warning(t('designer.importNoForms'));
    return;
  }
  // a name that already exists (in the config or earlier in this same file) is
  // renamed, never merged onto the form that holds it
  const taken = idmapping.value.map((x) => x.name);
  const suffix = t('designer.importedSuffix');
  for (const entry of found) {
    entry.include = true;
    entry.finalName = entry.name;
    if (taken.includes(entry.finalName)) {
      entry.finalName = `${entry.name} (${suffix})`;
      let counter = 2;
      while (taken.includes(entry.finalName)) entry.finalName = `${entry.name} (${suffix} ${counter++})`;
    }
    taken.push(entry.finalName);
    // what the shared dialog shows (AppImportPickDialog) : the name it is imported under, and the
    // name it had when it is renamed
    entry.label = entry.finalName;
    entry.badge = entry.finalName !== entry.name ? t('designer.importRenamedBadge', { name: entry.name }) : '';
  }
  importFileName.value = importFileNameFrom(file.name);
  importCandidates.value = found;
  importSkipped.value = skipped;
  // the file the forms came from : an existing one to append to, otherwise a new
  // file of that name. Either way it is an option of the select.
  importTarget.value = importFileName.value;
  showImportModal.value = true;
}

// a file belongs to exactly one repository, so an imported form has to inherit
// it from the forms already in the target file. The save groups by source AND
// repository (see idmapping), so leaving it undefined splits the file in two
// and writes the imported forms outside the repository the file lives in.
function repositoryForSource(source) {
  return Object.values(formMeta.value).find((m) => m?.source === source && m?.repository)?.repository;
}

function doImport() {
  if (busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  const selected = importCandidates.value.filter((x) => x.include);
  if (selected.length === 0) {
    toast.warning(t('designer.importNothingSelected'));
    return;
  }
  const target = importTarget.value;
  if (!target) {
    toast.warning(t('designer.importNoTarget'));
    return;
  }
  const targetRepo = repositoryForSource(target);
  const renamed = [];
  let firstId = null;
  for (const entry of selected) {
    const id = nextFormId();
    // the rename is written through the document api, so the comments the
    // imported form carries survive it
    let yaml = entry.yaml;
    if (entry.finalName !== entry.name) {
      const doc = YAML.parseDocument(entry.yaml);
      if (YAML.isMap(doc.contents)) {
        doc.set('name', entry.finalName);
        yaml = doc.toString();
      }
      renamed.push(`${entry.name} -> ${entry.finalName}`);
    }
    formMeta.value[id] = targetRepo ? { source: target, repository: targetRepo } : { source: target };
    forms.value[id] = yaml;
    if (!firstId) firstId = id;
  }
  collapsedPaths.value.delete(`file:${target}`);
  if (firstId) selectForm(firstId);
  showImportModal.value = false;
  toast.success(t('designer.importDone', { file: target }, selected.length));
  if (renamed.length > 0) toast.warning(t('designer.importRenamed', { details: renamed.join(', ') }));
}

// ─── Import : categories or constants from a YAML file ────────────────────────
// The entries a file gives (a list of categories, a map of constants, a repository file of them
// or a base configuration : lib/importEntries.js keyEntriesFromYaml), picked in the shared dialog
// (AppImportPickDialog) and added to the file open, as Add adds one. A name the section has
// already is never overwritten : it is offered unchecked and said once the import is done.
const keyImportInput = ref(null);
// the import under way : { key, file (the file open, '' : the section's one text), entries, skipped }
const keyImport = ref(null);

// the dialog's title : the categories', or the constants'
const keyImportTitle = computed(() =>
  keyImport.value?.key === 'categories' ? t('designer.imports.categoriesTitle') : t('designer.imports.constantsTitle'),
);

/**
 * The text of the file the import adds to : the file open, or the section's one text.
 *
 * Args:
 *   key (string): categories or constants.
 *   file (string): the file open ('' for the one text).
 *
 * Returns:
 *   string|undefined: its text ; undefined when that file is gone.
 */
function keyImportText(key, file) {
  if (!keySplit(key)) return keyText(key).value;
  return keyBuffers.value[key][file];
}

/** Import : the file picker, for the categories or the constants (refused while read only). */
function openKeyImport() {
  if (!keyTab.value || keyReadOnly.value || busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  keyImportInput.value?.click();
}

/**
 * Reads the file picked : its categories or constants offered in the dialog, nothing touched yet.
 *
 * Args:
 *   event (Event): the file input's change.
 */
async function onKeyImportFile(event) {
  const file = event.target.files?.[0];
  // cleared, so the very same file picked again fires a change
  event.target.value = '';
  const key = keyTab.value;
  if (!file || !key) return;
  // Step 1 : a YAML file, read
  if (!fileAccepted(file.name, ['yaml', 'yml'])) {
    toast.error(t('designer.importNotYaml'));
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch {
    toast.error(t('designer.importReadFailed'));
    return;
  }
  // Step 2 : its entries, and the file open as it is (a file not read takes none)
  const read = keyEntriesFromYaml(text, key);
  if (read.error) {
    toast.error(t('designer.importBadYaml'));
    return;
  }
  if (!read.entries.length) {
    toast.warning(t(key === 'categories' ? 'designer.imports.noCategories' : 'designer.imports.noConstants'));
    return;
  }
  const target = keySplit(key) ? keySelected.value[key] : '';
  if (namesIn(keyImportText(key, target) ?? '', key, target) === null) {
    toast.warning(t('designer.keyFiles.notRead'));
    return;
  }
  // Step 3 : offered, a name the section has unchecked and marked
  const entries = pickEntries(
    read.entries.map(([name]) => name),
    keyNames(key),
    t('designer.imports.takenBadge'),
  );
  entries.forEach((e, i) => (e.entry = read.entries[i][1]));
  keyImport.value = { key, file: target, entries, skipped: read.skipped };
}

/** Adds the entries checked to the file open ; the names the section has are skipped and said. */
function doKeyImport() {
  const imp = keyImport.value;
  if (!imp) return;
  if (keyReadOnly.value || busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  const { key, file } = imp;
  const taken = keyNames(key);
  const skipped = imp.entries.filter((e) => e.disabled).map((e) => e.name);
  let text = keyImportText(key, file);
  if (text === undefined) {
    keyImport.value = null;
    toast.warning(t('designer.keyFiles.notRead'));
    return;
  }
  let added = 0;
  for (const e of imp.entries.filter((x) => x.include && !x.disabled)) {
    // taken since the dialog opened (typed in meanwhile) : skipped as well
    if (taken.includes(e.name)) {
      skipped.push(e.name);
      continue;
    }
    const next = withEntry(text, key, taken, [e.name, e.entry], file);
    if (next === null) {
      toast.warning(t('designer.keyFiles.notRead'));
      return;
    }
    text = next;
    taken.push(e.name);
    added++;
  }
  if (keySplit(key)) keyBuffers.value[key][file] = text;
  else keyText(key).value = text;
  keyImport.value = null;
  if (added) toast.success(t('designer.imports.entriesDone', { count: added }, added));
  if (skipped.length) toast.warning(t('designer.imports.entriesSkipped', { names: skipped.join(', ') }));
}

// Collect every subform name a form references : "list" and "yaml" fields point
// at one by name, wizard steps do too, and both nest (a subform's own list
// fields). `visited` guards against cycles (A -> B -> A). This mirrors the
// server side resolution (form.model.js, collectSubformsForForm), which the
// normal /form load relies on but a designer preview has to do itself.
function collectSubformNames(fields, byName, collected, visited) {
  if (!Array.isArray(fields)) return;
  for (const field of fields) {
    if ((field?.type === 'list' || field?.type === 'yaml') && field?.subform && !visited.has(field.subform)) {
      visited.add(field.subform);
      collected.add(field.subform);
      collectSubformNames(byName.get(field.subform)?.fields, byName, collected, visited);
    }
    // multistep forms nest their fields under step objects
    if (Array.isArray(field?.fields)) collectSubformNames(field.fields, byName, collected, visited);
  }
}

// Resolve the subforms of a form from the (possibly unsaved) designer buffers,
// the way the server inlines them on a normal load. A subform that is missing
// or has bad yaml is reported back instead of throwing, so the preview still
// opens (with a placeholder for that field, like the server does).
function resolveSubforms(form) {
  const byName = new Map();
  for (const f of formsObj.value) {
    if (f && f.type === 'subform' && f.name && !byName.has(f.name)) byName.set(f.name, f);
  }
  const names = new Set();
  const visited = new Set();
  collectSubformNames(form?.fields, byName, names, visited);
  if (Array.isArray(form?.wizard)) {
    for (const step of form.wizard) {
      if (step?.subform && !visited.has(step.subform)) {
        visited.add(step.subform);
        names.add(step.subform);
        collectSubformNames(byName.get(step.subform)?.fields, byName, names, visited);
      }
    }
  }
  const subforms = [];
  const missing = [];
  for (const name of names) {
    const sub = byName.get(name);
    if (sub) subforms.push(sub);
    else missing.push(name);
  }
  return { subforms, missing };
}

/**
 * Hands the form being edited to the form page for a preview, unsaved edits included : its
 * YAML, the subforms it uses and the constants, in the session (the form page reads them once).
 *
 * Returns:
 *   string|null: the preview's address, or null when there is nothing to preview (a toast says
 *   why).
 */
function preparePreview() {
  if (!currentFormName.value || !currentForm.value) return null;
  const yaml = forms.value[currentForm.value];
  if (!yaml) return null;
  let parsed;
  try {
    parsed = YAML.parse(yaml);
  } catch {
    parsed = null;
  }
  // a comment-only / '---' buffer parses to null : there is nothing to preview
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    toast.error(t('designer.badYamlUpdate'));
    return null;
  }
  const { subforms, missing } = resolveSubforms(parsed);
  if (missing.length > 0) {
    toast.warning(`${t('designer.previewMissingSubforms')}: ${missing.join(', ')}`);
  }
  sessionStorage.setItem(
    'designer-preview',
    JSON.stringify({ form: yaml, subforms, constants: constantsObj.value || {} }),
  );
  // the app can be hosted under a subpath (BASE_URL), like the router does
  return `${BaseUrl}${formPath(currentFormName.value)}?preview=1`;
}

/**
 * Opens the preview in a new window (beside the designer, on another screen).
 */
function previewForm() {
  const url = preparePreview();
  if (!url) return;
  window.open(url, '_blank');
  // the new window copied the session as it opened : the designer's own copy goes, so a
  // preview frame reloading later never reads it
  sessionStorage.removeItem('designer-preview');
}

// ─── the card's tabs : the item's YAML, the categories' and constants' tables, a form's preview
// the visual tab's table, for the toolbar's + button
const visualEditor = ref(null);
// which tab shows : 'yaml' (the editor and its toolbar), 'visual' (the categories, the constants
// or a form, as an outline) or 'preview' (the form, rendered) ; a link may open the visual one
// a section still to build has its Visual tab too, empty for now
// the tabs of each section (config/designerTabs.js, the router's list as well)
const hasVisual = (view) => !!DESIGNER_TABS[slugOf(view)]?.includes('visual');
// the editor shown : the YAML until the designer has read its config, then what the address
// names (applyEditor)
const editorView = ref('yaml');
// a preview : a form as users see it, the categories as the forms list ; and, still to build, a
// workflow drawn, an inventory as its tree of groups and hosts, the schedules' next runs in time
const hasPreview = (view) => !!DESIGNER_TABS[slugOf(view)]?.includes('preview');
// a YAML tab : every view but the RTE builds and the builders (tables, no file)
const hasYaml = (view) => !!DESIGNER_TABS[slugOf(view)]?.includes('yaml');
// the preview's address, and its key : a new key reloads it with the YAML as it is now
const previewUrl = ref('');
const previewKey = ref(0);

/**
 * Renders the form being edited in the Preview tab, as it is now (unsaved edits included).
 */
function refreshPreview() {
  const url = preparePreview();
  // nothing to preview (the YAML is broken) : no frame, rather than the form shown before
  previewUrl.value = url ? `${url}&embed=1` : '';
  previewKey.value++;
}

/**
 * Shows a tab of the card : the preview renders the form afresh each time it opens.
 *
 * Args:
 *   view (string): 'yaml' or 'preview'.
 */
function showView(view) {
  // the playbooks or the vars files : a file with changes is asked about first when it would close
  // (their YAML and Visual tabs show the same file : no question between them)
  if (projectFiles.value?.dirty && view !== editorView.value && !FILE_SECTIONS[currentTab.value]) {
    projectFiles.value.leave(() => showView(view));
    return;
  }
  editorView.value = view;
  if (view === 'preview' && currentTab.value === 'Forms') refreshPreview();
}

// the categories' preview : the Forms page's menu, from the categories as they are now and the
// forms (no subforms : they are not in the menu) ; a click highlights a category, as there
const previewCategory = ref('');
/**
 * Categories as the menu can show them, whatever the YAML holds : only objects, at every
 * depth, their name a string, their items a list (a bare '-', 'items: foo' or a number as a
 * name would make the menu throw, and with it the whole designer).
 *
 * Args:
 *   list (any): the categories, or anything.
 *
 * Returns:
 *   object[]: the categories.
 */
function menuCategories(list) {
  if (!Array.isArray(list)) return [];
  return (
    list
      .filter((c) => c && typeof c === 'object' && !Array.isArray(c))
      .map((c) => {
        const cat = { name: String(c.name ?? '').trim(), icon: typeof c.icon === 'string' && c.icon ? c.icon : 'bars' };
        const items = menuCategories(c.items);
        if (items.length) cat.items = items;
        return cat;
      })
      .filter((c) => c.name)
      // one entry per name at a level : the menu keys them by name, and two would be one path
      .filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i)
  );
}
const menuPreview = computed(() => ({
  categories: menuCategories(categoriesObj.value),
  // the forms as the menu reads them : their categories paths only (a half-typed '- ' parses to
  // null, a number is no path - the menu would throw on them) ; none at all stays none, which
  // the menu counts as Default
  forms: formsObj.value
    .filter((f) => f && typeof f === 'object' && f.name && f.type !== 'subform')
    .map((f) =>
      f.categories === undefined
        ? f
        : { ...f, categories: Array.isArray(f.categories) ? f.categories.filter((c) => typeof c === 'string') : [] },
    ),
}));

/**
 * Shows the editor an address names, when the view has it ; else the YAML.
 *
 * Args:
 *   editor (string): 'yaml', 'visual' or 'preview'.
 */
function applyEditor(editor) {
  const view = currentTab.value;
  const fallback = hasYaml(view) ? 'yaml' : 'visual';
  const want =
    (editor === 'visual' && hasVisual(view)) || (editor === 'preview' && hasPreview(view)) ? editor : fallback;
  if (want !== editorView.value) showView(want);
}
// another designer address while it is open (the header search, a link, Back) : its view, then
// its editor once that view is shown (another view resets the editor to the YAML first)
watch(
  () => route.path,
  () => {
    const address = addressOf(route.params);
    // through selectTab : a project file with unsaved changes asks first (and stays when the
    // answer is no - the address watcher below then puts the address back)
    if (address.view && address.view !== currentTab.value) selectTab(address.view);
    // and the form the address names. Back/Forward between two forms changed the address
    // only : the form shown stayed, so the address and the editor disagreed, and the next
    // switch of editor rewrote the address back to the form shown. Set directly, not through
    // selectForm (that pushes an address of its own) ; switching forms loses nothing, every
    // form's buffer is kept until saved.
    //
    // Only for an address the designer did not write itself : renaming a form rewrote the
    // address to the new name's slug, and this then opened the first form of that slug,
    // another form when two read the same in an address ('Test 1', 'test-1').
    const ownAddress = designerAddress === route.path;
    designerAddress = null;
    if (address.form && currentTab.value === 'Forms' && loaded.value && !ownAddress) {
      // the form shown already has this address : it stays (another of the same slug would not)
      const shown = currentFormName.value;
      if (!(shown && slugMatches(shown, address.form))) {
        // its exact name first, then the first of that slug, then its 7.2 address (a bookmark)
        const f = findBySlug(address.form, idmapping.value);
        if (f && f.id !== currentForm.value) currentForm.value = f.id;
      }
    }
    nextTick(() => {
      if (loaded.value) applyEditor(address.editor);
    });
  },
);
// another view opens on its YAML ; the preview and the visual tab are a form's : no form goes
// back to the YAML, another form is previewed (or shown in the visual tab) in its place
// a view without a YAML tab (the RTE builds, the builders) opens on its Visual one
watch(currentTab, (tab) => (editorView.value = hasYaml(tab) ? 'yaml' : 'visual'));
watch(currentForm, (form) => {
  if (currentTab.value !== 'Forms' || editorView.value === 'yaml') return;
  if (!form) editorView.value = 'yaml';
  else if (editorView.value === 'preview') refreshPreview();
});

// what a form's Visual tab may add : the categories' paths, the roles' names, as they are now
const visualCategoryOptions = computed(() =>
  categoryPaths(Array.isArray(categoriesObj.value) ? categoriesObj.value : []),
);
// the other forms of the forms list (not the subforms), for the place of this one
const visualOtherForms = computed(() =>
  formsObj.value
    .filter((f) => f && f.type !== 'subform' && f.name && f.name !== currentFormName.value)
    .map((f) => ({ name: String(f.name), order: typeof f.order === 'number' ? f.order : undefined })),
);
// the roles a form or its approval may list : not default, every user's role holds no one to
// give a form to (a form listing it already keeps it)
const visualRoleOptions = computed(() =>
  (Array.isArray(rolesObj.value) ? rolesObj.value : [])
    .map((r) => (r && typeof r === 'object' ? String(r.name ?? '').trim() : ''))
    .filter((name) => name && !EVERYONE_ROLES.includes(name)),
);

function editorDiff() {
  const key = keyTab.value;
  const file = key && keySplit(key) ? keySelected.value[key] : '';
  if (key && isFileText(file)) {
    // the file open, as it was read and as it is now
    diffSaved.value = baselineRaw.value.keyBuffers[key]?.[file] ?? '';
    diffCurrent.value = keyBuffers.value[key][file] ?? '';
  } else if (currentTab.value === 'Categories') {
    diffSaved.value = baselineRaw.value.categories || '';
    diffCurrent.value = categories.value;
  } else if (currentTab.value === 'Constants') {
    diffSaved.value = baselineRaw.value.constants || '';
    diffCurrent.value = constants.value;
  } else if (currentTab.value === 'Forms' && currentForm.value) {
    diffSaved.value = baselineRaw.value.forms[currentForm.value] || '';
    diffCurrent.value = forms.value[currentForm.value] || '';
  } else if (FILE_SECTIONS[currentTab.value] && projectFiles.value?.selected) {
    diffSaved.value = projectFiles.value.savedText() || '';
    diffCurrent.value = projectFiles.value.getText() || '';
  } else if (RTE_SECTIONS.includes(currentTab.value) && rteSection.value?.selected) {
    diffSaved.value = rteSection.value.savedText() || '';
    diffCurrent.value = rteSection.value.getText() || '';
  } else {
    return;
  }
  showDiffModal.value = true;
}

const formTemplate = {
  name: 'New Form',
  type: 'ansible',
  playbook: 'dummy.yaml',
  description: '',
  // admins only until it is given a role : default is no role to give a form to
  roles: [],
  categories: [],
  tileClass: 'has-background-info-light',
  fields: [
    {
      name: 'field1',
      type: 'text',
      label: 'field1',
    },
  ],
};

// computed values

const files = computed(() => {
  return formsObj.value.map((x) => x.source).filter((v, i, a) => a.indexOf(v) === i);
});

// every folder the forms files are in (lib/fileTree.js)
const folders = computed(() => treeFolders(files.value));

// the forms explorer's keys : a folder by its path, a file (it folds its forms) by its source, the
// base file's as __base__
const formsKeyOf = (type, path) => (type === 'file' ? `file:${path || '__base__'}` : `folder:${path}`);

/**
 * The forms explorer's root row (lib/fileTree.js explorerRoot) : in a forms repository the deepest
 * folder its forms files share (its forms folder), the repository at its root ; local, the forms
 * folder's own name. Several forms repositories : their names, joined (their forms folder when
 * they all have one). None while where the forms are is not known yet.
 */
// the forms' own root (explorerRoot's) : their repositories (their names joined, their forms
// folder when they all have one), else the local forms folder ; none while not known
const formsOwnRoot = computed(() => {
  const list = formsFolders.value;
  if (!list.length) return null;
  const repos = list.filter((f) => f.repository);
  return repos.length
    ? {
        prefix: '',
        repository: repos.map((r) => r.repository).join(', '),
        folder: repos.every((r) => r.folder === repos[0].folder) ? repos[0].folder : '',
      }
    : { prefix: '', repository: null, folder: '', path: list[0].path };
});
const formsRoot = computed(() =>
  formsOwnRoot.value ? explorerRoot(files.value, { roots: [formsOwnRoot.value] }) : null,
);
/**
 * Where a new forms file goes by default (lib/fileTree.js newItemFolder) : beside the others, in the
 * root's folder ; the first one of a forms repository in its forms folder ; local, the forms folder.
 */
const formsNewFolder = computed(() =>
  formsOwnRoot.value
    ? newItemFolder(files.value, { roots: [formsOwnRoot.value], convention: SECTION_FOLDERS.forms })
    : '',
);

const fileTreeFlat = computed(() => {
  // the root, the folders and the files under it (lib/fileTree.js), each file with its source as
  // the forms have it (the base file's none, its name none either) ; the search below keeps
  // every folder, folded or not
  const sourceOf = new Map(files.value.map((source) => [source || '', source]));
  const result = treeRows([...sourceOf.keys()], {
    collapsed: collapsedPaths.value,
    keyOf: formsKeyOf,
    root: formsRoot.value,
  }).map((row) => (row.type === 'file' ? { ...row, name: row.name || null, source: sourceOf.get(row.path) } : row));
  if (treeFilter.value) {
    const q = treeFilter.value.toLowerCase();
    const matchingFiles = new Set();
    for (const m of idmapping.value) {
      if ((m.name || '').toLowerCase().includes(q)) {
        matchingFiles.add(m.source);
      }
    }
    return result.filter((item) => {
      if (item.type === 'folder') return true;
      return (item.name || '').toLowerCase().includes(q) || matchingFiles.has(item.source);
    });
  }
  return result;
});

const formsObj = computed(() => {
  // Assemble the saved forms in per-file DISPLAY order, so drag-to-reorder
  // (which only updates formOrderMap) is persisted in the saved file. The
  // ordered source list is derived from idmapping (which depends only on
  // forms/formMeta) rather than from `files` (which is derived from this
  // computed), to avoid a circular computed dependency.
  const sources = [];
  for (const m of idmapping.value) {
    if (!sources.includes(m.source)) sources.push(m.source);
  }
  const orderedIds = sources.flatMap((s) => formIdsForSave(s));
  // safety net : keep any ids not covered by formnames (eg unparsable forms)
  for (const id of Object.keys(forms.value)) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }
  return orderedIds.map((x) => {
    try {
      var result = YAML.parse(forms.value[x]);
      if (result.name) {
        const meta = formMeta.value[x];
        if (meta?.source) result.source = meta.source;
        if (meta?.repository) result.repository = meta.repository;
        return result;
      } else {
        throw new Error('parsing issue');
      }
    } catch {
      // same as idmapping : the file a form belongs to is known from formMeta and does
      // not depend on its yaml parsing. It also keeps the plain-assembly fallback from
      // writing an unparsable form out under a "Parsing issues" source.
      return { name: x, source: formMeta.value[x]?.source };
    }
  });
});

function flattenCatsForPicker(cats, parentPath, depth) {
  const result = [];
  for (const c of cats) {
    if (!c || !c.name) continue;
    const path = parentPath ? parentPath + '/' + c.name : c.name;
    result.push({ name: c.name, icon: c.icon, path, depth });
    if (c.items && c.items.length > 0) {
      result.push(...flattenCatsForPicker(c.items, path, depth + 1));
    }
  }
  return result;
}

const flatCategoriesForPicker = computed(() => {
  const cats = categoriesObj.value;
  if (!cats) return [];
  return flattenCatsForPicker(cats, '', 0);
});

// Only a shape the server would reject outright is refused here : the section
// must be a yaml sequence. Anything beyond that (an entry without an icon, an
// entry the designer did not write, ...) is the schema's business - the base
// schema accepts an empty icon, which the settings categories page legitimately
// writes, and refusing it here blocked EVERY save of the whole designer.
const categoriesObj = computed(() => {
  if (!categories.value) {
    return [{ name: 'Default', icon: 'bars' }];
  }
  try {
    var result = YAML.parse(categories.value);
    if (Array.isArray(result)) {
      return result;
    } else {
      throw new Error('parsing issue');
    }
  } catch {
    return undefined;
  }
});

const rolesObj = computed(() => {
  if (!roles.value) {
    return [
      { name: 'admin', groups: ['local/admins'] },
      { name: 'default', groups: [] },
    ];
  }
  try {
    var result = YAML.parse(roles.value);
    // same contract as categoriesObj : a sequence is all that is checked. The
    // base schema lets a role carry `users` INSTEAD of `groups`, so demanding
    // groups on the first role refused a perfectly valid configuration.
    if (Array.isArray(result)) {
      return result;
    } else {
      throw new Error('parsing issue');
    }
  } catch {
    return undefined;
  }
});

const constantsObj = computed(() => {
  if (!constants.value) {
    return {};
  }
  try {
    var result = YAML.parse(constants.value);
    return result;
  } catch {
    return undefined;
  }
});

const idmapping = computed(() => {
  if (!forms.value) {
    return {};
  }
  return Object.keys(forms.value).map((x) => {
    try {
      var tmp = YAML.parse(forms.value[x]);
      if (tmp && tmp.name) {
        return {
          id: x,
          source: formMeta.value[x]?.source,
          name: tmp.name,
          icon: tmp.icon,
          appVersion: tmp.appVersion ?? undefined,
        };
      } else {
        throw new Error("A form must have a few basic properties, like 'name'");
      }
    } catch (err) {
      // Which FILE a form lives in is metadata (formMeta), not something read out of
      // its yaml - so keep it even when the yaml does not parse. Reporting the source
      // as "Parsing issues" moved the form into a group of that name in the tree on
      // every keystroke that left the document invalid, which is every keystroke
      // halfway through a line. The parse failure is carried by `issue` instead, and
      // the warnings panel reports it from there.
      return { id: x, source: formMeta.value[x]?.source, name: x, issue: err.message };
    }
  });
});

// what each form is for the running version of AnsibleForms (appVersion, @engine/appVersion.js) :
// by its id, used, duplicate, otherVersion, replaced or invalid
const versionStatus = computed(() => {
  const list = Array.isArray(idmapping.value) ? idmapping.value.filter((m) => !m.issue) : [];
  const status = copyStatuses(list, store.version);
  return Object.fromEntries(list.map((m, i) => [m.id, status[i]]));
});
// the range a form gives (appVersion) ; '' for none
const versionOf = (id) => {
  const m = Array.isArray(idmapping.value) ? idmapping.value.find((x) => x.id === id) : null;
  return m?.appVersion !== undefined ? String(m.appVersion) : '';
};
// a copy this version does not load : its text is not checked by it (a warning above the editor)
const notCheckedHere = (id) => [OTHER_VERSION, REPLACED, INVALID].includes(versionStatus.value[id]);
// the warning above the editor of a copy this version does not load ; '' for none
const currentVersionNote = computed(() => {
  const m = Array.isArray(idmapping.value) ? idmapping.value.find((x) => x.id === currentForm.value) : null;
  if (!m) return '';
  const status = versionStatus.value[m.id];
  if (status === OTHER_VERSION)
    return t('designer.appVersionOther', { range: String(m.appVersion), version: store.version });
  if (status === REPLACED) return t('designer.appVersionReplaced', { version: store.version });
  if (status === INVALID) return t('designer.appVersionInvalid', { range: String(m.appVersion) });
  return '';
});

const currentFormName = computed(() => {
  return idmapping.value.find((x) => x.id == currentForm.value)?.name || null;
});

// the forms as the Previews read them : their names, their YAML as it is now
const formsForPreview = computed(() =>
  (idmapping.value || []).map((m) => ({ name: m.name, text: forms.value[m.id] || '' })),
);

const lockAge = computed(() => {
  if (lock.value?.lock) {
    return dayjs(lock.value.lock.created).fromNow();
  } else {
    return '';
  }
});

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// A warning is rendered with v-html (two lines : a title and an explanation), so
// build it from translated text here instead of hardcoding english markup. Every
// value that comes from the config is escaped before it goes in ; the translated
// text itself is ours and carries no markup.
function warning(title, ...details) {
  return `<span class="text-danger fw-bold">${title}</span><br><span>${details.join('<br>')}</span>`;
}

// A warning carries where it was raised, so the panel can take you there :
// `formId` for anything about one form, `tab` for the config sections that have
// no form of their own (bad categories/roles/constants).
function formWarning(html, formId) {
  return { html, formId, tab: 'Forms' };
}
function tabWarning(html, tab) {
  return { html, formId: null, tab };
}

// The form a warning names, by name : the field-duplicate check runs on the
// parsed forms, which carry no designer id of their own.
function formIdByName(name) {
  return idmapping.value.find((x) => x.name === name)?.id || null;
}

// Take the user to what a warning is about : the form (switching to the Forms
// tab and expanding the file that holds it, which the tree may have collapsed),
// or the section it belongs to.
function goToWarning(w) {
  if (w.formId && forms.value[w.formId] !== undefined) {
    currentTab.value = 'Forms';
    const source = idmapping.value.find((x) => x.id === w.formId)?.source;
    collapsedPaths.value.delete(`file:${source || '__base__'}`);
    selectForm(w.formId);
  } else if (w.tab) {
    currentTab.value = w.tab;
  } else {
    return;
  }
  showWarnings.value = false;
}

// the base schema pins one category : `categories` must CONTAIN exactly
// {name: Default, icon: bars}. Renaming it, restyling it, giving it children or
// dropping it makes every save fail on a raw schema error, so catch it here (the
// Edit categories modal protects that row, the raw yaml editor cannot).
function hasDefaultCategory(cats) {
  return (
    Array.isArray(cats) &&
    cats.some((c) => c && c.name === 'Default' && c.icon === 'bars' && Object.keys(c).length === 2)
  );
}

const warnings = computed(() => {
  var warnings = [];
  // copies of a name for versions apart from each other (appVersion) are not duplicates : only
  // copies one version could load together are (@engine/appVersion.js clashingCopies)
  var parsed = idmapping.value.filter((x) => !x.issue);
  var dups = clashingCopies(parsed).map((i) => parsed[i]);
  var badRanges = parsed.filter((x) => versionStatus.value[x.id] === INVALID);
  var empties = idmapping.value.filter((item, _index) => !item.name);
  // a parse failure is carried by `issue` now, not by a replaced source : the form
  // keeps the file it belongs to so the tree does not move it while you type
  var parsing = idmapping.value.filter((item) => item.issue);
  var badsource = idmapping.value.filter(
    (item) => item.source && !(item.source.endsWith('.yaml') || item.source.endsWith('.yml')),
  );
  warnings = warnings.concat(
    dups.map((x) =>
      // the copy clashing with one before it : the other is one click away
      formWarning(
        warning(t('designer.warnFormDuplicate', { name: escHtml(x.name) }), t('designer.warnUniqueFormName')),
        x.id,
      ),
    ),
  );
  warnings = warnings.concat(
    badRanges.map((x) =>
      formWarning(
        warning(
          t('designer.warnFormAppVersion', { name: escHtml(x.name) }),
          escHtml(t('designer.appVersionInvalid', { range: String(x.appVersion) })),
        ),
        x.id,
      ),
    ),
  );
  warnings = warnings.concat(
    empties.map((x) => formWarning(warning(t('designer.warnEmptyFormName'), t('designer.warnUniqueFormName')), x.id)),
  );
  warnings = warnings.concat(
    parsing.map((x) =>
      formWarning(warning(t('designer.warnBadFormYaml', { name: escHtml(x.name) }), escHtml(x.issue)), x.id),
    ),
  );
  warnings = warnings.concat(
    badsource.map((x) =>
      formWarning(
        warning(
          t('designer.warnBadSource', { name: escHtml(x.name) }),
          t('designer.warnBadSourceHint'),
          t('designer.warnBadSourceKeep'),
        ),
        x.id,
      ),
    ),
  );
  if (!categoriesObj.value) {
    warnings.push(
      tabWarning(warning(t('designer.warnBadCategories'), t('designer.warnBadCategoriesHint')), 'Categories'),
    );
  } else if (!hasDefaultCategory(categoriesObj.value)) {
    warnings.push(
      tabWarning(warning(t('designer.warnNoDefaultCategory'), t('designer.warnNoDefaultCategoryHint')), 'Categories'),
    );
  }
  if (!rolesObj.value) {
    // the roles are edited in Settings > Roles : no section here to send the warning to
    warnings.push(tabWarning(warning(t('designer.warnBadRoles'), t('designer.warnBadRolesHint')), null));
  }
  if (!constantsObj.value) {
    warnings.push(tabWarning(warning(t('designer.warnBadConstants'), t('designer.warnBadConstantsHint')), 'Constants'));
  }
  // check field dups
  (formsObj.value || []).forEach((item) => {
    var fields = [];
    if (item.fields) {
      item.fields.forEach((item2) => {
        fields.push(item2.name);
      });
      var dups = Helpers.findDuplicates(fields);
      dups.forEach((item2, _i) => {
        warnings.push(
          formWarning(
            warning(
              t('designer.warnFieldDuplicate', { field: escHtml(item2), form: escHtml(item.name) }),
              t('designer.warnUniqueFieldName'),
            ),
            formIdByName(item.name),
          ),
        );
      });
    }
  });
  return warnings;
});

// ---------------------------------------------------------------------------
// the categories and the constants over the files of their repository
// ---------------------------------------------------------------------------

/**
 * Whether a section's files are saved whole : its entries may go to files of their own, and it has
 * some (the base configuration's, none yet, keep the configuration's save).
 *
 * Args:
 *   info (object|null): the section's place (GET /api/v2/config/keyfiles).
 *
 * Returns:
 *   boolean: true when its files are read and saved whole.
 */
const rawOf = (info) => !!info?.splittable && (info.files || []).length > 0;

/**
 * Reads where the categories and the constants are, and each section's files : as they are on disk
 * when they are saved whole, else its text split into its files.
 *
 * Args:
 *   keep (string[]): the sections whose files were just saved whole : their texts stay as they are
 *     (what was typed during the save kept), when they are still saved whole.
 *
 * Returns:
 *   Promise<void>
 */
async function loadKeyFiles(keep = []) {
  try {
    keyInfo.value = (await axios.get('/api/v2/config/keyfiles')).data || { categories: null, constants: null };
  } catch {
    // not known : each section keeps its one text
    keyInfo.value = { categories: null, constants: null };
  }
  for (const key of Object.values(KEY_SECTIONS)) {
    const raw = rawOf(keyInfo.value[key]);
    if (raw && keep.includes(key) && keyRaw.value[key]) continue;
    if (raw && (await readKeyTexts(key))) continue;
    keyRaw.value[key] = false;
    keyRead.value[key] = {};
    splitKey(key, keyInfo.value[key]?.entries || {});
  }
}

/**
 * Reads the files of a section as they are on disk (GET /api/v2/config/keyfiles/file) : its texts,
 * and the hash of each, its save's.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   Promise<boolean>: false when a file was not read : the section keeps its one text then.
 */
async function readKeyTexts(key) {
  const info = keyInfo.value[key];
  let read;
  try {
    const params = (file) => ({ key, repository: info.repository || '', file });
    read = await Promise.all(
      info.files.map(async (file) => {
        const res = await axios.get('/api/v2/config/keyfiles/file', { params: params(file) });
        return [file, { text: res.data.text, hash: res.data.hash }];
      }),
    );
  } catch {
    // not read : the section as one text, as for any file it cannot split
    keyInfo.value[key] = { ...info, splittable: false };
    return false;
  }
  keyRead.value[key] = Object.fromEntries(read);
  keyRaw.value[key] = true;
  keyJoined[key] = null;
  keyBuffers.value[key] = Object.fromEntries(read.map(([file, r]) => [file, r.text]));
  if (!(keySelected.value[key] in keyBuffers.value[key]))
    keySelected.value[key] = Object.keys(keyBuffers.value[key]).sort()[0] || '';
  return true;
}

/**
 * Saves the files of the sections saved whole that changed (PUT /api/v2/config/keyfiles/file) :
 * each as its text is, the hash it was read with sent back ; a file emptied or taken away is
 * removed. The files losing entries go first : an entry moved to another file is never in two
 * files at once on disk. A text the server writes otherwise (the document start marker, ---, given
 * a YAML file without it) takes the place of the one sent in the buffers and in the editor.
 *
 * Args:
 *   buffers (object): { categories, constants : { file: text } } : the texts to save (the baseline
 *     the save took) ; a text the server wrote otherwise put in its place.
 *
 * Returns:
 *   Promise<object[]>: { key, file, sent, text } : each file the server wrote otherwise than sent.
 *
 * Raises:
 *   Error: a file refused (its text, the file changed meanwhile) : the files before it are saved.
 */
async function saveKeyTexts(buffers) {
  const written = [];
  for (const key of Object.values(KEY_SECTIONS)) {
    if (!keyRaw.value[key]) continue;
    const info = keyInfo.value[key];
    const read = keyRead.value[key];
    const now = buffers[key] || {};
    // step 1 : the files that changed, those losing entries first
    const changed = [...new Set([...Object.keys(read), ...Object.keys(now)])]
      .filter((file) => isFileText(file))
      .map((file) => ({ file, text: now[file] ?? '', was: read[file] }))
      .filter((f) => (f.was ? f.was.text !== f.text : !!f.text.trim()));
    const losing = (f) =>
      f.was ? (namesIn(f.was.text, key, f.file) || []).length > (namesIn(f.text, key, f.file) || []).length : false;
    changed.sort((a, b) => Number(losing(b)) - Number(losing(a)) || a.file.localeCompare(b.file));
    // step 2 : each text checked as a whole first (its own top key only), as the server checks it
    for (const f of changed) {
      const problem = fileTextMessage(f.text, fileKeyOf(key));
      if (problem) throw new Error(`${f.file}: ${problem}`);
    }
    // step 3 : each saved, its new hash kept ; one changed meanwhile said so
    for (const f of changed) {
      let res;
      try {
        res = await axios.put(
          '/api/v2/config/keyfiles/file',
          { text: f.text, hash: f.was?.hash || '' },
          { params: { key, repository: info?.repository || '', file: f.file } },
        );
      } catch (e) {
        if (changedMeanwhile(e))
          throw new Error(t('designer.keyFiles.changedMeanwhile', { file: f.file }), { cause: e });
        throw e;
      }
      if (res.data.removed) delete read[f.file];
      else read[f.file] = { text: res.data.text, hash: res.data.hash };
      // step 4 : the text written when the server changed it (the document start marker, ---) :
      // the baseline's, and the editor's while it still has the text sent, so the file shows it and
      // is not seen as changed
      if (!res.data.removed && res.data.text !== f.text) {
        const after = savedTexts(f.text, keyBuffers.value[key][f.file], res.data.text);
        written.push({ key, file: f.file, sent: f.text, text: after.saved });
        now[f.file] = after.saved;
        if (f.file in keyBuffers.value[key]) keyBuffers.value[key][f.file] = after.shown;
      }
    }
  }
  return written;
}

/**
 * The baseline a save took, its snapshot reading the texts the server wrote otherwise than sent
 * (the document start marker, ---, given a file without it) : the files are not seen as changed
 * once saved.
 *
 * Args:
 *   baseline (object): the baseline (captureBaseline), its snapshot changed in place.
 *   rewritten (object[]): { key, file, text } : the files written otherwise (saveKeyTexts).
 */
function withWrittenTexts(baseline, rewritten) {
  if (!rewritten.length) return;
  const snapshot = JSON.parse(baseline.snapshot);
  for (const w of rewritten) if (snapshot.t?.[w.key]) snapshot.t[w.key][w.file] = w.text;
  baseline.snapshot = JSON.stringify(snapshot);
}

/**
 * Whether a file's save was refused because the file changed since it was read (another tab, a
 * pull) : the server's 409 of its hash.
 *
 * Args:
 *   e (Error): the axios error.
 *
 * Returns:
 *   boolean: true for that refusal.
 */
const changedMeanwhile = (e) =>
  e?.response?.status === 409 && /changed meanwhile/.test(String(e.response.data?.error || ''));

/**
 * What is wrong with a file's text as a whole (lib/keyFiles.js fileTextProblem), as the user reads
 * it.
 *
 * Args:
 *   text (string): the file's text.
 *   fileKey (string): its one top key.
 *
 * Returns:
 *   string: the message ; '' when the text is right.
 */
function fileTextMessage(text, fileKey) {
  const problem = fileTextProblem(text, fileKey);
  if (!problem) return '';
  if (problem.error) return t('designer.yamlInvalid', { error: problem.error });
  if (problem.unknown) return t('designer.keyFiles.unknownKey', { key: problem.unknown, allowed: fileKey });
  return t('designer.keyFiles.noKey', { key: fileKey });
}

/**
 * Asks before a save that would remove categories or constants : those the files had when read that
 * none of them has now (one moved to another file is not removed), named.
 *
 * Returns:
 *   Promise<boolean>: false when the user said no.
 */
async function confirmKeyRemovals() {
  for (const key of Object.values(KEY_SECTIONS)) {
    if (!keyRaw.value[key]) continue;
    const read = Object.fromEntries(Object.entries(keyRead.value[key]).map(([file, r]) => [file, r.text]));
    const gone = namesGone(read, keyBuffers.value[key], key);
    if (!gone.length) continue;
    const ask = key === 'categories' ? 'designer.keyFiles.removeCategories' : 'designer.keyFiles.removeConstants';
    const question = t(ask, { count: gone.length }, gone.length);
    if (!(await askConfirm(question, { title: t('common.remove'), icon: 'trash', details: [gone.join(', ')] })))
      return false;
  }
  return true;
}

/**
 * Splits a section's whole text into its files : each entry to the file it is in, a new one to the
 * file open (else the first).
 *
 * Args:
 *   key (string): categories or constants.
 *   homes (object): { name: file }.
 */
function splitKey(key, homes) {
  if (!keySplit(key)) {
    keyBuffers.value[key] = {};
    return;
  }
  const info = keyInfo.value[key];
  const files = [...new Set([...(info.files || []), ...Object.keys(keyBuffers.value[key])])];
  // '' : the base configuration's, until a file of their own is made (addKeyFile)
  const fallback = keySelected.value[key] || (info.first ?? files[0]);
  // the files' texts now : what each has besides its entries (its comments) kept
  const split = splitByFile(
    keyText(key).value,
    key,
    homes,
    fallback,
    files.length ? files : [fallback],
    keyBuffers.value[key],
  );
  if (!split) return;
  keyBuffers.value[key] = split;
  keyJoined[key] = null;
  if (!(keySelected.value[key] in split)) keySelected.value[key] = Object.keys(split).sort()[0] || '';
}

// a file's text changed : the section's whole text joined again (a file not read : its text, so the
// warnings say why)
for (const key of Object.values(KEY_SECTIONS)) {
  watch(
    () => keyBuffers.value[key],
    (buffers) => {
      if (!keySplit(key)) return;
      const joined = joinFiles(buffers, key);
      const text = joined.error ? buffers[joined.file] : joined.text;
      keyJoined[key] = text;
      keyText(key).value = text;
    },
    { deep: true },
  );
  // the whole text changed otherwise (a revert of every section, a category added from a form) :
  // split again, each entry staying in its file
  watch(keyText(key), (text) => {
    if (!keySplit(key) || text === keyJoined[key]) return;
    splitKey(key, homesOf(keyBuffers.value[key], key));
  });
}

/**
 * The file of each category and constant, as the files have them now (the baseline's snapshot).
 *
 * Returns:
 *   object: { categories, constants : { name: file } } ; {} for a section with one text.
 */
function keyHomes() {
  const out = {};
  for (const key of Object.values(KEY_SECTIONS)) if (keySplit(key)) out[key] = homesOf(keyBuffers.value[key], key);
  return out;
}

/**
 * The text of each file saved whole (the baseline's snapshot : a comment typed is a change).
 *
 * Returns:
 *   object: { categories, constants : { file: text } } ; none for a section not saved whole.
 */
function keyFileTexts() {
  const out = {};
  for (const key of Object.values(KEY_SECTIONS)) if (keyRaw.value[key]) out[key] = keyBuffers.value[key];
  return out;
}

/**
 * What the save sends of the files : the file of each category and constant.
 *
 * Returns:
 *   object|undefined: { categories, constants } ; none when neither section has files.
 */
function savedHomes() {
  // an entry still in the base configuration ('') names no file ; a section saved whole sends none
  // (its files are written as they are, never by the configuration's save)
  const homes = Object.fromEntries(
    Object.entries(keyHomes())
      .filter(([key]) => !keyRaw.value[key])
      .map(([key, h]) => [key, Object.fromEntries(Object.entries(h).filter(([, file]) => file))]),
  );
  return Object.keys(homes).length ? homes : undefined;
}

/**
 * The text a section's editors show : the file open, or its one text.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: a writable computed.
 */
const keyEdit = (key) =>
  computed({
    get: () => (keySplit(key) ? (keyBuffers.value[key][keySelected.value[key]] ?? '') : keyText(key).value),
    set: (v) => {
      if (keySplit(key) && keySelected.value[key] in keyBuffers.value[key])
        keyBuffers.value[key][keySelected.value[key]] = v;
      else keyText(key).value = v;
    },
  });
const categoriesEdit = keyEdit('categories');
const constantsEdit = keyEdit('constants');
const keyEdits = { categories: categoriesEdit, constants: constantsEdit };

/**
 * The text a section's Visual tab edits : the entries of the file open (its value, under its top
 * key), written back into the file's text (withEntries : its comments, its other entries as they
 * are) ; the base configuration's text as it is.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: a writable computed.
 */
const keyVisual = (key) =>
  computed({
    get: () => {
      const file = keySplit(key) ? keySelected.value[key] : '';
      const text = keyEdits[key].value;
      if (!isFileText(file)) return text;
      // a file not read : its text, so the Visual tab says why
      const read = valueIn(text, key, file);
      if (read.error) return text;
      return read.value === undefined || read.value === null ? '' : YAML.stringify(read.value);
    },
    set: (v) => {
      const file = keySplit(key) ? keySelected.value[key] : '';
      const buffers = keyBuffers.value[key];
      if (!isFileText(file) || !(file in buffers)) {
        keyEdits[key].value = v;
        return;
      }
      // the rows' entries laid into the file's text : nothing written when they are the same
      const read = valueIn(v, key);
      if (read.error) return;
      const entries = entriesOf(read.value, key);
      const now = valueIn(buffers[file], key, file);
      if (!now.error && JSON.stringify(entriesOf(now.value, key)) === JSON.stringify(entries)) return;
      const next = withEntries(buffers[file], key, entries);
      if (next !== null && next !== buffers[file]) buffers[file] = next;
    },
  });
const categoriesVisual = keyVisual('categories');
const constantsVisual = keyVisual('constants');

// the section open, when it is one of the two
const keyTab = computed(() => KEY_SECTIONS[currentTab.value] || null);

/**
 * The explorer's rows of a section : each file, then its entries' names (null : not read).
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object[]: [{ file, names, unread }] ; one row (no file) for a section with one text.
 */
function keyFileRows(key) {
  if (!keySplit(key))
    return [
      { file: keyInfo.value[key]?.files?.[0] || '', names: namesIn(keyText(key).value, key) || [], unread: false },
    ];
  return Object.keys(keyBuffers.value[key])
    .sort()
    .map((file) => {
      const names = namesIn(keyBuffers.value[key][file], key, file);
      return { file, names: names || [], unread: names === null };
    });
}

/**
 * The explorer's rows of a section : its folders, each level's folders first then its files, by
 * name ; a folded folder hides what is under it, the search keeps the files whose path has it.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object[]: [{ type (folder or file), key, name, depth, file, unread }].
 */
function keyTreeRows(key) {
  const unread = new Map(keyFileRows(key).map((r) => [r.file || '', r.unread]));
  return treeRows([...unread.keys()], {
    collapsed: keyExplorers[key].collapsed.value,
    filter: treeFilter.value,
    root: keyRoot(key),
  }).map((row) => (row.type === 'file' ? { ...row, file: row.path, unread: unread.get(row.path) } : row));
}

/**
 * The explorer's root row of the categories or the constants (lib/fileTree.js explorerRoot) : in
 * their repository the deepest folder their files share, the repository at its root ; local
 * ones, the forms folder's own name. None while it is not known (the base configuration alone).
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object|null: { name, title, path }, or null.
 */
function keyRoot(key) {
  const own = keyOwnRoot(key);
  return own
    ? explorerRoot(
        keyFileRows(key).map((r) => r.file || ''),
        { roots: [own] },
      )
    : null;
}

/**
 * The own root of the categories or the constants (explorerRoot's) : their repository, else
 * their local folder ; null while not known.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   object|null: { prefix, repository, folder, path }.
 */
function keyOwnRoot(key) {
  const info = keyInfo.value[key];
  if (!info?.repository && !info?.path) return null;
  return { prefix: '', repository: info.repository || null, folder: '', path: info.path || '' };
}

/**
 * Where a new file of the categories or the constants goes by default (lib/fileTree.js
 * newItemFolder) : beside their files ; the first one of their repository in its categories/ or
 * constants/ folder ; local ones in their local folder.
 *
 * Args:
 *   key (string): categories or constants.
 *
 * Returns:
 *   string: the folder ('' : the top).
 */
function keyNewFolder(key) {
  const own = keyOwnRoot(key);
  if (!own) return '';
  // the base configuration's entry ('') is no file of theirs
  const paths = Object.keys(keyBuffers.value[key] || {}).filter(Boolean);
  return newItemFolder(paths, { roots: [own], convention: SECTION_FOLDERS[key] });
}

// the folders of a section under its root folded or unfolded at once (the header's double chevron)
const keyCollapseKeys = (key) =>
  treeFolders(
    keyFileRows(key).map((r) => r.file || ''),
    keyRoot(key)?.path || '',
  ).map((p) => `folder:${p}`);
const keyAllCollapsed = (key) => keyExplorers[key].allCollapsed(keyCollapseKeys(key));

// every name a section has, for a new one's
const keyNames = (key) => namesIn(keyText(key).value, key) || [];

/**
 * Opens a file of the section in its editors.
 *
 * Args:
 *   key (string): categories or constants.
 *   file (string): the file.
 */
function selectKeyFile(key, file) {
  if (keySplit(key)) keySelected.value[key] = file;
}

/**
 * Adds a new category or constant at the end of a file, and opens it.
 *
 * Args:
 *   key (string): categories or constants.
 *   file (string): the file ('' : the section's one text).
 */
function addKeyEntry(key, file) {
  if (!keySplit(key)) {
    const next = withEntry(keyText(key).value, key, keyNames(key));
    if (next === null) return toast.warning(t('designer.keyFiles.notRead'));
    keyText(key).value = next;
    return;
  }
  const next = withEntry(keyBuffers.value[key][file], key, keyNames(key), undefined, file);
  if (next === null) return toast.warning(t('designer.keyFiles.notRead'));
  keyBuffers.value[key][file] = next;
  keySelected.value[key] = file;
}

/**
 * A new file of the section, with a new entry in it : a file is only written while it holds one.
 *
 * Args:
 *   key (string): categories or constants.
 *   name (string): the file, relative to the repository.
 *
 * Returns:
 *   boolean: true when it was made.
 */
function addKeyFile(key, name) {
  if (name in keyBuffers.value[key]) {
    toast.error(t('designer.newFileExists'));
    return false;
  }
  // the first file of their own : the base configuration's entries go to their own file
  // (categories.yaml, constants.yaml ; in a repository in its categories/ or constants/ folder,
  // keyNewFolder), the base no longer giving them once saved
  if ('' in keyBuffers.value[key]) {
    const next = { ...keyBuffers.value[key] };
    const dir = keyNewFolder(key);
    const own = dir ? `${dir}/${key}.yaml` : `${key}.yaml`;
    // the base configuration's text (the value alone) as a file's : under its top key
    const read = valueIn(next[''], key);
    next[own] = read.error ? next[''] : textOf(entriesOf(read.value, key), key, own);
    delete next[''];
    keyBuffers.value[key] = next;
    keySelected.value[key] = own;
    if (name === own) return true;
  }
  keyBuffers.value[key] = { ...keyBuffers.value[key], [name]: '' };
  addKeyEntry(key, name);
  return true;
}

/**
 * Deletes a file of the section with its entries (after its confirmation).
 *
 * Args:
 *   key (string): categories or constants.
 *   file (string): the file.
 */
function deleteKeyFile(key, file) {
  const next = { ...keyBuffers.value[key] };
  delete next[file];
  // the last file : left there, empty (the section keeps a file to write a new one to)
  if (!Object.keys(next).length) next[file] = '';
  keyBuffers.value[key] = next;
  if (!(keySelected.value[key] in next)) keySelected.value[key] = Object.keys(next).sort()[0] || '';
}

// the two sections read only : as their editors
const keyReadOnly = computed(() => !(lock.value && lock.value.match) || configTemplated.value || !canDesignForms.value);

/**
 * Opens the New file dialog for the categories or the constants : a file in a new folder, or at the
 * root. Their entries kept in one text (no repository holds them, or config.yaml of before) : said
 * instead.
 *
 * Args:
 *   folder (boolean): true : the name starts in a new folder.
 */
function openKeyNewFile(folder) {
  const key = keyTab.value;
  if (!keySplit(key)) {
    toast.warning(
      t(keyInfo.value[key]?.repository ? 'designer.keyFiles.oneFile' : 'designer.keyFiles.needsRepository'),
    );
    return;
  }
  const dir = keyNewFolder(key);
  const at = dir ? `${dir}/` : '';
  newFileName.value = folder ? `${at}new-folder/${key}.yaml` : at;
  showNewFile.value = true;
}

// the file of a section to delete, with its entries
const keyFileToDelete = ref(null);
function confirmDeleteKeyFile(key, file) {
  keyFileToDelete.value = { key, file };
  fileToDelete.value = file;
  action.value = 'deleteFile';
}

// methods

async function loadForms() {
  loadFailed.value = false;
  try {
    const formConfig = await Form.loadAll();
    forms.value = {};
    formMeta.value = {};
    // Drag order belongs to the document that was on screen, and form ids are POSITIONAL
    // (form_0, form_1, ...) so they are reused by the next load. Keeping the map across a
    // reload therefore applied one document's ordering to a different one - silently
    // rearranging forms the user never touched, including after a discard.
    formOrderMap.value = {};
    categories.value = YAML.stringify(formConfig.categories);
    roles.value = YAML.stringify(formConfig.roles);
    if (formConfig.constants) {
      constants.value = YAML.stringify(formConfig.constants);
    }
    // where the categories and the constants are, each file's text (before the baseline : a load is
    // never a change)
    await loadKeyFiles();
    formConfig.forms.forEach((f, i) => {
      const id = `form_${i}`;
      // readOnly : a subform a form of the user's uses, none of their roles in its own (the role
      // option designAllForms off) - shown, not saved (the server refuses it)
      formMeta.value[id] = { source: f.source, repository: f.repository, readOnly: !!f.readOnly };
      delete f.source;
      delete f.repository;
      delete f.readOnly;
      forms.value[id] = YAML.stringify(f);
    });
    selectDefaultForm();
    for (const source of files.value) {
      collapsedPaths.value.add(`file:${source || '__base__'}`);
    }
    const sel = idmapping.value.find((x) => x.id === currentForm.value);
    if (sel) {
      collapsedPaths.value.delete(`file:${sel.source || '__base__'}`);
    }
    loaded.value = true;
    // the freshly loaded content is the clean baseline (only on success, so a
    // failed/partial load doesn't mark a blank designer as "clean" and saveable)
    setDirtyBaseline();
  } catch (err) {
    // a (re)load failed after the content was cleared : don't leave a blank
    // editor paired with a stale baseline (that reads as dirty and would let a
    // save overwrite the repo with empty content). Drop back to the not-loaded
    // state with no baseline, so the editor is hidden and Save stays disabled.
    loaded.value = false;
    dirtyBaseline.value = null;
    loadFailed.value = true;
    toast.error(Helpers.parseAxiosResponseError(err, t('designer.loadFailed')));
  }
}

// the user turning the designer off : their lock going free is no lock left behind to take back
const releasing = ref(false);

async function loadLock() {
  try {
    const before = lock.value;
    lock.value = await Lock.get();
    // ours a moment ago, free now : it was left behind (the computer asleep past
    // LOCK_STALE_SECONDS, server/src/models/lock.model.js) and nobody took it - taken back, so
    // the edits open here go on ; somebody else's by now shows who
    //
    // Unless an admin released it (the server says so, and by whom) : taking it back then
    // undid their release within seconds. Say so instead, and leave it free.
    if (before?.match && lock.value?.free && lock.value?.released) {
      toast.warning(t('designer.lockReleasedBy', { name: lock.value.released.by || '?' }));
    } else if (before?.match && lock.value?.free && !releasing.value) {
      try {
        await Lock.set();
        lock.value = await Lock.get();
      } catch {
        // taken meanwhile : the next read shows who
      }
    }
    lockError.value = '';
    // the header's Designer link shows the lock too : keep it in step with this poll
    store.designerLock = lock.value;
  } catch (err) {
    if (err?.response?.status === 403 && err?.response?.data?.error) {
      lockError.value = err.response.data.error;
    } else {
      toast.error(err.message);
    }
  } finally {
    lockRead.value = true;
  }
}

async function loadBackups() {
  try {
    backups.value = await Backup.load();
  } catch (err) {
    toast.error(err.message);
  }
}

function selectDefaultForm() {
  // the first form the explorer lists, as every section opens on its first item
  // (config/fileExplorer.js firstExplorerFile) : the first file's, its folders first
  const firstSource = firstExplorerFile(files.value.map((source) => source || ''));
  currentForm.value =
    idmapping.value.find((m) => (m.source || '') === firstSource)?.id || idmapping.value[0]?.id || null;
  // the form the address names (/designer/forms/<form>)
  const slug = addressOf(route.params).form;
  // its exact name first, then the first of that slug, then its 7.2 address (a bookmark)
  const f = slug ? findBySlug(slug, idmapping.value) : null;
  if (f) {
    currentForm.value = f.id;
  }
}

function isCurrentTab(name) {
  return currentTab.value == name;
}

function selectTab(name) {
  if (projectFiles.value?.dirty && name !== currentTab.value) {
    projectFiles.value.leave(() => selectTab(name));
    return;
  }
  // an RTE image with changes : asked first too
  if (rteSection.value?.dirty && name !== currentTab.value) {
    rteSection.value.leave(() => {
      rteSection.value = null;
      selectTab(name);
    });
    return;
  }
  currentTab.value = name;
}

// the page title : the open view's name and icon once the designer is started (the lock ours) ;
// before that, or while somebody else holds it, the designer alone, as the header names it (the section, so the title is not Designer ›
// Designer)
const pageTitle = computed(() => {
  if (!lock.value?.match) return { title: t('nav.designer'), icon: 'pen-to-square' };
  const tab = tabs.find((x) => x.name === currentTab.value);
  return tab ? { title: tab.label(), icon: tab.icon } : { title: t('nav.designer'), icon: 'pen-to-square' };
});

// once it runs, the title names everything its address does, each step a link : the view, the
// form in the forms view, the editor - Designer › Forms › Approval demo › Preview (the section
// first, AppSettings)
const titleCrumbs = computed(() => {
  if (!lock.value?.match) return [];
  const tab = tabs.find((x) => x.name === currentTab.value);
  if (!tab) return [];
  const formName = currentTab.value === 'Forms' ? currentFormName.value : '';
  const steps = [{ title: tab.label(), icon: tab.icon, to: designerPath(tab.name) }];
  if (formName) steps.push({ title: formName, icon: 'file-lines', to: designerPath(tab.name, formName) });
  const editor = {
    yaml: ['YAML', 'code'],
    visual: [t('designer.visual'), 'table-list'],
    preview: [t('designer.preview'), 'eye'],
  };
  const [label, icon] = editor[editorView.value] || editor.yaml;
  steps.push({ title: label, icon, to: designerPath(tab.name, formName, editorView.value) });
  return steps;
});

// the line under the title describes the open view once the designer is started, and
// what the designer is for until then
const tabDescription = computed(() => {
  if (!lock.value?.match) return t('designer.offDescription');
  return tabs.find((tab) => tab.name === currentTab.value)?.description() || '';
});

// the left menu : one entry per view ; until the designer is started (locked) the entries
// are shown greyed out, so it is clear what the designer holds but nothing can be opened
const sidebarSections = computed(() => {
  // started : the lock is ours ; free or somebody else's, the sections are greyed out
  const started = !!lock.value?.match;
  return [
    {
      title: '',
      items: sortedTabs.value.map((tab) => ({
        title: tab.label(),
        icon: tab.icon,
        active: started && isCurrentTab(tab.name),
        disabled: !started,
        action: () => selectTab(tab.name),
      })),
    },
  ];
});

function isCurrentForm(id) {
  return currentForm.value == id;
}

function selectForm(id) {
  // select the form by id
  currentForm.value = id;
  // get the name and update the route
  if (currentFormName.value) {
    // its address, the rest of it kept
    const query = { ...route.query };
    const path = designerPath('Forms', currentFormName.value, editorView.value);
    // the form is chosen already : the route watcher must not choose another of the same slug
    markDesignerAddress(path);
    router
      .push({ path, query })
      .then(clearFailedDesignerAddress)
      .catch(() => (designerAddress = null));
  }
}

// once the designer runs and its forms are read : first the editor its address names, then the
// address follows the open view, form and editor - in that order, or the address would be
// rewritten to the YAML before its own editor was shown
const addressApplied = ref(false);
watch([loaded, () => !!lock.value && !lock.value.free], ([isLoaded, started]) => {
  if (!isLoaded || !started) {
    addressApplied.value = false;
    return;
  }
  if (addressApplied.value) return;
  applyEditor(addressOf(route.params).editor);
  addressApplied.value = true;
});
watch([currentTab, currentFormName, editorView, addressApplied], ([tab, formName, editor, applied]) => {
  if (!applied) return;
  const path = designerPath(tab, formName, editor);
  if (route.path !== path) {
    // the address follows the designer here : the route watcher must not switch forms for it
    markDesignerAddress(path);
    router
      .replace({ path, query: route.query })
      .then(clearFailedDesignerAddress)
      .catch(() => (designerAddress = null));
  }
});
// ─── read-only subforms ─────────────────────────────────────────────────────────
// a subform a form of the user's uses, none of their roles in its own (the role option
// designAllForms off) : shown, never deleted nor moved - the server keeps it as stored, so the
// designer would say saved while it is back on the next load
const readOnlyForm = (id) => !!formMeta.value[id]?.readOnly;
// a file holding one : not renamed, moved nor deleted (its read-only subform would stay behind)
const fileHoldsReadOnly = (source) =>
  Object.keys(forms.value).some((id) => formMeta.value[id]?.source === source && readOnlyForm(id));
// a folder holding such a file : not deleted
const folderHoldsReadOnly = (folder) =>
  files.value.some((s) => s && s.startsWith(folder + '/') && fileHoldsReadOnly(s));

/**
 * Refuses a change to a read-only subform (or a file or folder holding one), said in a toast.
 *
 * Args:
 *   held (boolean): whether the target is or holds a read-only subform.
 *
 * Returns:
 *   boolean: true when it is refused.
 */
function refusedReadOnly(held) {
  if (held) toast.warning(t('designer.subformReadOnly'));
  return held;
}

function deleteForm(id) {
  if (refusedReadOnly(readOnlyForm(id))) return;
  selectForm(id);
  action.value = 'delete';
}

// the forms explorer : its rows folded, and its search (its magnifying glass) : the forms and
// files whose name has it (composables/useExplorer.js)
const formsExplorer = useExplorer();
const { collapsed: collapsedPaths, isCollapsed, toggle: toggleCollapse, filter: treeFilter } = formsExplorer;
// the categories' and the constants' explorers : their own folders folded, the forms' search
const keyExplorers = {
  categories: useExplorer({ searchOf: formsExplorer }),
  constants: useExplorer({ searchOf: formsExplorer }),
};

// the search on the title line, as every page's : it searches the YAML open (a form's, a file's,
// the categories' or the constants'), usable on the YAML tab once the designer is mine ; another
// section or tab starts with it empty
const editorSearch = ref('');
watch(currentTab, () => (editorSearch.value = ''));
watch(editorView, (view) => {
  if (view !== 'yaml') editorSearch.value = '';
});
// the search in the editor open (a form's YAML, a file's) : every match highlighted, the first one
// from the cursor selected and scrolled to the middle ; again when another form or file opens
// (once read)
let markTimer = null;
function markSearch() {
  const editor = activeEditor.value;
  if (!editor?.session || projectFiles.value?.busy) return;
  const q = editorSearch.value.trim();
  const re = q.length >= 2 ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  editor.session.highlight(re);
  editor.renderer.updateBackMarkers();
  if (!re) return;
  editor.find(q, { caseSensitive: false, wrap: true, skipCurrent: false });
  // the match in the editor's middle, not on its last line
  editor.renderer.scrollCursorIntoView(null, 0.5);
  // the lines from their start while the match fits the width : no sideways scroll that cuts the
  // beginning of every line for a match near the right edge
  const end = editor.getSelectionRange().end;
  const right = editor.renderer.$cursorLayer.getPixelPosition(end, false).left;
  if (right + editor.renderer.characterWidth * 2 < editor.renderer.$size.scrollerWidth) {
    editor.renderer.scrollToX(0);
  }
}
watch(
  [
    editorSearch,
    activeEditor,
    currentForm,
    editorView,
    () => projectFiles.value?.selected,
    () => projectFiles.value?.busy,
  ],
  () => {
    clearTimeout(markTimer);
    markTimer = setTimeout(markSearch, 300);
  },
);
onBeforeUnmount(() => clearTimeout(markTimer));
// the designer turned off (its trees gone, the searches disabled) : the searches emptied with them
watch(
  () => !!lock.value?.match,
  (ours) => {
    if (!ours) {
      treeFilter.value = '';
      editorSearch.value = '';
    }
  },
);

// every collapsible row of the tree : the files (a file holds its forms) and the
// folders. Derived from the sources/folders themselves, so a key of a file that
// is gone never keeps the toggle in the wrong state.
const allTreeKeys = computed(() => {
  const keys = files.value.map((s) => `file:${s || '__base__'}`);
  // the folders under the root (the root stays open, its top level shown)
  for (const f of treeFolders(files.value, formsRoot.value?.path || '')) keys.push(`folder:${f}`);
  return keys;
});
const allTreeCollapsed = computed(() => formsExplorer.allCollapsed(allTreeKeys.value));

const dragFormId = ref(null);
const formOrderMap = ref({});
const dropTargetId = ref(null);

function onDragStart(id, event) {
  // a read-only subform stays in its file
  if (readOnlyForm(id)) {
    event.preventDefault();
    return;
  }
  dragFormId.value = id;
  event.dataTransfer.effectAllowed = 'move';
}

function onDropOnFile(targetSource, event) {
  event.preventDefault();
  const id = dragFormId.value;
  if (!id || !forms.value[id]) return;
  if (formMeta.value[id]?.source === targetSource) return;
  if (!formMeta.value[id]) formMeta.value[id] = {};
  formMeta.value[id].source = targetSource;
  dragFormId.value = null;
  dropTargetId.value = null;
}

function onDropOnForm(targetId, event) {
  event.preventDefault();
  event.stopPropagation();
  const dragId = dragFormId.value;
  dropTargetId.value = null;
  if (!dragId || dragId === targetId) {
    dragFormId.value = null;
    return;
  }
  const dragMap = idmapping.value.find((x) => x.id === dragId);
  const targetMap = idmapping.value.find((x) => x.id === targetId);
  if (!dragMap || !targetMap) {
    dragFormId.value = null;
    return;
  }
  if (dragMap.source !== targetMap.source) {
    if (!formMeta.value[dragId]) formMeta.value[dragId] = {};
    formMeta.value[dragId].source = targetMap.source;
    dragFormId.value = null;
    return;
  }
  const key = dragMap.source ?? '__base__';
  let order = formOrderMap.value[key];
  if (!order) {
    order = formnames(dragMap.source).map((f) => f.id);
  } else {
    order = [...order];
  }
  const fromIdx = order.indexOf(dragId);
  if (fromIdx >= 0) order.splice(fromIdx, 1);
  const insertIdx = order.indexOf(targetId);
  order.splice(insertIdx >= 0 ? insertIdx : order.length, 0, dragId);
  formOrderMap.value = { ...formOrderMap.value, [key]: order };
  dragFormId.value = null;
}

function onFormDragOver(targetId, event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  dropTargetId.value = targetId;
}

function onDragOver(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
}

const ctxMenu = ref({ show: false, x: 0, y: 0, target: null });
const showRenameModal = ref(false);
const renameValue = ref('');
const renameSource = ref(null);
const showMoveModal = ref(false);
const moveFormId = ref(null);
const moveTarget = ref('');

function openContextMenu(event, target) {
  event.preventDefault();
  ctxMenu.value = { show: true, x: event.clientX, y: event.clientY, target };
}

function closeContextMenu() {
  ctxMenu.value = { ...ctxMenu.value, show: false };
}

function ctxRenameFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  // the base file is not a file on disk (see confirmDeleteFile) : renaming it
  // would move every base form into a named file, which is not a rename
  if (!source || refusedReadOnly(fileHoldsReadOnly(source))) return;
  renameSource.value = source;
  renameValue.value = source;
  showRenameModal.value = true;
}

// Move a file's manual drag ordering with the file.
//
// formOrderMap is keyed by the file source, and nothing re-keyed it when a file was
// renamed or moved to a folder - every form's source was rewritten while the map kept
// the old key. explicitOrder(newName) was then null, so the tree snapped straight back
// to alphabetical and the save order silently fell back to document order: a manual
// ordering was lost with no message, and the stale entry stayed in the map for ever.
function moveFormOrder(oldSource, newSource) {
  const from = oldSource ?? '__base__';
  const to = newSource ?? '__base__';
  if (from === to) return;
  const order = formOrderMap.value[from];
  const next = { ...formOrderMap.value };
  delete next[from];
  if (order) next[to] = order;
  formOrderMap.value = next;
}

function doRenameFile() {
  const newName = (renameValue.value || '').trim();
  // the base file has no filename to rename (see ctxRenameFile)
  if (!renameSource.value || !newName || newName === renameSource.value) {
    showRenameModal.value = false;
    return;
  }
  if (!/^[A-Za-z0-9_./-]+\.(yaml|yml)$/.test(newName)) {
    toast.error(t('designer.newFileInvalid'));
    return;
  }
  moveFormOrder(renameSource.value, newName);
  for (const id of Object.keys(forms.value)) {
    if (formMeta.value[id]?.source === renameSource.value) {
      formMeta.value[id].source = newName;
    }
  }
  showRenameModal.value = false;
}

// A form name must be unique across the whole config (the designer warns
// otherwise), so a copy gets the first free '<name> (copy)' / '(copy N)'.
// `taken` carries the names handed out earlier in the same operation : a file
// copy renames several forms before any of them exists.
function uniqueFormName(baseName, taken = []) {
  let name = `${baseName} (copy)`;
  let counter = 2;
  while (idmapping.value.some((x) => x.name === name) || taken.includes(name)) {
    name = `${baseName} (copy ${counter++})`;
  }
  return name;
}

// The filename of a copy. Parentheses and spaces are not allowed in a forms
// filename (addFile pins the shape), hence '-copy' rather than ' (copy)'.
function uniqueFileName(source) {
  const dot = source.lastIndexOf('.');
  const base = dot > 0 ? source.slice(0, dot) : source;
  const ext = dot > 0 ? source.slice(dot) : '.yaml';
  let name = `${base}-copy${ext}`;
  let counter = 2;
  while (files.value.includes(name)) name = `${base}-copy-${counter++}${ext}`;
  return name;
}

// the next free internal id ; the ids are only a handle on the buffer, the file
// a form belongs to lives in formMeta
function nextFormId() {
  let idx = Object.keys(forms.value).length;
  while (forms.value[`form_${idx}`]) idx++;
  return `form_${idx}`;
}

function ctxDuplicateForm() {
  const srcId = ctxMenu.value.target.id;
  closeContextMenu();
  if (!forms.value[srcId]) return;
  try {
    const parsed = YAML.parse(forms.value[srcId]);
    parsed.name = uniqueFormName(parsed.name || 'Form');
    const newId = nextFormId();
    formMeta.value[newId] = { ...formMeta.value[srcId] };
    forms.value[newId] = YAML.stringify(parsed);
    currentForm.value = newId;
  } catch (err) {
    toast.error(t('designer.badYamlDuplicate'));
  }
}

// Duplicate a whole file : a copy of every form it holds, under a free filename
// and with free form names. Written through the document api, so the comments of
// the originals travel along (unlike the form-level duplicate, which predates
// those helpers and round-trips through parse/stringify).
function ctxDuplicateFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  if (busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  // the base file is not a file on disk (see confirmDeleteFile) : there is
  // nothing to copy it to
  if (!source) return;
  const formIds = Object.keys(forms.value).filter((id) => formMeta.value[id]?.source === source);
  if (formIds.length === 0) return;
  const newSource = uniqueFileName(source);
  const taken = [];
  let failed = 0;
  let firstId = null;
  for (const srcId of formIds) {
    const doc = parseDocOrNull(forms.value[srcId]);
    if (!doc || !YAML.isMap(doc.contents)) {
      failed++;
      continue;
    }
    const baseName = doc.get('name');
    const copyName = uniqueFormName(typeof baseName === 'string' && baseName ? baseName : 'Form', taken);
    taken.push(copyName);
    doc.set('name', copyName);
    const newId = nextFormId();
    formMeta.value[newId] = { source: newSource };
    forms.value[newId] = doc.toString();
    if (!firstId) firstId = newId;
  }
  if (firstId) {
    collapsedPaths.value.delete(`file:${newSource}`);
    selectForm(firstId);
  }
  if (failed > 0) toast.warning(t('designer.badYamlDuplicate'));
  if (firstId) toast.success(t('designer.fileDuplicated', { file: newSource }));
}

function ctxMoveToFile() {
  if (refusedReadOnly(readOnlyForm(ctxMenu.value.target.id))) {
    closeContextMenu();
    return;
  }
  moveFormId.value = ctxMenu.value.target.id;
  const currentSource = idmapping.value.find((x) => x.id === moveFormId.value)?.source;
  moveTarget.value = files.value.find((f) => f !== currentSource) || '';
  closeContextMenu();
  showMoveModal.value = true;
}

function ctxAddFormToFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  addForm(source);
}

function ctxDownloadFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  const formIds = Object.keys(forms.value).filter((id) => formMeta.value[id]?.source === source);
  const content = formIds.map((id) => forms.value[id]).join('\n---\n');
  if (!content) return;
  const blob = new Blob([content], { type: 'text/yaml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = source || 'forms.yaml';
  a.click();
  URL.revokeObjectURL(url);
}

const fileToDelete = ref(null);

function confirmDeleteFile(source) {
  // the base file is not a file on disk (the forms without a `source` live in
  // the main config) : there is nothing to delete, so don't open a modal whose
  // Delete button would do nothing
  if (!source || refusedReadOnly(fileHoldsReadOnly(source))) return;
  fileToDelete.value = source;
  action.value = 'deleteFile';
}

function doDeleteFile() {
  // a file of the categories or the constants
  if (keyFileToDelete.value) {
    deleteKeyFile(keyFileToDelete.value.key, keyFileToDelete.value.file);
    keyFileToDelete.value = null;
    fileToDelete.value = null;
    action.value = null;
    return;
  }
  const source = fileToDelete.value;
  // never leave the modal open on a Delete that can't do anything
  if (!source) {
    action.value = null;
    return;
  }
  const formIds = Object.keys(forms.value).filter((id) => formMeta.value[id]?.source === source);
  if (formIds.length) {
    formIds.forEach((id) => {
      delete forms.value[id];
      delete formMeta.value[id];
    });
    selectDefaultForm();
  }
  fileToDelete.value = null;
  action.value = null;
}

function ctxDeleteFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  confirmDeleteFile(source);
}

const showMoveFileModal = ref(false);
const moveFileSource = ref(null);
const moveFileTarget = ref('');

const moveFileFolderOptions = computed(() => {
  if (!moveFileSource.value) return [];
  const currentFolder = moveFileSource.value.includes('/')
    ? moveFileSource.value.substring(0, moveFileSource.value.lastIndexOf('/'))
    : '';
  const opts = [{ value: '', label: '/ (root)' }];
  for (const f of folders.value) {
    if (f !== currentFolder) opts.push({ value: f, label: f });
  }
  return opts;
});

function ctxMoveFileToFolder() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  // the base file has no file to move (see confirmDeleteFile)
  if (!source || refusedReadOnly(fileHoldsReadOnly(source))) return;
  moveFileSource.value = source;
  const currentFolder = source.includes('/') ? source.substring(0, source.lastIndexOf('/')) : '';
  moveFileTarget.value = folders.value.find((f) => f !== currentFolder) || '';
  showMoveFileModal.value = true;
}

function doMoveFileToFolder() {
  const source = moveFileSource.value;
  if (source == null) return;
  const fileName = source.includes('/') ? source.substring(source.lastIndexOf('/') + 1) : source;
  const newSource = moveFileTarget.value ? `${moveFileTarget.value}/${fileName}` : fileName;
  if (newSource === source) {
    showMoveFileModal.value = false;
    return;
  }
  moveFormOrder(source, newSource);
  for (const id of Object.keys(forms.value)) {
    if (formMeta.value[id]?.source === source) {
      formMeta.value[id].source = newSource;
    }
  }
  showMoveFileModal.value = false;
  moveFileSource.value = null;
}

function openNewFileInFolder(folder) {
  // the root at the top of the files : its new file at the top too
  newFileName.value = folder ? `${folder}/` : '';
  showNewFile.value = true;
}

function confirmDeleteFolder(folder) {
  const sources = files.value.filter((s) => s && s.startsWith(folder + '/'));
  if (!sources.length || refusedReadOnly(folderHoldsReadOnly(folder))) return;
  fileToDelete.value = folder;
  action.value = 'deleteFolder';
}

function doDeleteFolder() {
  const folder = fileToDelete.value;
  if (!folder) return;
  const sources = files.value.filter((s) => s && s.startsWith(folder + '/'));
  for (const source of sources) {
    const formIds = Object.keys(forms.value).filter((id) => formMeta.value[id]?.source === source);
    formIds.forEach((id) => {
      delete forms.value[id];
      delete formMeta.value[id];
    });
  }
  selectDefaultForm();
  fileToDelete.value = null;
  action.value = null;
}

function ctxAddFileToFolder() {
  const folder = ctxMenu.value.target.path;
  closeContextMenu();
  openNewFileInFolder(folder);
}

function ctxDeleteFolder() {
  const folder = ctxMenu.value.target.path;
  closeContextMenu();
  confirmDeleteFolder(folder);
}

function ctxDeleteFormFromMenu() {
  const id = ctxMenu.value.target.id;
  closeContextMenu();
  deleteForm(id);
}

function doMoveToFile() {
  showMoveModal.value = false;
  if (!moveFormId.value || !forms.value[moveFormId.value]) return;
  if (!formMeta.value[moveFormId.value]) formMeta.value[moveFormId.value] = {};
  if (moveTarget.value) formMeta.value[moveFormId.value].source = moveTarget.value;
  else delete formMeta.value[moveFormId.value].source;
}

const moveFileOptions = computed(() => {
  if (!moveFormId.value) return [];
  const currentSource = idmapping.value.find((x) => x.id === moveFormId.value)?.source;
  return files.value.filter((f) => f !== currentSource).map((f) => ({ value: f, label: f || t('designer.baseFile') }));
});

function addForm(file) {
  // add a new form to the forms list
  // check if the form "New Form" already exists

  if (idmapping.value.find((x) => x.name == 'New Form')) {
    toast.error(t('designer.newFormExists'));
    return false;
  }

  let idx = Object.keys(forms.value).length;
  while (forms.value[`form_${idx}`]) idx++;
  const id = `form_${idx}`;
  formMeta.value[id] = { source: file };
  forms.value[id] = YAML.stringify({ ...formTemplate });
  currentForm.value = id;
  collapsedPaths.value.delete(`file:${file || '__base__'}`);
  return true;
}

function doDeleteForm() {
  // delete the form by id from forms list. Keyed on the id, not on the name : a
  // form whose yaml doesn't parse has no name of its own (currentFormName falls
  // back to the internal id) and deleting it is exactly what is wanted then.
  if (currentForm.value) {
    delete forms.value[currentForm.value];
    delete formMeta.value[currentForm.value];
    // select default form
    selectDefaultForm();
  }
  action.value = null;
}

function restore() {
  // start from no selection : a leftover pick from a previous open points at a
  // backup that a restore since then may have replaced
  backupToRestore.value = null;
  action.value = 'restore';
}

// Key-sorted JSON, so two documents can be compared for STRUCTURE regardless of the
// order their keys happen to be written in.
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value ?? null);
}

/**
 * Build the config document the save posts, KEEPING the comments the user typed.
 *
 * This used to be YAML.stringify() over the parsed objects, so every comment, blank line
 * and anchor in the editor was dropped by every save - including comments that were in
 * the file before the designer ever opened it. The visual editors (categories, roles,
 * constants) go out of their way to preserve them through the document API; the
 * designer's own save silently threw them away.
 *
 * The yaml library keeps comments on the nodes it parses, and a node can be re-hosted in
 * another document, so each section and each form is parsed as a DOCUMENT and its
 * contents node is placed into the outer one. `source` and `repository` are injected the
 * same way (doc.set on the parsed node), because the server routes each form to its file
 * by those and the editor buffers do not carry them.
 *
 * The result is then re-parsed and compared, key-sorted, against the object assembly this
 * replaced. Any difference at all - an unparsable buffer, an anchor that does not survive
 * re-hosting, anything unforeseen - falls back to that assembly. Losing comments is a
 * papercut; writing a structurally different config would be data loss, so the fallback
 * is what makes this safe to do at all.
 */
function assembleFormsPlain() {
  return YAML.stringify({
    categories: categoriesObj.value,
    roles: rolesObj.value,
    constants: constantsObj.value,
    forms: formsObj.value,
  });
}

function assembleForms() {
  const plain = assembleFormsPlain();
  try {
    const sources = [];
    for (const m of idmapping.value) if (!sources.includes(m.source)) sources.push(m.source);
    const orderedIds = sources.flatMap((s) => formIdsForSave(s));
    for (const id of Object.keys(forms.value)) if (!orderedIds.includes(id)) orderedIds.push(id);

    const out = new YAML.Document({});
    const section = (raw, fallback) => {
      const doc = YAML.parseDocument(raw ?? '');
      if (doc.errors.length || doc.contents == null) return out.createNode(fallback);
      return doc.contents;
    };
    out.set('categories', section(categories.value, categoriesObj.value));
    out.set('roles', section(roles.value, rolesObj.value));
    out.set('constants', section(constants.value, constantsObj.value));

    const seq = out.createNode([]);
    for (const id of orderedIds) {
      const doc = YAML.parseDocument(forms.value[id] ?? '');
      if (doc.errors.length || doc.contents == null) return plain; // an unparsable form: use the safe path
      const meta = formMeta.value[id];
      if (meta?.source) doc.set('source', meta.source);
      if (meta?.repository) doc.set('repository', meta.repository);
      seq.items.push(doc.contents);
    }
    out.set('forms', seq);

    const text = out.toString();
    // structural equality or nothing
    if (canonicalJson(YAML.parse(text)) !== canonicalJson(YAML.parse(plain))) return plain;
    return text;
  } catch {
    return plain;
  }
}

function resetAction() {
  action.value = null;
  nextAction.value = false; // clear any pending callback so a later flow can't fire a stale one
}

// somebody took or released the lock (here, in another tab, on another node) : shown at once
useLiveEvent('designer', () => {
  if (!busy.value) loadLock();
});

/**
 * Releases somebody else's lock, as an admin, once confirmed : for a lock its holder cannot
 * release any more (gone, or away) ; their unsaved changes are lost.
 */
function forceRelease() {
  action.value = 'forceRelease';
  nextAction.value = async (proceed) => {
    resetAction();
    if (!proceed) return;
    try {
      await Lock.forceRelease();
    } catch (err) {
      toast.error(err.message);
    }
    await loadLock();
  };
}

async function setLock(proceed = true) {
  if (!proceed) {
    resetAction();
    return;
  }
  try {
    loaded.value = false;
    lockLoading.value = true;
    await Lock.set(true);
    await loadLock();
    await loadForms();
    await loadBackups();
  } catch (err) {
    toast.error(err.message);
    // Read who holds it now rather than clearing it : `lock = undefined` left the YAML
    // editors (readonly only for a templated config) editable with no lock at all, and the
    // next save answered 423. The real lock read back shows "locked by" and keeps every
    // editor read-only.
    await loadLock();
    // `loaded` is only ever set back to true inside loadForms(), which is never reached
    // when Lock.set throws - and the panel renders a spinner while `lock && !lock.free &&
    // !loaded`. So losing a race for the lock (someone else took it between the 5s poll
    // and the click, answered 423) left an endless spinner that only a page reload
    // cleared. Restore it here: the buffers are still in memory and must stay reachable.
    loaded.value = true;
  } finally {
    lockLoading.value = false;
  }
}

async function restoreBackup() {
  // the button is disabled without a selection ; keep the guard anyway, there is
  // nothing to restore from and dereferencing it throws
  if (!backupToRestore.value?.file) {
    toast.warning(t('designer.selectBackupFirst'));
    return;
  }
  // Confirm first when there are unsaved edits, exactly as pullAndReload does.
  //
  // loadAll() replaces every buffer, so restoring a backup threw away whatever was in the
  // editor with no prompt at all - while the sibling operation that does the same thing
  // from a repository goes through withReloadConfirm. (withReloadConfirm is a function
  // declaration, so calling it from above its definition is fine.)
  withReloadConfirm(async () => {
    try {
      await Backup.restore(backupToRestore.value.file, backupBeforeRestore.value);
      toast.success(t('designer.backupRestored'));
      await loadAll();
      action.value = null;
    } catch (err) {
      toast.error(err.message);
    }
  });
}

/**
 * The lock switch is STATE driven, not DOM driven.
 *
 * It is bound with :checked (one way) and a @change handler, so the browser flips the box
 * itself and Vue only re-renders if `lock.match` actually changes. Cancel the unsaved
 * changes confirmation, or let the request fail, and the box stayed flipped while the lock
 * was untouched - the designer then read "Locked by me" with no lock, and the next save
 * answered 423 for no visible reason.
 *
 * Putting the DOM back immediately makes the real lock state the only thing that can move
 * the switch: the reload inside setLock/deleteLock re-renders it once the answer is known.
 */
function onLockToggle(event) {
  const held = !!lock.value?.match;
  if (event?.target) event.target.checked = held;
  if (held) releaseLock();
  else setLock();
}

async function releaseLock() {
  try {
    // with unsaved changes, releasing the designer leaves them : asked first, as leaving the page
    if (isDirty.value) {
      if (await askToLeaveForms()) await deleteLock();
      return;
    }
    // if not dirty, just release the lock
    await deleteLock();
  } catch (err) {
    toast.error(err.message);
    // the lock as it really is now, not a cleared one (see setLock)
    await loadLock();
  }
}

async function deleteLock(proceed = true) {
  if (!proceed) {
    resetAction();
    return;
  }
  try {
    // release the lock and reload the data ; released on purpose : never taken back (loadLock)
    loaded.value = false;
    releasing.value = true;
    await Lock.release();
    lock.value = { free: true };
    await loadAll();
  } catch (err) {
    toast.error(err.message);
    // the lock as it really is now, not a cleared one (see setLock)
    await loadLock();
    // same as setLock : a failed release must not leave the editor behind a spinner with
    // the in-memory buffers unreachable
    loaded.value = true;
  } finally {
    releasing.value = false;
  }
}

// forms repositories (issue #414) : the forms live in git, the designer
// saves into the working trees and 'Push to repo' commits & pushes them
const formsRepos = ref([]);
// where the forms are ([{ repository (null : local), folder (in it : 'forms' or ''), path }]) : the
// forms explorer's root row
const formsFolders = ref([]);
// the forms repositories read at least once : until then, none does not mean the local mode
const formsReposKnown = ref(false);
// the repository the form shown is in (its playbookRepository: __self__) : the one it was read
// from, or the only forms repository ; none : the local forms folder
const currentFormRepository = computed(
  () =>
    formMeta.value[currentForm.value]?.repository || (formsRepos.value.length === 1 ? formsRepos.value[0].name : ''),
);
const configRepo = ref(''); // the repository that holds config.yaml
const stagedForms = ref(false); // new forms saved but not yet pushed to a repo
const configInDatabase = ref(false); // true when config_yaml is stored in and served from the database

const isConfigTab = computed(() => ['Categories', 'Constants'].includes(currentTab.value));
// whether an editor is currently mounted and targeting real content : config
// tabs always mount one once loaded ; the Forms tab only when a form is
// selected. Gates the editor toolbar actions (undo/cut/format/diff/...), which
// would otherwise act on a stale, hidden editor instance (activeEditor is set
// by the last @init and survives unmounts).
const editorTarget = computed(() => {
  if (!loaded.value) return false;
  if (isConfigTab.value) return true;
  return currentTab.value === 'Forms' && !!currentForm.value && forms.value[currentForm.value] !== undefined;
});
// repo mode with the base config in the database : a restore only affects the
// config (categories/roles/constants), the forms stay in git
const repoConfigMode = computed(() => configInDatabase.value && formsRepos.value.length > 0);
// the restore action is available whenever there is something to snapshot :
// local mode (no repos) or the base config lives in the database
const canRestore = computed(() => formsRepos.value.length === 0 || configInDatabase.value);
const syncing = ref(false);
const loadingRepos = ref(false);
const showLoadModal = ref(false);
const loadRepo = ref('');

// unpushed work : a repository with uncommitted/unpushed changes, or new forms
// still staged. Drives the "you have unpushed changes" indicator on Save (repository).
const hasUnpushed = computed(() => stagedForms.value || formsRepos.value.some((r) => r.dirty));
// a save is in flight : a second Save (a double click, Ctrl+S held) used to post the same
// buffers again while the first request was still out - two backups, and on a repository two
// commits racing each other
const saving = ref(false);
// a push, load or save is in flight : gate other actions that would race it
const busy = computed(() => syncing.value || loadingRepos.value || saving.value);
// gate for everything that WRITES : the same in-flight guard, plus the ytt
// template case where the designer only holds an expansion of the real config
// the categories, the constants and the forms are changed only with the role option allowFormDesign
const canDesignForms = computed(() => store.profile?.options?.allowFormDesign !== false);
const busyOrTemplated = computed(() => busy.value || configTemplated.value || !canDesignForms.value);
// the form shown is a subform the user only uses (designAllForms off) : read only
const formReadOnly = computed(() => !!formMeta.value[currentForm.value]?.readOnly);

async function loadFormsRepos() {
  try {
    const result = await axios.get(`/api/v2/forms-repos`);
    formsRepos.value = result.data?.repositories || [];
    formsFolders.value = result.data?.formsFolders || [];
    configRepo.value = result.data?.configRepo || '';
    stagedForms.value = !!result.data?.staged;
    formsReposKnown.value = true;
  } catch (err) {
    // a transient failure must not wipe the repo list (it would hide the push
    // button and the unpushed indicator for work that is still unpushed)
  }
}

async function loadConfigMode() {
  try {
    const result = await axios.get('/api/v2/config/mode');
    configInDatabase.value = !!result.data?.configInDatabase;
  } catch (err) {
    // non-critical; default to false
  }
}

// Is the STORED config a ytt template ? It cannot be answered from the designer
// buffers : those come from Form.load, which runs the config through ytt when
// USE_YTT is on, so what the designer holds is the EXPANSION and the directives
// are already gone. Even with ytt off the directives are yaml comments, which
// the parse+stringify roundtrip of loadForms drops just the same. Only the raw
// text still has them, and /api/v2/settings/config is the one endpoint that
// returns it (the database copy or the file on disk, un-expanded). A hit puts
// the designer in read-only : a save would write the expansion over the
// template and destroy it, exactly what the settings pages refuse to do.
async function loadConfigTemplated() {
  try {
    // /config/templated, not /settings/config : the settings endpoint needs settings
    // access, so a designer without it got a 403 here, the catch answered "not
    // templated", and their next save wrote the ytt EXPANSION over the template and
    // destroyed it. This one is designer-accessible and returns only the boolean.
    const result = await axios.get('/api/v2/config/templated');
    configTemplated.value = !!result.data?.templated;
    if (configTemplated.value) toast.warning(t('settings.settingsPage.configTemplated'));
  } catch (err) {
    // fail CLOSED. Unanswered means unknown, and the cost of guessing wrong is an
    // unrecoverable overwrite of a templated config ; read-only is recoverable by a
    // reload. The designer without settings rights is no longer the reason we get here.
    configTemplated.value = true;
    toast.error(Helpers.parseAxiosResponseError(err));
  }
}

// the default push target : the config-origin repository (config.yaml lives
// there), falling back to the first forms repository
function defaultRepo() {
  return configRepo.value || formsRepos.value[0]?.name || '';
}

// re-read the forms from disk (working trees + staging) into the designer,
// discarding any in-memory edits
async function reloadFromDisk() {
  forms.value = {};
  categories.value = '';
  roles.value = '';
  constants.value = '';
  currentForm.value = null;
  await loadForms(); // sets a fresh baseline => isDirty false
}

// reload helper that warns when there are unsaved edits (they would be lost)
function withReloadConfirm(run) {
  if (isDirty.value) {
    action.value = 'confirmReload';
    nextAction.value = async (proceed) => {
      resetAction();
      if (proceed) await run();
    };
  } else {
    run();
  }
}

// the load dropdown options : one entry per forms repository
const loadRepoOptions = computed(() => formsRepos.value.map((r) => ({ value: r.name, label: r.name })));

// Load (repository) : with several repos open a chooser (pick one, or load
// from all) ; with a single repo pull it directly
/** The configuration read again from where it is kept (no forms repository), after a confirm. */
function reloadConfig() {
  withReloadConfirm(async () => {
    await reloadFromDisk();
    toast.success(t('designer.reloaded'));
  });
}

/**
 * Says whether a file's YAML is valid : the Validate of a section of files (the configuration's
 * checks the forms on the server, validateForms).
 *
 * Args:
 *   text (string): the YAML.
 */
function validateYaml(text) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) toast.error(t('designer.yamlInvalid', { error: doc.errors[0].message }));
  else toast.success(t('designer.yamlValid'));
}

function loadRepository() {
  if (formsRepos.value.length > 1) {
    // default to the config-origin repo, consistent with Save (repository)
    loadRepo.value = defaultRepo();
    showLoadModal.value = true;
  } else {
    pullAndReload();
  }
}

// pull the given forms repository (or all when name is omitted) from its
// remote, then reload the designer
function pullAndReload(name) {
  showLoadModal.value = false;
  withReloadConfirm(async () => {
    loadingRepos.value = true;
    try {
      const url = name ? `/api/v2/forms-repos/pull/${encodeURIComponent(name)}` : `/api/v2/forms-repos/pull`;
      const result = await axios.post(url, {});
      stagedForms.value = false;
      await reloadFromDisk();
      toast.success(t('designer.loadDone'));
      // a repository whose changes are not pushed yet is not pulled (a single pull is refused
      // with the server's reason, in the catch below) : say which ones Pull all skipped
      const skipped = skippedPulls(result?.data);
      if (skipped.length) toast.warning(t('settings.repositories.pullAllSkipped', { names: skipped.join(', ') }));
    } catch (err) {
      const error = err.response?.data?.error || err.message;
      const details = err.response?.data?.details;
      toast.error(details ? `${error}: ${details}` : error);
    } finally {
      loadingRepos.value = false;
      await loadFormsRepos(); // refresh the unpushed indicator
      await loadLock(); // the lock poll was suppressed while busy : re-verify now
    }
  });
}

function pushToRepo() {
  if (isDirty.value) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  if (formsRepos.value.length > 1) {
    // several forms repositories : choose one (default to the config-origin repo), or push all
    openPushTarget({
      section: currentTab.value,
      title: t('designer.pushChooseTitle'),
      help: t('designer.pushTarget.helpChoose'),
      repositories: formsRepos.value.map((r) => r.name),
      selected: defaultRepo(),
      pushAll: true,
      push: (name) => syncRepos(name),
      pushEvery: () => syncRepos(),
    });
  } else {
    syncRepos();
  }
}

// the tab shown holds local content : the forms in local mode (no forms repository), or the
// categories or the constants no repository holds (lib/pushTarget.js keyIsLocal) ; its Push asks
// where (pushLocalConfig)
const localConfigTab = computed(() => {
  const tab = currentTab.value;
  if (tab === 'Forms') return formsReposKnown.value && !formsRepos.value.some((r) => r.forms);
  const key = KEY_SECTIONS[tab];
  return (
    !!key &&
    keyIsLocal(keyInfo.value[key], {
      baseRepository: keyInfo.value.baseRepository,
      configInDatabase: configInDatabase.value,
    })
  );
});

/**
 * The Push of the local forms, categories or constants : the dialog, with the repositories of the
 * tab's usage and New repository ; a new forms repository takes the local forms on its first clone
 * (the server seeds it), the categories and the constants move into theirs (pushLocalKey).
 */
function pushLocalConfig() {
  if (isDirty.value) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  const tab = currentTab.value;
  const key = KEY_SECTIONS[tab];
  const repositories = pushTargetChoices(tab, { formsRepos: formsRepos.value });
  openPushTarget({
    section: tab,
    usage: SECTION_USAGE[tab],
    help: t(key ? 'designer.pushTarget.helpKey' : 'designer.pushTarget.helpForms'),
    repositories,
    selected: repositories[0] || '',
    canCreate: canCreateRepositories.value,
    push: (name) => (key ? pushLocalKey(key, name) : pushLocalForms(name)),
  });
}

/**
 * The local forms pushed : the forms repository chosen (a new one seeded with them on its first
 * clone) committed and pushed, then the designer reads the forms from it.
 *
 * Args:
 *   name (string): the forms repository.
 *
 * Returns:
 *   Promise<boolean>: false when the push failed.
 */
async function pushLocalForms(name) {
  const done = await syncRepos(name);
  if (done) await reloadFromDisk();
  return done;
}

/**
 * The local categories or constants pushed : their local files moved into the repository now used
 * for them (POST /api/v2/config/keyfiles/adopt), which is then committed and pushed ; the designer
 * reads them from there.
 *
 * Args:
 *   key (string): 'categories' or 'constants'.
 *   name (string): the repository.
 *
 * Returns:
 *   Promise<boolean>: false when the move or the push failed.
 */
async function pushLocalKey(key, name) {
  syncing.value = true;
  let done = false;
  try {
    await axios.post('/api/v2/config/keyfiles/adopt', { key, repository: name });
    await axios.post(`/api/v2/forms-repos/sync/${encodeURIComponent(name)}`, {});
    toast.success(t('designer.files.pushed', { repository: name }));
    done = true;
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
  } finally {
    syncing.value = false;
    await loadFormsRepos();
    await loadLock();
  }
  await reloadFromDisk();
  return done;
}

/**
 * Commits and pushes a forms repository, or every one.
 *
 * Args:
 *   name (string|undefined): the repository ; none : all of them.
 *
 * Returns:
 *   Promise<boolean>: false when the push failed.
 */
async function syncRepos(name) {
  let done = false;
  syncing.value = true;
  try {
    const url = name ? `/api/v2/forms-repos/sync/${encodeURIComponent(name)}` : `/api/v2/forms-repos/sync`;
    await axios.post(url, {});
    toast.success(t('designer.syncDone'));
    done = true;
  } catch (err) {
    const error = err.response?.data?.error || err.message;
    const details = err.response?.data?.details;
    toast.error(details ? `${error}: ${details}` : error);
  } finally {
    syncing.value = false;
    await loadFormsRepos(); // refresh the unpushed indicator
    await loadLock(); // the lock poll was suppressed while busy : re-verify now
  }
  return done;
}

// create a new forms file : a file only exists through a form pointing at it,
// so this adds a new form with the given filename as its source. In repository
// mode the new file is staged and assigned to a repository later, on push.
const showNewFile = ref(false);
const newFileName = ref('');

// a new forms file's name starts in the default folder (formsNewFolder)
function openNewFile() {
  newFileName.value = formsNewFolder.value ? `${formsNewFolder.value}/` : '';
  showNewFile.value = true;
}

function openNewFolder() {
  const at = formsNewFolder.value ? `${formsNewFolder.value}/` : '';
  newFileName.value = `${at}new-folder/forms.yaml`;
  showNewFile.value = true;
}

function addFile() {
  const name = (newFileName.value || '').trim();
  if (!/^[A-Za-z0-9._/-]+\.(yaml|yml)$/.test(name)) {
    toast.error(t('designer.newFileInvalid'));
    return;
  }
  // a file of the categories or the constants
  if (keyTab.value) {
    if (!addKeyFile(keyTab.value, name)) return;
    showNewFile.value = false;
    newFileName.value = '';
    return;
  }
  if (files.value.includes(name)) {
    toast.error(t('designer.newFileExists'));
    return;
  }
  if (!addForm(name)) return; // addForm refused (eg "New Form" already exists)
  if (name.includes('/')) {
    const parts = name.split('/');
    let path = '';
    for (let i = 0; i < parts.length - 1; i++) {
      path = path ? `${path}/${parts[i]}` : parts[i];
      collapsedPaths.value.delete(`folder:${path}`);
    }
  }
  showNewFile.value = false;
  newFileName.value = '';
}

/**
 * The Validate of the categories, the constants and the forms : the file open of the categories or
 * the constants checked as a whole first (valid YAML, its own top key only), then the whole
 * configuration on the server.
 */
async function validateSection() {
  const key = keyTab.value;
  const file = key && keySplit(key) ? keySelected.value[key] : '';
  if (key && isFileText(file)) {
    const problem = fileTextMessage(keyBuffers.value[key][file] ?? '', fileKeyOf(key));
    if (problem) {
      toast.error(problem);
      return;
    }
  }
  await validateForms();
}

/**
 * The Validate of a runtime environment : its file checked as a whole (valid YAML, runner_rte:
 * only) ; a new one, not in a file yet, its YAML read. The definitions are checked on Save.
 *
 * Args:
 *   r (object): the section (AppRteImages).
 */
function validateRte(r) {
  if (!r.isFile) return validateYaml(r.getText());
  const problem = fileTextMessage(r.getText(), RTE_KEY);
  if (problem) toast.error(problem);
  else toast.success(t('designer.yamlValid'));
}

async function validateForms() {
  try {
    const formConfig = assembleForms();
    await Form.validate(formConfig);
    toast.success(t('designer.formsValid'));
  } catch (err) {
    toast.error(err.message);
  }
}

async function saveForms() {
  if (busy.value) return; // a push/load/save is in flight : ignore (e.g. Ctrl+S)
  // the forms without allowFormDesign : read, not saved (Ctrl+S included ; the server refuses too)
  if (!canDesignForms.value) return;
  // the buffers are the ytt EXPANSION of the stored template : saving them would
  // replace the template with its output (see loadConfigTemplated)
  if (configTemplated.value) {
    toast.warning(t('settings.settingsPage.configTemplated'));
    return;
  }
  if (!lock.value?.match) {
    toast.error(t('designer.readOnly'));
    return;
  }
  // if there are warnings, show them and do not save
  if (warnings.value.length > 0) {
    showWarnings.value = true;
    toast.warning(t('designer.fixWarnings'));
    // Save and leave cannot go through : the forms stay unsaved, so the Unsaved changes
    // dialog keeps the user in the designer, with the warnings in view
    return;
  }
  if (!isDirty.value) {
    toast.info(t('designer.noChanges'));
    return;
  }
  // categories or constants taken out of their files : asked first, named
  if (!(await confirmKeyRemovals())) return;
  saving.value = true;
  // the sections whose files are saved whole : their texts stay as typed after the save
  const raw = Object.values(KEY_SECTIONS).filter((key) => keyRaw.value[key]);
  try {
    // the configuration's save is needed when the forms changed, or the categories or the
    // constants that have no files saved whole
    const combined = combinedSnapshot() !== combinedBaseline.value;
    // the roles are Settings' (Settings > Roles) : the ones stored now go back as they are, so
    // a role changed there while the designer was open is never written over with the copy it
    // read at its start
    if (combined) roles.value = YAML.stringify((await Form.loadAll()).roles);
    const formConfig = combined ? assembleForms() : null;
    // Capture the baseline BEFORE awaiting, from the same buffers that were just
    // assembled into formConfig. It used to be taken after the save resolved, reading the
    // LIVE refs - so anything typed while the request was in flight (a repo-backed save
    // commits and pushes, easily over a second, and nothing makes the editor read-only)
    // became the clean baseline. isDirty went false, Save greyed out, the unsaved marker
    // cleared and the navigation guard stopped warning, for an edit that was never sent.
    const baseline = captureBaseline();

    // step 1 : the files of the categories and the constants saved whole, as their texts are
    // (the configuration's save below then finds them as it sends them : nothing of theirs written)
    withWrittenTexts(baseline, await saveKeyTexts(baseline.raw.keyBuffers));
    // step 2 : the forms (and the categories and the constants of the base configuration)
    if (combined) await Form.save(formConfig, savedHomes());

    applyBaseline(baseline); // the content that was actually POSTED is the new baseline
    // where the categories and the constants are now (a first file of their own made)
    await loadKeyFiles(raw);
    // a section saved whole from now on (its first files made) : its files read as they are on
    // disk are the baseline
    if (Object.values(KEY_SECTIONS).some((key) => keyRaw.value[key] !== raw.includes(key))) setDirtyBaseline();
    toast.success(t('designer.formsSaved'));
    // the save took a server-side snapshot (Form.save backs up whenever there is
    // something to snapshot, the same condition canRestore describes) : refresh
    // the list, otherwise the backup you most want to undo to is missing from
    // Restore until the page is reloaded
    if (combined && canRestore.value) await loadBackups();
    if (formsRepos.value.length > 0) await loadFormsRepos(); // saved to a working tree => now unpushed
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err));
  } finally {
    saving.value = false;
  }
}

/** The order the user dragged a file's forms into, or null when they never did. */
function explicitOrder(file) {
  return formOrderMap.value[file ?? '__base__'] || null;
}

function byExplicitOrder(order) {
  return (a, b) => {
    const ai = order.indexOf(a.id);
    const bi = order.indexOf(b.id);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase());
  };
}

/**
 * The order a file's forms are WRITTEN in.
 *
 * This used to be formnames(), the DISPLAY order, whose fallback is alphabetical - so
 * opening the designer and saving without touching anything rewrote every forms file
 * with its forms alphabetised. On a repository-backed config that is a whole-file diff
 * on every save, burying the real change and churning git history.
 *
 * Document order is idmapping's own order : forms.value is keyed form_0, form_1, ... in
 * the order the loader returned them. Only an explicit drag overrides it.
 */
function formIdsForSave(file) {
  const items = idmapping.value.filter((x) => x.source === file);
  const order = explicitOrder(file);
  if (!order) return items.map((x) => x.id);
  return [...items].sort(byExplicitOrder(order)).map((x) => x.id);
}

function formnames(file) {
  // copy before sorting : the array from filter() is fresh, but returning a sorted copy
  // keeps this safe if that ever changes
  const items = [...idmapping.value.filter((x) => x.source === file)];
  const order = explicitOrder(file);
  if (order) {
    return items.sort(byExplicitOrder(order));
  }
  return items.sort((a, b) => ((a.name || '').toLowerCase() > (b.name || '').toLowerCase() && 1) || -1);
}

async function loadAll() {
  await loadLock();
  await loadForms();
  await loadBackups();
}

// Unsaved work : the designer keeps everything in memory until Save, so leaving
// the page throws it away. Two guards, because they cover different exits.
// 1. reload / tab close / external link : only the browser's own prompt can stop
//    that, and it needs preventDefault (returnValue for the older engines).
function onBeforeUnload(e) {
  if (!isDirty.value) return;
  e.preventDefault();
  e.returnValue = '';
}
// 2. in-app navigation (navbar, sidebar, browser back) and releasing the lock : the app's
//    Unsaved changes dialog (AppUnsavedDialog), as every page that saves : Save and leave,
//    Leave without saving, or Cancel to stay. Save and leave only when the forms can be saved
//    from here (the lock ours, forms designable, not a ytt template) ; else it says so.
const canSaveForms = computed(() => canDesignForms.value && !!lock.value?.match && !configTemplated.value);

/**
 * Asks whether to leave the forms with their unsaved changes, in the app's dialog.
 *
 * Returns:
 *   Promise<boolean>: true to leave (saved, or dropped), false to stay.
 */
function askToLeaveForms() {
  return askToLeave(canSaveForms.value ? () => saveForms() : null, () => isDirty.value);
}

// ─── Restore : an earlier version of what is open (AppRestoreVersionDialog) ─────
// The file sections and the runtime environments : the versions of the file open (its git history
// in a repository, its snapshots in a local folder), read again when another one opens and after a
// save or a push ; one picked goes into the editor, unsaved. The configuration's sections keep
// their own Restore (the configuration backups : restore()).

/**
 * What Restore works on in the section shown : the file or the runtime environment open, with the
 * addresses its versions are read from.
 *
 * Returns:
 *   object|null: { key (what is open, as a watch compares it), versionsUrl, versionUrl (one
 *     version, its id added), params (the file's path), rte (a runtime environment's) }, or null
 *     with nothing open (a new runtime environment not saved yet included).
 */
const restoreTarget = computed(() => {
  const kind = FILE_SECTIONS[currentTab.value];
  if (kind) {
    const f = projectFiles.value;
    if (!f?.selected) return null;
    const api = `/api/v2/files/${kind}`;
    return {
      key: `${kind}:${f.selected}`,
      versionsUrl: `${api}/versions`,
      versionUrl: `${api}/version`,
      params: { path: f.selected },
      rte: false,
    };
  }
  if (RTE_SECTIONS.includes(currentTab.value)) {
    const name = rteSection.value?.savedName;
    if (!name) return null;
    const api = `/api/v2/rte-images/${encodeURIComponent(name)}`;
    return { key: `rte:${name}`, versionsUrl: `${api}/versions`, versionUrl: `${api}/version`, params: {}, rte: true };
  }
  return null;
});

// the versions of what is open ({ key, source, versions }), and the dialog shown
const restoreVersions = ref({ key: '', source: 'git', versions: [] });
const showRestoreVersion = ref(false);

/**
 * Reads the versions of what is open (none : an empty list). A failure leaves Restore greyed out,
 * logged, never a toast : the toolbar asks on every file opened.
 */
async function loadRestoreVersions() {
  const target = restoreTarget.value;
  if (!target) {
    restoreVersions.value = { key: '', source: 'git', versions: [] };
    return;
  }
  try {
    const out = (await axios.get(target.versionsUrl, { params: target.params })).data || {};
    // another one opened meanwhile : this answer is not its
    if (restoreTarget.value?.key !== target.key) return;
    restoreVersions.value = { key: target.key, source: out.source || 'git', versions: out.versions || [] };
  } catch (e) {
    console.warn(`The versions of ${target.key} could not be read`, e);
    if (restoreTarget.value?.key === target.key)
      restoreVersions.value = { key: target.key, source: 'git', versions: [] };
  }
}

// read again when another one opens, and once a save or a push is done (not while it is edited) :
// what is open, whether it is changed and whether it waits for a push, as one key
watch(
  () => {
    const section = FILE_SECTIONS[currentTab.value]
      ? projectFiles.value
      : RTE_SECTIONS.includes(currentTab.value)
        ? rteSection.value
        : null;
    return `${restoreTarget.value?.key || ''}|${section?.dirty ? 'dirty' : ''}|${section?.unpushed ? 'unpushed' : ''}`;
  },
  (key) => {
    if (key.split('|')[1] === 'dirty') return;
    loadRestoreVersions();
  },
  { immediate: true },
);

// Restore : on, with something open, nothing under way, the editor writable, and a version whose
// text is not the one saved now
const canRestoreVersion = computed(() => {
  const kind = FILE_SECTIONS[currentTab.value];
  const section = kind ? projectFiles.value : rteSection.value;
  if (!restoreTarget.value || !section || section.busy) return false;
  const writable = kind ? !!lock.value?.match && canDesignFiles(kind) : !section.readOnly;
  return (
    writable &&
    restoreVersions.value.key === restoreTarget.value.key &&
    restoreVersions.value.versions.some((v) => !v.current)
  );
});

/** Restore : the versions read again (a push elsewhere may have added one), then the dialog. */
async function openRestoreVersion() {
  if (!canRestoreVersion.value) return;
  await loadRestoreVersions();
  showRestoreVersion.value = true;
}

/**
 * One version's text, as the dialog shows it : a runtime environment's entry written as its
 * YAML tab writes it ; a whole file (its entry not in that version) said so.
 *
 * Args:
 *   id (string): the version.
 *
 * Returns:
 *   Promise<object>: { content, whole }.
 */
async function loadRestoreVersion(id) {
  const target = restoreTarget.value;
  if (!target) return { content: '', whole: false };
  const out = (await axios.get(target.versionUrl, { params: { ...target.params, id } })).data || {};
  if (!target.rte) return { content: out.content || '', whole: false };
  if (!out.entry) return { content: out.content || '', whole: true };
  return { content: rteSection.value?.shapeText(out.content || '') ?? out.content, whole: false };
}

// the text open, as the dialog compares a version with it
const restoreCurrentText = computed(() => {
  if (!showRestoreVersion.value) return '';
  if (FILE_SECTIONS[currentTab.value]) return projectFiles.value?.getText() || '';
  // a runtime environment : its entry, as its versions are given (its YAML tab shows its whole file)
  return rteSection.value?.entryText() || '';
});

/**
 * Puts the version picked in the editor, unsaved : the user then saves it (and pushes it in a
 * repository).
 *
 * Args:
 *   text (string): the version's text.
 */
function restoreVersion(text) {
  try {
    if (FILE_SECTIONS[currentTab.value]) projectFiles.value?.setText(text);
    else rteSection.value?.restoreText(text);
    showRestoreVersion.value = false;
    toast.success(t('designer.versions.restored'));
  } catch (e) {
    toast.error(t('designer.versions.loadFailed', { error: e.message }));
  }
}

// ─── the toolbar ──────────────────────────────────────────────────────────────
// What the section shown offers : the actions of config/designerActions.js (their icons, titles
// and order are its, the same in every section), each with what it does and when it is off.
const toolbarActions = computed(() => {
  const yaml = editorView.value === 'yaml';
  const visual = editorView.value === 'visual';
  // the text editor's own : undo, redo, cut, copy, paste, format, find, compare
  const textActions = (off, diffOff) => [
    { key: 'undo', run: editorUndo, disabled: off, show: yaml },
    { key: 'redo', run: editorRedo, disabled: off, show: yaml },
    { key: 'cut', run: editorCut, disabled: off, show: yaml },
    { key: 'copy', run: editorCopy, disabled: off, show: yaml },
    { key: 'paste', run: editorPaste, disabled: off, show: yaml },
    { key: 'format', run: editorFormat, disabled: off, show: yaml },
    { key: 'find', run: editorFind, disabled: off, show: yaml },
    { key: 'diff', run: editorDiff, disabled: diffOff },
  ];

  // the RTE images, their builds, the builders : their own (each component's actions)
  if (RTE_SECTIONS.includes(currentTab.value)) {
    const r = rteSection.value;
    if (!r) return [];
    const none = r.busy || !r.selected;
    // its own (new, save, push, build, its inserts, reload, revert), and the YAML tab's text
    // actions, validate and download, as every section with YAML has
    return [
      ...(r.actions || []),
      // an earlier version of the one open (the shared Restore dialog)
      {
        key: 'restore',
        run: openRestoreVersion,
        disabled: !canRestoreVersion.value,
        title: t('designer.versions.button'),
      },
      { key: 'validate', run: () => validateRte(r), disabled: none },
      ...textActions(none || r.readOnly, none || !r.dirty),
      { key: 'download', run: downloadYaml, disabled: none },
    ];
  }

  // the playbooks, the vars files, the inventories : the file open
  if (FILE_SECTIONS[currentTab.value]) {
    const f = projectFiles.value;
    if (!f) return [];
    const none = f.busy || !f.selected;
    const inventories = currentTab.value === 'Inventories';
    const workflows = currentTab.value === 'Workflows';
    // a kind of file without its role option (allowPlaybookDesign, ...) : read, not changed
    const readOnly = !canDesignFiles(FILE_SECTIONS[currentTab.value]);
    return [
      // a new file, the same button first on every section's bar : in the inventories a new
      // inventory (a repository), in the workflows a new workflow (a file, an empty workflow in it)
      {
        key: 'newFile',
        run: () => f.newFile(),
        disabled: f.busy || readOnly,
        title: inventories ? t('designer.files.newInventory') : workflows ? t('designer.files.newWorkflow') : undefined,
      },
      // a file from the computer as a new one ; in the inventories a new local inventory
      {
        key: 'import',
        run: () => f.importFile(),
        disabled: f.busy || readOnly || !(lock.value && lock.value.match),
        title: inventories ? t('designer.imports.inventoryTitle') : t('designer.imports.fileTitle'),
      },
      // its YAML read, as the configuration's Validate (a file that is no YAML : off)
      { key: 'validate', run: () => validateYaml(f.getText()), disabled: none || !f.isYaml },
      {
        key: 'save',
        run: () => f.save(),
        disabled: !f.dirty || f.busy || readOnly,
        title: f.repository ? t('designer.saveLocal') : undefined,
      },
      // a local file open (a local inventory's, a playbook, a vars file, a workflow in no repository) :
      // its Push asks where (pushLocalFiles) ; a local inventory only goes into a new repository
      f.localInventory || f.localFile
        ? {
            key: 'push',
            run: pushLocalFiles,
            disabled: f.dirty || f.busy || readOnly || (inventories && !canCreateInventories.value),
            color: !f.dirty && !(inventories && !canCreateInventories.value) ? 'orange' : undefined,
            title: t('designer.pushTarget.title'),
          }
        : {
            key: 'push',
            run: () => f.push(),
            disabled: !f.repository || f.dirty || f.busy || !f.unpushed || readOnly,
            color: f.unpushed && !f.dirty ? 'orange' : undefined,
          },
      // an earlier version of the file open (the shared Restore dialog)
      {
        key: 'restore',
        run: openRestoreVersion,
        disabled: !canRestoreVersion.value,
        title: t('designer.versions.button'),
      },
      ...textActions(none, none || !f.dirty),
      // a variable added to the vars file open (its Visual tab) : the same Add as the other sections'
      {
        key: 'add',
        run: () => f.addVar(),
        show: visual && f.canAddVar,
        disabled: f.busy || !(lock.value && lock.value.match),
        title: t('designer.files.addKey'),
      },
      { key: 'reload', run: () => f.reload(), disabled: f.busy },
      { key: 'download', run: downloadYaml, disabled: none },
      { key: 'revert', run: () => f.revert(), disabled: !f.dirty || f.busy },
    ];
  }

  // the categories, the constants and the forms : the configuration
  const tab = currentTab.value;
  const forms = tab === 'Forms';
  const noForm = busyOrTemplated.value || !currentForm.value;
  const formOnly = noForm || currentFormIsSubform.value;
  const formWords = (key) => (currentFormIsSubform.value ? t('designer.notForSubforms') : t(key));
  const repos = formsRepos.value.length > 0;
  return [
    // a new forms file ; a new file of the categories or the constants (openKeyNewFile)
    {
      key: 'newFile',
      run: forms ? openNewFile : () => openKeyNewFile(false),
      show: forms || !!keyTab.value,
      disabled: busyOrTemplated.value || (!!keyTab.value && keyReadOnly.value),
    },
    // forms from a YAML file into a forms file ; categories or constants into the file open
    {
      key: 'import',
      run: forms ? openImport : openKeyImport,
      show: forms || !!keyTab.value,
      disabled: busyOrTemplated.value || (!!keyTab.value && keyReadOnly.value),
    },
    // read again : pulled first from the forms repositories when there are (loadRepository), else
    // from the files and the database (reloadConfig)
    {
      key: 'reload',
      run: repos ? loadRepository : reloadConfig,
      disabled: busy.value || (repos && !canDesignForms.value),
      title: loadingRepos.value ? t('designer.loading') : repos ? t('designer.loadRepository') : undefined,
    },
    { key: 'validate', run: validateSection, disabled: busy.value },
    {
      key: 'save',
      run: saveForms,
      disabled: !isValid.value || !isDirty.value || busyOrTemplated.value,
      title: repos ? t('designer.saveLocal') : undefined,
    },
    // local content (the forms in local mode, the categories or the constants in no repository) :
    // its Push asks where (pushLocalConfig)
    localConfigTab.value
      ? {
          key: 'push',
          run: pushLocalConfig,
          disabled: isDirty.value || busyOrTemplated.value,
          color: !isDirty.value && !busyOrTemplated.value ? 'orange' : undefined,
          title: syncing.value ? t('designer.syncing') : t('designer.pushTarget.title'),
        }
      : {
          key: 'push',
          run: pushToRepo,
          disabled: !repos || isDirty.value || busyOrTemplated.value || !hasUnpushed.value,
          color: !isDirty.value && !busyOrTemplated.value && hasUnpushed.value ? 'orange' : undefined,
          title: syncing.value ? t('designer.syncing') : undefined,
        },
    { key: 'restore', run: restore, show: canRestore.value, disabled: busyOrTemplated.value },
    ...textActions(busy.value || !editorTarget.value, busy.value || !isDirty.value || !editorTarget.value),
    // the visual tab : a row added to its outline (a category, a constant, a field)
    {
      key: 'add',
      run: () => visualEditor.value?.add(),
      show: visual,
      disabled: busyOrTemplated.value || !!visualEditor.value?.locked,
      title:
        tab === 'Categories' ? t('designer.addCategory') : forms ? t('designer.addField') : t('designer.addConstant'),
    },
    // the YAML tab : a category or a constant added, or all of them edited, in a dialog
    {
      key: 'add',
      run: tab === 'Categories' ? openAddCategory : openAddConstant,
      show: yaml && (tab === 'Categories' || tab === 'Constants'),
      disabled: busyOrTemplated.value || !(tab === 'Categories' ? canAddCategories.value : canAddConstants.value),
      title: tab === 'Categories' ? t('designer.addCategory') : t('designer.addConstant'),
    },
    {
      key: 'edit',
      run: tab === 'Categories' ? openEditCategories : openEditConstants,
      show: yaml && (tab === 'Categories' || tab === 'Constants'),
      disabled:
        busyOrTemplated.value || !(tab === 'Categories' ? hasEditableCategories.value : hasEditableConstants.value),
      title: tab === 'Categories' ? t('designer.editCategories') : t('designer.editConstants'),
    },
    // a form's own
    { key: 'formSettings', run: () => showView('visual'), show: forms, disabled: noForm },
    { key: 'icon', run: openIconPicker, show: forms, disabled: formOnly, title: formWords('designer.chooseIcon') },
    {
      key: 'tileColor',
      run: openTilePicker,
      show: forms,
      disabled: formOnly,
      title: formWords('designer.chooseBackground'),
    },
    { key: 'image', run: openImagePicker, show: forms, disabled: formOnly, title: formWords('designer.chooseImage') },
    {
      key: 'categories',
      run: openCatPicker,
      show: forms,
      disabled: formOnly,
      title: formWords('designer.assignCategories'),
    },
    { key: 'roles', run: openRolePicker, show: forms, disabled: formOnly, title: formWords('designer.assignRoles') },
    { key: 'insertConstant', run: openInsertConstant, show: forms, disabled: busy.value || !editorTarget.value },
    { key: 'fieldProperties', run: () => showView('visual'), show: forms, disabled: noForm },
    { key: 'download', run: downloadYaml, disabled: busy.value || !editorTarget.value },
    { key: 'revert', run: editorRevert, disabled: busy.value || !isDirty.value || !editorTarget.value },
  ];
});

onBeforeRouteLeave(() => {
  if (!isDirty.value) return true;
  return askToLeaveForms();
});

onMounted(async () => {
  window.addEventListener('beforeunload', onBeforeUnload);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-bs-theme'] });
  authenticated.value = !!(await Profile.load());
  if (!authenticated.value) {
    return;
  }
  await loadAll();
  await Promise.all([loadFormsRepos(), loadConfigMode(), loadConfigTemplated()]);
  // The awaits above mean onBeforeUnmount can already have run - leaving the designer
  // before those requests finish is easy, and the route guard allows it because
  // dirtyBaseline is still null. It cleared a lockInterval that did not exist yet, and
  // then this line installed one on a destroyed component: it polled every 5s for the
  // rest of the SPA session, accumulated one per visit, popped its error toasts on
  // unrelated pages, and pinned the component and its buffers in memory.
  if (unmounted.value) return;
  // the lock's changes come live (useLiveEvent below) ; this read is the holder's heartbeat :
  // the server keeps a lock seen at least every LOCK_STALE_SECONDS (5 min), and a browser
  // tab in the background still runs it once a minute
  lockInterval.value = setInterval(async () => {
    // skip the poll while a push/load is in flight : a lock refresh that races
    // a sync can pull the rug out from under the in-flight operation
    if (busy.value) return;
    await loadLock();
  }, 30000);
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
  unmounted.value = true;
  if (lockInterval.value) clearInterval(lockInterval.value);
  themeObserver.disconnect();
});
</script>
<template>
  <AppNav />
  <div class="af-fill-page designer-page">
    <main class="d-flex flex-nowrap af-settings-layout af-with-sidebar">
      <!-- the designer's views (categories, roles, constants, forms) : a left menu like
           the settings pages, listed once the designer is started -->
      <BsSidebar :sections="sidebarSections" storageKey="af_designer_sidebar_collapsed" />
      <!-- Modal - delete verify -->
      <BsModal v-if="action == 'delete'" size="md" @close="resetAction()" icon="trash">
        <template #title> {{ t('designer.deleteForm') }} {{ currentFormName }} </template>
        <template #default>
          <p class="mb-0 fs-6 user-select-none">
            <i18n-t keypath="designer.deleteConfirm" scope="global">
              <template #name
                ><strong>{{ currentFormName }}</strong></template
              >
            </i18n-t>
          </p>
        </template>
        <template #footer>
          <BsButton icon="trash" @click="doDeleteForm()">{{ t('common.delete') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - delete file verify -->
      <BsModal
        v-if="action == 'deleteFile'"
        size="md"
        @close="
          resetAction();
          fileToDelete = null;
          keyFileToDelete = null;
        "
        icon="trash"
      >
        <template #title> {{ t('designer.deleteFile') }} </template>
        <template #default>
          <p class="mb-0 fs-6 user-select-none">
            <i18n-t keypath="designer.deleteFileConfirm" scope="global">
              <template #name
                ><strong>{{ fileToDelete }}</strong></template
              >
            </i18n-t>
          </p>
        </template>
        <template #footer>
          <BsButton icon="trash" @click="doDeleteFile()">{{ t('common.delete') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - delete folder verify -->
      <BsModal
        v-if="action == 'deleteFolder'"
        size="md"
        @close="
          resetAction();
          fileToDelete = null;
        "
        icon="trash"
      >
        <template #title> {{ t('designer.deleteFolder') }} </template>
        <template #default>
          <p class="mb-0 fs-6 user-select-none">
            <i18n-t keypath="designer.deleteFolderConfirm" scope="global">
              <template #name
                ><strong>{{ fileToDelete }}</strong></template
              >
            </i18n-t>
          </p>
        </template>
        <template #footer>
          <BsButton icon="trash" @click="doDeleteFolder()">{{ t('common.delete') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - new file -->
      <BsModal v-if="showNewFile" size="md" @close="showNewFile = false" icon="file-circle-plus">
        <template #title> {{ t('designer.newFileTitle') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            v-model="newFileName"
            :label="t('designer.newFileLabel')"
            placeholder="my-forms.yaml"
            icon="file"
            :help="t('designer.newFileHelp')"
            @keyup_enter="addFile()"
          />
        </template>
        <template #footer>
          <BsButton icon="plus" @click="addFile()">{{ t('common.create') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - import a yaml file : the forms it holds, into a forms file (AppImportPickDialog) -->
      <AppImportPickDialog
        v-if="showImportModal"
        :title="t('designer.importTitle')"
        :help="t('designer.importHelp')"
        :entries="importCandidates"
        :targets="importFileOptions"
        v-model:target="importTarget"
        :targetLabel="t('designer.targetFile')"
        targetIcon="file"
        :skipped="importSkipped > 0 ? t('designer.importSkipped', importSkipped) : ''"
        @import="doImport()"
        @close="showImportModal = false"
      />
      <!-- Modal - import a yaml file : its categories or constants, into the file open -->
      <AppImportPickDialog
        v-if="keyImport"
        :title="keyImportTitle"
        :help="t('designer.imports.entriesHelp')"
        :entries="keyImport.entries"
        :skipped="keyImport.skipped > 0 ? t('designer.imports.entriesNotRead', keyImport.skipped) : ''"
        @import="doKeyImport()"
        @close="keyImport = null"
      />

      <!-- Modal - where a Push goes : local content into a repository of its section's usage, or the
           forms' repository among several (AppPushTargetDialog) -->
      <AppPushTargetDialog
        v-if="pushTarget"
        :title="pushTarget.title"
        :help="pushTarget.help"
        :repositories="pushTarget.repositories"
        :selected="pushTarget.selected"
        :canCreate="pushTarget.canCreate"
        :busy="pushTargetBusy || busy"
        :pushAll="pushTarget.pushAll"
        @push="onPushTarget"
        @pushAll="onPushTargetAll"
        @newRepository="onPushTargetNew"
        @close="pushTarget = null"
      />
      <!-- a new repository for it : the repositories' New dialog, over the push dialog (only for a user
           who may create a repository) -->
      <div v-if="canCreateRepositories && pushTarget" class="af-nested-dialogs">
        <AppAdminMulti
          ref="repoDialog"
          :apiVersion="2"
          :settings="repoDialogSettings"
          dialogOnly
          canCreateChoices
          @created="onRepoCreated"
        />
      </div>

      <!-- Modal - choose repository to load -->
      <BsModal v-if="showLoadModal" @close="showLoadModal = false" icon="cloud-arrow-down">
        <template #title> {{ t('designer.loadChooseTitle') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            type="select"
            icon="code-branch"
            v-model="loadRepo"
            :values="loadRepoOptions"
            name="loadRepo"
            :label="t('designer.pushRepoLabel')"
          />
        </template>
        <template #footer>
          <BsButton icon="cloud-arrow-down" @click="pullAndReload(loadRepo)">{{ t('designer.loadFromRepo') }}</BsButton>
          <BsButton icon="cloud-arrow-down" @click="pullAndReload()">{{ t('designer.loadAll') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - an admin releases somebody else's lock -->
      <BsModal v-if="action == 'forceRelease'" size="md" @close="resetAction()" icon="unlock" :footerClose="false">
        <template #title>{{ t('designer.releaseTitle') }}</template>
        <template #default>
          <p class="mb-0 fs-6">
            {{ t('designer.releaseAdminOnly') }}<br /><br />
            {{ t('designer.releaseConfirm', { user: lock?.lock?.username }) }}<br /><br />
            {{ t('designer.releaseLoss', { user: lock?.lock?.username }) }}
          </p>
        </template>
        <template #footer>
          <BsButton icon="check" colorClass="danger" @click="nextAction(true)">{{ t('common.yes') }}</BsButton>
          <BsButton icon="times" @click="resetAction()">{{ t('common.no') }}</BsButton>
        </template>
      </BsModal>

      <!-- modal - confirm reload (discards unsaved changes) -->
      <BsModal v-if="action == 'confirmReload'" size="md" @close="nextAction(false)" icon="download">
        <template #title> {{ t('designer.reloadTitle') }} </template>
        <template #default>
          <p class="mb-0 fs-6 user-select-none">{{ t('designer.reloadConfirm') }}</p>
        </template>
        <template #footer>
          <BsButton icon="times" @click="nextAction(false)">{{ t('common.cancel') }}</BsButton>
          <BsButton icon="download" @click="nextAction(true)">{{ t('designer.reloadDiscard') }}</BsButton>
        </template>
      </BsModal>

      <BsModal v-if="action == 'restore'" @close="resetAction()" icon="undo">
        <template #title> {{ t('designer.restoreBackup') }} </template>
        <template #default>
          <div v-if="repoConfigMode" class="text-muted mb-2">{{ t('designer.restoreConfigOnly') }}</div>
          <div v-if="backups.length === 0" class="text-muted">{{ t('designer.noBackups') }}</div>
          <template v-else>
            <BsInput
              type="select_advanced"
              icon="box-archive"
              v-model="backupToRestore"
              :values="backups"
              :required="true"
              name="backup"
              :label="t('designer.backup')"
              :sticky="true"
              :hasError="!backupToRestore"
            />
            <BsInput type="checkbox" v-model="backupBeforeRestore" :label="t('designer.backupBeforeRestore')" />
          </template>
        </template>
        <template #footer>
          <!-- nothing picked : restoring would dereference a null backup.
               No resetAction() after it : restoreBackup closes this modal itself once the
               restore is done, and with unsaved edits it swaps it for the reload confirm -
               which a trailing resetAction() cleared again at once, so Restore did nothing. -->
          <BsButton icon="undo" :disabled="!backupToRestore" @click="restoreBackup()">{{
            t('designer.restore')
          }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - rename file -->
      <BsModal v-if="showRenameModal" @close="showRenameModal = false" icon="pen">
        <template #title> {{ t('designer.renameFile') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            v-model="renameValue"
            :label="t('designer.newFileLabel')"
            icon="file"
            @keyup_enter="doRenameFile()"
          />
        </template>
        <template #footer>
          <BsButton icon="check" @click="doRenameFile()">{{ t('designer.rename') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - move form to file -->
      <BsModal v-if="showMoveModal" @close="showMoveModal = false" icon="arrow-right-arrow-left">
        <template #title> {{ t('designer.moveToFile') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            type="select"
            icon="file"
            v-model="moveTarget"
            :values="moveFileOptions"
            :label="t('designer.targetFile')"
          />
        </template>
        <template #footer>
          <BsButton icon="check" @click="doMoveToFile()">{{ t('designer.move') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - move file to folder -->
      <BsModal v-if="showMoveFileModal" @close="showMoveFileModal = false" icon="folder-open">
        <template #title> {{ t('designer.moveFileToFolder') }} </template>
        <template #default>
          <p class="fs-6 user-select-none mb-3">{{ moveFileSource }}</p>
          <BsInput
            :isFloating="false"
            type="select"
            icon="folder"
            v-model="moveFileTarget"
            :values="moveFileFolderOptions"
            :label="t('designer.targetFolder')"
          />
        </template>
        <template #footer>
          <BsButton icon="check" @click="doMoveFileToFolder()">{{ t('designer.move') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - an earlier version of the file or the runtime environment open (the shared dialog) -->
      <AppRestoreVersionDialog
        v-if="showRestoreVersion"
        :versions="restoreVersions.versions"
        :source="restoreVersions.source"
        :current="restoreCurrentText"
        :load="loadRestoreVersion"
        :busy="busy"
        @restore="restoreVersion"
        @close="showRestoreVersion = false"
      />

      <!-- Modal - diff -->
      <BsModal v-if="showDiffModal" @close="showDiffModal = false" icon="code-compare">
        <template #title> {{ t('designer.diff') }} </template>
        <template #default>
          <!-- the shared line diff (AppTextDiff), as the Restore dialog's -->
          <AppTextDiff :before="diffSaved" :after="diffCurrent" :emptyText="t('designer.noChanges')" />
        </template>
      </BsModal>

      <!-- Modal - icon picker -->
      <BsModal v-if="showIconPicker" @close="showIconPicker = false" icon="icons">
        <template #title> {{ t('designer.chooseIcon') }} </template>
        <template #default>
          <!-- Preview -->
          <div class="icon-section-header mb-2">
            <span class="fw-semibold">{{ t('designer.preview') }}</span>
          </div>
          <div
            class="d-flex align-items-center justify-content-center py-3 mb-3 rounded"
            style="background: var(--bs-tertiary-bg)"
          >
            <FaIcon
              v-if="iconForm.icon"
              :icon="iconForm.icon"
              :size="iconForm.iconSize || '3x'"
              :color="iconForm.iconColor || undefined"
              :overlayIcon="iconForm.overlayIcon || undefined"
              :overlayIconColor="iconForm.overlayIconColor"
              :overlayIconCircle="iconForm.overlayIconCircle"
              :overlayIconText="iconForm.overlayIconText || undefined"
              :overlayIconTextPosition="iconForm.overlayIconTextPosition"
              :overlayIconTextColor="iconForm.overlayIconTextColor"
            />
            <span v-else class="text-muted">{{ t('designer.noIconSelected') }}</span>
          </div>

          <!-- Icons section -->
          <div class="icon-section-header mb-2" role="button" @click="iconSections.icons = !iconSections.icons">
            <FaIcon :icon="iconSections.icons ? 'chevron-down' : 'chevron-right'" class="me-2 tree-chevron" size="xs" />
            <span class="fw-semibold">{{ t('designer.chooseIcon') }}</span>
          </div>
          <div v-if="iconSections.icons" class="mb-2">
            <BsInput
              :isFloating="false"
              v-model="iconSearch"
              :label="t('designer.searchIcons')"
              icon="magnifying-glass"
              :placeholder="t('common.search')"
            />
            <div class="icon-grid mt-2">
              <div
                v-for="ic in filteredIcons"
                :key="'icon-' + ic"
                class="icon-cell"
                :class="{ 'icon-selected': iconForm.icon === ic }"
                role="button"
                :title="ic"
                @click="pickIcon(ic)"
              >
                <FaIcon :icon="ic" size="xl" />
                <small class="icon-label">{{ ic }}</small>
              </div>
            </div>
            <div v-if="filteredIcons.length === 0" class="text-muted text-center py-3">
              {{ t('designer.noIconsFound') }}
            </div>
          </div>

          <!-- Color & Size section -->
          <div class="icon-section-header mb-2" role="button" @click="iconSections.style = !iconSections.style">
            <FaIcon :icon="iconSections.style ? 'chevron-down' : 'chevron-right'" class="me-2 tree-chevron" size="xs" />
            <span class="fw-semibold">{{ t('designer.colorAndSize') }}</span>
          </div>
          <div v-if="iconSections.style" class="mb-2">
            <div class="row g-2">
              <div class="col-6">
                <BsInput
                  :isFloating="false"
                  type="select"
                  v-model="iconForm.iconColor"
                  :values="iconColorOptions"
                  :label="t('designer.iconColor')"
                  icon="droplet"
                />
              </div>
              <div class="col-6">
                <BsInput
                  :isFloating="false"
                  type="select"
                  v-model="iconForm.iconSize"
                  :values="iconSizeOptions"
                  :label="t('designer.iconSize')"
                  icon="up-right-and-down-left-from-center"
                />
              </div>
            </div>
          </div>

          <!-- Overlay section -->
          <div class="icon-section-header mb-2" role="button" @click="iconSections.overlay = !iconSections.overlay">
            <FaIcon
              :icon="iconSections.overlay ? 'chevron-down' : 'chevron-right'"
              class="me-2 tree-chevron"
              size="xs"
            />
            <span class="fw-semibold">{{ t('designer.overlaySettings') }}</span>
          </div>
          <div v-if="iconSections.overlay" class="mb-2">
            <div class="row g-2">
              <div class="col-6">
                <BsInput
                  :isFloating="false"
                  v-model="iconForm.overlayIcon"
                  :label="t('designer.overlayIcon')"
                  icon="layer-group"
                  :placeholder="t('designer.overlayIconPlaceholder')"
                />
              </div>
              <div class="col-6">
                <BsInput
                  :isFloating="false"
                  type="select"
                  v-model="iconForm.overlayIconColor"
                  :values="iconColorOptions.filter((o) => o.value)"
                  :label="t('designer.overlayColor')"
                  icon="droplet"
                />
              </div>
            </div>
            <div class="py-1 mb-2">
              <BsInput
                :isFloating="false"
                :isInline="true"
                type="checkbox"
                v-model="iconForm.overlayIconCircle"
                :isSwitch="true"
                :label="t('designer.overlayCircle')"
              />
            </div>
            <div class="row g-2">
              <div class="col-4">
                <BsInput
                  :isFloating="false"
                  v-model="iconForm.overlayIconText"
                  :label="t('designer.overlayText')"
                  icon="font"
                  :placeholder="t('designer.overlayTextPlaceholder')"
                />
              </div>
              <div class="col-4">
                <BsInput
                  :isFloating="false"
                  type="select"
                  v-model="iconForm.overlayIconTextPosition"
                  :values="overlayPositionOptions"
                  :label="t('designer.overlayPosition')"
                  icon="arrows-up-down-left-right"
                />
              </div>
              <div class="col-4">
                <BsInput
                  :isFloating="false"
                  type="select"
                  v-model="iconForm.overlayIconTextColor"
                  :values="iconColorOptions.filter((o) => o.value)"
                  :label="t('designer.overlayTextColor')"
                  icon="droplet"
                />
              </div>
            </div>
          </div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyIconForm()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - add category -->
      <BsModal v-if="showAddCategory" @close="showAddCategory = false" icon="folder-tree">
        <template #title> {{ t('designer.addCategory') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            v-model="newCatName"
            :label="t('designer.categoryName')"
            icon="heading"
            :placeholder="t('designer.categoryNamePlaceholder')"
            class="mb-3"
          />
          <BsInput
            v-if="parentCatOptions.length > 1"
            :isFloating="false"
            type="select"
            icon="folder-tree"
            v-model="newCatParent"
            :values="parentCatOptions"
            valueKey="value"
            labelKey="label"
            :label="t('designer.parentCategory')"
            class="mb-3"
          />
          <div class="fw-semibold mb-2">{{ t('designer.chooseIcon') }}</div>
          <div class="d-flex align-items-center gap-2 mb-3 p-2 rounded" style="background: var(--bs-tertiary-bg)">
            <FaIcon :icon="newCatIcon" size="2x" />
            <span class="text-muted">{{ newCatIcon }}</span>
          </div>
          <BsInput
            :isFloating="false"
            v-model="catIconSearch"
            :label="t('designer.searchIcons')"
            icon="magnifying-glass"
            :placeholder="t('common.search')"
            class="mb-2"
          />
          <div class="icon-grid">
            <div
              v-for="ic in filteredCatIcons"
              :key="'caticon-' + ic"
              class="icon-cell"
              :class="{ 'icon-selected': newCatIcon === ic }"
              role="button"
              :title="ic"
              @click="newCatIcon = ic"
            >
              <FaIcon :icon="ic" size="xl" />
              <small class="icon-label">{{ ic }}</small>
            </div>
          </div>
          <div v-if="filteredCatIcons.length === 0" class="text-muted text-center py-3">
            {{ t('designer.noIconsFound') }}
          </div>
        </template>
        <template #footer>
          <BsButton icon="plus" @click="doAddCategory()">{{ t('designer.addCategory') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - edit categories -->
      <BsModal v-if="showEditCategories" @close="showEditCategories = false" icon="folder-tree">
        <template #title> {{ t('designer.editCategories') }} </template>
        <template #default>
          <div v-if="editCats.length === 0" class="text-muted text-center py-3">{{ t('designer.noCategories') }}</div>
          <!-- a form references a category by its PATH, so a move or a rename leaves
               those forms pointing at something that is no longer there -->
          <div v-if="editCatMovedPaths.length > 0" class="alert alert-warning py-2" role="alert">
            {{ t('settings.settingsPage.categoryPathsChanged', { paths: editCatMovedPaths.join(', ') }) }}
          </div>
          <div
            v-for="(row, idx) in flatEditCats"
            :key="'editcat-' + idx"
            class="d-flex align-items-end gap-2 mb-2"
            :style="{ paddingLeft: row.depth * 1 + 'rem' }"
          >
            <FaIcon
              v-if="row.depth > 0"
              icon="level-up-alt"
              class="text-muted fa-rotate-90 flex-shrink-0"
              style="font-size: 0.75rem; margin-bottom: 0.75rem"
            />
            <div class="flex-shrink-0">
              <label v-if="idx === 0" class="form-label fw-bold">{{ t('designer.categoryIcon') }}</label>
              <!-- the icon chosen before its dropdown, as the input-group icon of every dialog's
                   field : clicked, it opens the icon grid -->
              <div class="input-group" style="width: 14.5rem">
                <span
                  :role="isDefaultEditCat(row.cat, row.depth) ? undefined : 'button'"
                  class="input-group-text"
                  :class="{ 'border-primary': editCatIconIdx === idx }"
                  :title="t('designer.chooseIcon')"
                  @click="editCatPickIcon(idx)"
                >
                  <FaIcon :fixedwidth="true" :icon="row.cat.icon" />
                </span>
                <select class="form-select" v-model="row.cat.icon" :disabled="isDefaultEditCat(row.cat, row.depth)">
                  <option v-for="ic in availableIcons" :key="'selicon-' + idx + '-' + ic" :value="ic">{{ ic }}</option>
                </select>
              </div>
            </div>
            <div class="flex-grow-1">
              <label v-if="idx === 0" class="form-label fw-bold">{{ t('designer.categoryName') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="heading" /></span>
                <input
                  type="text"
                  class="form-control"
                  v-model="row.cat.name"
                  :disabled="isDefaultEditCat(row.cat, row.depth)"
                />
              </div>
            </div>
            <!-- the schema pins the Default category : no rename, no restyle, no
                 delete and no subcategories (same rule as the settings page) -->
            <template v-if="!isDefaultEditCat(row.cat, row.depth)">
              <!-- reorganize : indent makes the row above the parent, outdent lifts it
                   back out. Greyed instead of hidden so the row does not reshuffle. -->
              <span
                :role="canMoveUp(editCats, row.cat) ? 'button' : undefined"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
                :class="canMoveUp(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="canMoveUp(editCats, row.cat) && editCatMove(moveCategoryUp, row.cat)"
                :title="t('designer.moveUp')"
              >
                <font-awesome-icon icon="chevron-up" style="color: var(--bs-secondary)" />
              </span>
              <span
                :role="canMoveDown(editCats, row.cat) ? 'button' : undefined"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
                :class="canMoveDown(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="canMoveDown(editCats, row.cat) && editCatMove(moveCategoryDown, row.cat)"
                :title="t('designer.moveDown')"
              >
                <font-awesome-icon icon="chevron-down" style="color: var(--bs-secondary)" />
              </span>
              <span
                :role="canIndent(editCats, row.cat) ? 'button' : undefined"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
                :class="canIndent(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="canIndent(editCats, row.cat) && editCatMove(indentCategory, row.cat)"
                :title="t('settings.settingsPage.indentCategory')"
              >
                <font-awesome-icon icon="indent" style="color: var(--bs-secondary)" />
              </span>
              <span
                :role="canOutdent(editCats, row.cat) ? 'button' : undefined"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border"
                :class="canOutdent(editCats, row.cat) ? 'border-secondary' : 'border-secondary-subtle opacity-50'"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="canOutdent(editCats, row.cat) && editCatMove(outdentCategory, row.cat)"
                :title="t('settings.settingsPage.outdentCategory')"
              >
                <font-awesome-icon icon="outdent" style="color: var(--bs-secondary)" />
              </span>
              <span
                role="button"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border border-secondary"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="editCatAddSub(row.cat)"
                :title="t('designer.addSubcategory')"
              >
                <font-awesome-icon icon="plus" style="color: var(--bs-secondary)" />
              </span>
              <span
                role="button"
                class="d-flex align-items-center justify-content-center flex-shrink-0 rounded border border-danger"
                style="width: 2.5rem; height: calc(2.25rem + 2px)"
                @click="editCatRemove(row.cat)"
                :title="t('common.delete')"
              >
                <font-awesome-icon icon="trash" style="color: var(--bs-danger)" />
              </span>
            </template>
            <span
              v-else
              class="badge bg-secondary-subtle text-muted d-flex align-items-center flex-shrink-0"
              style="height: calc(2.25rem + 2px)"
              >{{ t('settings.settingsPage.requiredItem') }}</span
            >
          </div>
          <div v-if="editCatIconIdx !== null" class="mt-2 p-3 rounded" style="background: var(--bs-tertiary-bg)">
            <div class="fw-semibold mb-2">
              {{ t('designer.chooseIcon') }}: {{ flatEditCats[editCatIconIdx]?.cat?.name || '' }}
            </div>
            <BsInput
              :isFloating="false"
              v-model="editCatIconSearch"
              :label="t('designer.searchIcons')"
              icon="magnifying-glass"
              :placeholder="t('common.search')"
              class="mb-2"
            />
            <div class="icon-grid">
              <div
                v-for="ic in filteredEditCatIcons"
                :key="'ecicon-' + ic"
                class="icon-cell"
                :class="{ 'icon-selected': flatEditCats[editCatIconIdx]?.cat?.icon === ic }"
                role="button"
                :title="ic"
                @click="editCatSelectIcon(editCatIconIdx, ic)"
              >
                <FaIcon :icon="ic" size="xl" />
                <small class="icon-label">{{ ic }}</small>
              </div>
            </div>
            <div v-if="filteredEditCatIcons.length === 0" class="text-muted text-center py-3">
              {{ t('designer.noIconsFound') }}
            </div>
          </div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyEditCategories()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - add constant -->
      <BsModal v-if="showAddConstant" @close="showAddConstant = false" icon="sliders">
        <template #title> {{ t('designer.addConstant') }} </template>
        <template #default>
          <div class="mb-3">
            <label class="form-label fw-bold">{{ t('designer.parentConstant') }}</label>
            <div class="input-group">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="sitemap" /></span>
              <select class="form-select" v-model="newConstParent" :disabled="!hasAnyConstants">
                <option value="">{{ t('designer.topLevel') }}</option>
                <option v-for="(p, idx) in addConstParents" :key="'constparent-' + idx" :value="String(idx)">
                  {{ p.label }}
                </option>
              </select>
            </div>
          </div>
          <BsInput
            :isFloating="false"
            v-model="newConstKey"
            :label="t('settings.settingsPage.key')"
            icon="tag"
            placeholder="CONSTANT_NAME"
            class="mb-3"
          />
          <BsInput
            :isFloating="false"
            type="textarea"
            :rows="3"
            v-model="newConstValue"
            :label="t('settings.settingsPage.value')"
            icon="pen"
            :placeholder="t('settings.settingsPage.constantValuePlaceholder')"
          />
        </template>
        <template #footer>
          <BsButton icon="plus" @click="doAddConstant()">{{ t('designer.addConstant') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - edit constants -->
      <BsModal v-if="showEditConstants" @close="showEditConstants = false" icon="sliders">
        <template #title> {{ t('designer.editConstants') }} </template>
        <template #default>
          <div v-if="editConsts.length === 0" class="text-muted text-center py-3">
            {{ t('settings.settingsPage.noConstants') }}
          </div>
          <div
            v-for="(entry, idx) in flatEditConsts"
            :key="'editconst-' + entry.row._uid"
            class="d-flex align-items-end gap-2 mb-2"
            :style="{ paddingLeft: entry.depth * 1 + 'rem' }"
          >
            <FaIcon
              v-if="entry.depth > 0"
              icon="level-up-alt"
              class="text-muted fa-rotate-90 flex-shrink-0"
              style="font-size: 0.75rem; margin-bottom: 0.75rem"
            />
            <div class="flex-shrink-0" style="width: 14rem">
              <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
                t('settings.settingsPage.key')
              }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="tag" /></span>
                <input type="text" class="form-control" v-model="entry.row.key" />
              </div>
            </div>
            <div class="flex-grow-1">
              <template v-if="entry.row.children && entry.row.children.length > 0">
                <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
                  t('settings.settingsPage.value')
                }}</label>
                <div class="form-control bg-body-tertiary text-muted fst-italic" style="cursor: default">
                  {{ t('settings.settingsPage.subkeyCount', entry.row.children.length) }}
                </div>
              </template>
              <template v-else>
                <label v-if="idx === 0 || flatEditConsts[idx - 1].depth !== entry.depth" class="form-label fw-bold">{{
                  t('settings.settingsPage.value')
                }}</label>
                <div class="input-group">
                  <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="pen" /></span>
                  <textarea
                    class="form-control"
                    :rows="constantValueRows(entry.row.value)"
                    v-model="entry.row.value"
                    :placeholder="t('settings.settingsPage.constantValuePlaceholder')"
                  ></textarea>
                </div>
              </template>
            </div>
            <div class="d-flex gap-2 flex-shrink-0" style="margin-bottom: 1px">
              <span
                role="button"
                class="d-flex align-items-center justify-content-center rounded border border-secondary"
                style="width: 2.25rem; height: calc(2.25rem + 2px)"
                @click="editConstAddSub(entry.row)"
                :title="t('settings.settingsPage.addSubkey')"
              >
                <font-awesome-icon icon="plus" style="color: var(--bs-secondary)" />
              </span>
              <span
                role="button"
                class="d-flex align-items-center justify-content-center rounded border border-danger"
                style="width: 2.25rem; height: calc(2.25rem + 2px)"
                @click="editConstRemove(entry.row)"
                :title="t('common.delete')"
              >
                <font-awesome-icon icon="trash" style="color: var(--bs-danger)" />
              </span>
            </div>
          </div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyEditConstants()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - tile background picker -->
      <BsModal v-if="showTilePicker" @close="showTilePicker = false" icon="image">
        <template #title> {{ t('designer.chooseBackground') }} </template>
        <template #default>
          <div class="tile-grid">
            <div
              v-for="opt in tileOptions"
              :key="'tile-' + opt.value"
              class="tile-cell"
              :class="{ 'tile-selected': selectedTile === opt.value }"
              role="button"
              :title="opt.value"
              @click="selectedTile = opt.value"
            >
              <div class="tile-swatch" :style="{ backgroundColor: opt.color }"></div>
              <small class="tile-label">{{ opt.label }}</small>
            </div>
          </div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyTile()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - image picker -->
      <BsModal v-if="showImagePicker" @close="showImagePicker = false" icon="image">
        <template #title> {{ t('designer.chooseImage') }} </template>
        <template #default>
          <BsInput
            :isFloating="false"
            v-model="imageUrl"
            :label="t('designer.imageUrl')"
            icon="link"
            placeholder="https://... or data:image/..."
          />
          <div
            v-if="imageUrl"
            class="d-flex justify-content-center mt-3 p-3 rounded"
            style="background: var(--bs-tertiary-bg)"
          >
            <img :src="imageUrl" style="max-width: 100%; max-height: 200px; object-fit: contain" />
          </div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyImage()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - form settings -->

      <!-- Modal - categories picker -->
      <BsModal v-if="showCatPicker" @close="showCatPicker = false" size="lg" icon="folder-tree">
        <template #title> {{ t('designer.assignCategories') }} </template>
        <template #default>
          <div v-if="flatCategoriesForPicker && flatCategoriesForPicker.length" class="d-flex flex-column gap-2">
            <!-- the indent has to ADD to Bootstrap's own `.form-check` padding-left
                 (1.5em) : that padding is what holds the checkbox, which is floated
                 with `margin-left: -1.5em`. Setting padding-left to the bare indent
                 overrode it, so a depth-0 row got 0 padding and its checkbox hung
                 outside the modal's left edge. -->
            <div
              v-for="row in flatCategoriesForPicker"
              :key="'cat-' + row.path"
              class="form-check"
              role="button"
              @click="toggleCat(row.path)"
              :style="{ paddingLeft: `calc(1.5em + ${row.depth * 1.25}rem)` }"
            >
              <input
                class="form-check-input"
                type="checkbox"
                :checked="selectedCats.includes(row.path)"
                @click.stop="toggleCat(row.path)"
              />
              <label class="form-check-label d-flex align-items-center gap-2" role="button">
                <FaIcon :icon="row.icon || 'folder'" />
                <span>{{ row.name }}</span>
              </label>
            </div>
          </div>
          <div v-else class="text-muted">{{ t('designer.noCategories') }}</div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyCats()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - insert a constant reference into the form -->
      <BsModal v-if="showInsertConstant" @close="showInsertConstant = false" size="lg" icon="sliders">
        <template #title> {{ t('designer.insertConstant') }} </template>
        <template #default>
          <p class="text-muted small mb-3">{{ t('designer.insertConstantHelp') }}</p>
          <div v-if="insertableConstants.length" class="list-group">
            <button
              v-for="c in insertableConstants"
              :key="'ins-' + c.path"
              type="button"
              class="list-group-item list-group-item-action d-flex justify-content-between align-items-center gap-3"
              @click="insertConstant(c.path)"
            >
              <code class="text-nowrap">$({{ c.path }})</code>
              <span class="text-muted small text-truncate">{{ c.value }}</span>
            </button>
          </div>
          <div v-else class="text-muted">{{ t('designer.noConstants') }}</div>
        </template>
        <template #footer>
          <BsButton icon="plus" @click="newConstantFromInsert()">{{ t('designer.addConstant') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - roles picker -->
      <BsModal v-if="showRolePicker" @close="showRolePicker = false" size="lg" icon="user-shield">
        <template #title> {{ t('designer.assignRoles') }} </template>
        <template #default>
          <div v-if="rolesObj && rolesObj.length" class="d-flex flex-column gap-2">
            <div
              v-for="role in rolesObj"
              :key="'role-' + role.name"
              class="form-check"
              role="button"
              @click="toggleRole(role.name)"
            >
              <input
                class="form-check-input"
                type="checkbox"
                :checked="selectedRoles.includes(role.name)"
                @click.stop="toggleRole(role.name)"
              />
              <label class="form-check-label" role="button">{{ role.name }}</label>
            </div>
          </div>
          <div v-else class="text-muted">{{ t('designer.noRoles') }}</div>
        </template>
        <template #footer>
          <BsButton icon="check" @click="applyRoles()">{{ t('common.apply') }}</BsButton>
        </template>
      </BsModal>

      <!-- Modal - field properties editor -->

      <!-- Context menu -->
      <Teleport to="body">
        <div
          v-if="ctxMenu.show"
          class="ctx-menu"
          :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
          @click="closeContextMenu()"
        >
          <template v-if="ctxMenu.target?.type === 'file'">
            <div class="ctx-item" @click="ctxAddFormToFile()">
              <FaIcon icon="plus" class="me-2" size="sm" />{{ t('designer.addForm') }}
            </div>
            <hr class="ctx-divider" />
            <div
              class="ctx-item"
              :class="{ 'ctx-item-disabled': !ctxMenu.target?.source || fileHoldsReadOnly(ctxMenu.target?.source) }"
              @click="ctxRenameFile()"
            >
              <FaIcon icon="pen" class="me-2" size="sm" />{{ t('designer.renameFile') }}
            </div>
            <!-- the base file is not a file on disk : it can't be duplicated -->
            <div class="ctx-item" :class="{ 'ctx-item-disabled': !ctxMenu.target?.source }" @click="ctxDuplicateFile()">
              <FaIcon icon="copy" class="me-2" size="sm" />{{ t('designer.duplicateFile') }}
            </div>
            <div class="ctx-item" @click="ctxDownloadFile()">
              <FaIcon icon="download" class="me-2" size="sm" />{{ t('designer.downloadFile') }}
            </div>
            <!-- the base file is not a file on disk : it can't be moved or deleted -->
            <div
              class="ctx-item"
              :class="{
                'ctx-item-disabled':
                  folders.length === 0 || !ctxMenu.target?.source || fileHoldsReadOnly(ctxMenu.target?.source),
              }"
              @click="ctxMoveFileToFolder()"
            >
              <FaIcon icon="arrow-right" class="me-2" size="sm" />{{ t('designer.moveFileToFolder') }}
            </div>
            <hr class="ctx-divider" />
            <div
              class="ctx-item ctx-item-danger"
              :class="{ 'ctx-item-disabled': !ctxMenu.target?.source || fileHoldsReadOnly(ctxMenu.target?.source) }"
              @click="ctxDeleteFile()"
            >
              <FaIcon icon="trash" class="me-2" size="sm" />{{ t('designer.deleteFile') }}
            </div>
          </template>
          <template v-if="ctxMenu.target?.type === 'folder'">
            <div class="ctx-item" @click="ctxAddFileToFolder()">
              <FaIcon icon="plus" class="me-2" size="sm" />{{ t('designer.newFile') }}
            </div>
            <!-- the root is the section's own folder : never deleted from here -->
            <hr v-if="!ctxMenu.target?.root" class="ctx-divider" />
            <div
              v-if="!ctxMenu.target?.root"
              class="ctx-item ctx-item-danger"
              :class="{ 'ctx-item-disabled': folderHoldsReadOnly(ctxMenu.target?.path) }"
              @click="ctxDeleteFolder()"
            >
              <FaIcon icon="trash" class="me-2" size="sm" />{{ t('designer.deleteFolder') }}
            </div>
          </template>
          <template v-if="ctxMenu.target?.type === 'form'">
            <div class="ctx-item" @click="ctxDuplicateForm()">
              <FaIcon icon="copy" class="me-2" size="sm" />{{ t('designer.duplicateForm') }}
            </div>
            <div
              class="ctx-item"
              :class="{ 'ctx-item-disabled': readOnlyForm(ctxMenu.target?.id) }"
              @click="ctxMoveToFile()"
            >
              <FaIcon icon="arrow-right" class="me-2" size="sm" />{{ t('designer.moveToFile') }}
            </div>
            <hr class="ctx-divider" />
            <div
              class="ctx-item ctx-item-danger"
              :class="{ 'ctx-item-disabled': readOnlyForm(ctxMenu.target?.id) }"
              @click="ctxDeleteFormFromMenu()"
            >
              <FaIcon icon="trash" class="me-2" size="sm" />{{ t('designer.deleteForm') }}
            </div>
          </template>
        </div>
        <div
          v-if="ctxMenu.show"
          class="ctx-backdrop"
          @click="closeContextMenu()"
          @contextmenu.prevent="closeContextMenu()"
        ></div>
      </Teleport>

      <BsOffCanvas
        v-if="showWarnings"
        :show="true"
        icon="triangle-exclamation"
        :title="t('designer.warnings')"
        @close="showWarnings = false"
      >
        <template #default>
          <!-- a warning takes you to what it is about : the form it names, or
               the config tab that holds the section -->
          <p
            v-for="(w, i) in warnings"
            :key="'warning' + i"
            class="mb-3 warning-entry"
            role="button"
            :title="t('designer.warnGoTo')"
            v-html="w.html"
            @click="goToWarning(w)"
          ></p>
        </template>
      </BsOffCanvas>
      <!-- titled after the open view, like the jobs and profile pages ; until the designer is
           started (nothing can be opened yet) after the lock it needs -->
      <AppSettings
        v-if="authenticated"
        :title="pageTitle.title"
        :crumbs="titleCrumbs"
        :description="tabDescription"
        :icon="pageTitle.icon"
      >
        <!-- the item's views, on top of its card, once the designer runs : its YAML ; the categories
             and constants as tables (Visual) ; a form's preview -->
        <template v-if="lock && lock.match && loaded" #tabs>
          <ul class="nav nav-tabs mb-0 designer-tabs">
            <li v-if="hasYaml(currentTab)" class="nav-item">
              <a class="nav-link" :class="{ active: editorView === 'yaml' }" href="#" @click.prevent="showView('yaml')">
                <FaIcon icon="code" class="me-1" />
                YAML
              </a>
            </li>
            <!-- the categories, the constants and a form as outlines, on the same YAML -->
            <li v-if="hasVisual(currentTab) && (currentTab != 'Forms' || currentForm)" class="nav-item">
              <a
                class="nav-link"
                :class="{ active: editorView === 'visual' }"
                href="#"
                @click.prevent="showView('visual')"
              >
                <FaIcon icon="table-list" class="me-1" />
                {{ t('designer.visual') }}
              </a>
            </li>
            <!-- a form's preview : the form rendered from its YAML as it is now ; the categories' :
                 the Forms page's menu, from them ; a workflow drawn, an inventory's tree, the
                 schedules' next runs (still to build) -->
            <li v-if="hasPreview(currentTab) && (currentTab != 'Forms' || currentForm)" class="nav-item">
              <a
                class="nav-link"
                :class="{ active: editorView === 'preview' }"
                href="#"
                @click.prevent="showView('preview')"
              >
                <FaIcon :icon="currentTab === 'RteImages' ? 'file-code' : 'eye'" class="me-1" />
                <!-- an RTE image's : the files it builds from, the Dockerfile first -->
                {{ currentTab === 'RteImages' ? t('designer.rte.files') : t('designer.preview') }}
              </a>
            </li>
          </ul>
        </template>
        <template #feedback>
          <Transition appear>
            <div v-if="warnings.length > 0" class="ms-2">
              <button @click="showWarnings = !showWarnings" class="btn btn-warning me-3">
                <span class="me-2">
                  <font-awesome-icon icon="exclamation-triangle" />
                </span>
                <span class="mr-1"
                  >{{ showWarnings ? t('designer.hideWarnings') : t('designer.hasWarnings') }}
                  {{ t('designer.warnings') }}
                </span>
              </button>
            </div>
          </Transition>
        </template>
        <!-- the search of the section's tree at the left, the designer's on/off switch at the right -->
        <template #headerActions>
          <!-- always in its place ; usable on the YAML tab once the designer is mine (locked by me) :
               it marks what it finds in the YAML open. Disabled while the designer is off or someone
               else's, and on the Visual and Preview tabs -->
          <BsSearch v-model="editorSearch" :disabled="!lock?.match || editorView !== 'yaml'" />
          <template v-if="lock">
            <popper v-if="lock.lock && !lock.match">
              <!-- someone else's : the switch on and disabled, the lock is theirs until they
                   turn the designer off -->
              <div class="form-check form-switch d-inline-flex align-items-center ms-3 mb-0 designer-switch-other">
                <input class="form-check-input" type="checkbox" :checked="true" disabled />
                <label class="form-check-label" style="margin-left: 0.75rem">
                  <font-awesome-icon icon="lock" size="sm" class="me-1" />{{
                    t('designer.lockedByUser', { user: lock.lock.username })
                  }}
                </label>
              </div>
              <template #content>
                {{ t('designer.user') }}: {{ lock.lock.username }}<br />
                {{ t('designer.type') }}: {{ lock.lock.type }}<br />
                {{ t('designer.created') }}: {{ lockAge }}
              </template>
            </popper>
            <!-- an admin releases somebody else's lock (one its holder cannot release any more) -->
            <BsButton
              v-if="lock.lock && !lock.match && store.isAdmin"
              icon="unlock"
              cssClass="designer-release"
              colorClass="danger"
              @click="forceRelease()"
              >{{ t('designer.release') }}</BsButton
            >
            <div v-else class="form-check form-switch d-inline-flex align-items-center ms-3 mb-0">
              <input
                class="form-check-input"
                type="checkbox"
                :checked="lock.match"
                @change="onLockToggle"
                role="button"
              />
              <label
                class="form-check-label"
                :class="lock.match ? 'text-success' : ''"
                style="margin-left: 0.75rem"
                role="button"
                @click="onLockToggle"
              >
                <font-awesome-icon :icon="lock.match ? 'lock' : 'unlock'" size="sm" class="me-1" />{{
                  lock.match ? t('designer.lockedByMe') : t('designer.startDesigner')
                }}
              </label>
            </div>
          </template>
        </template>
        <template #default>
          <!-- loading (the lock not read yet, or being taken) : the editor's lines as grey placeholders,
               filling the card (which fills the page) -->
          <AppSkeleton v-if="lockLoading || !lockRead" shape="editor" :count="40" />
          <!-- someone else holds the lock : nothing shown, only who, as when the designer is off -->
          <div
            v-else-if="lock && lock.lock && !lock.match"
            class="d-flex flex-column align-items-center justify-content-center py-5 text-muted"
          >
            <FaIcon icon="lock" style="font-size: 2.5rem; opacity: 0.3" class="mb-3" />
            <p class="mb-3 fw-semibold" style="font-size: 1.2rem">
              {{ t('designer.inUseBy', { user: lock.lock.username }) }}
            </p>
            <p class="fs-6 mb-0">{{ t('designer.inUseByHint', { user: lock.lock.username }) }}</p>
          </div>
          <!-- the configuration could not be read : said, with a Retry, rather than placeholders
               that never fill -->
          <div
            v-else-if="lock && !lock.free && !loaded && loadFailed"
            class="d-flex flex-column align-items-center justify-content-center py-5 text-muted"
          >
            <FaIcon icon="triangle-exclamation" style="font-size: 2.5rem; opacity: 0.3" class="mb-3" />
            <p class="mb-3 fw-semibold" style="font-size: 1.2rem">{{ t('designer.loadFailed') }}</p>
            <p class="fs-6 mb-3">{{ t('designer.loadFailedHint') }}</p>
            <BsButton icon="rotate-right" @click="loadForms()">{{ t('designer.retry') }}</BsButton>
          </div>
          <AppSkeleton v-else-if="lock && !lock.free && !loaded" shape="editor" :count="40" />
          <div
            v-else-if="lock && lock.free"
            class="d-flex flex-column align-items-center justify-content-center py-5 text-muted"
          >
            <FaIcon icon="unlock" style="font-size: 2.5rem; opacity: 0.3" class="mb-3" />
            <p class="mb-3 fw-semibold" style="font-size: 1.2rem">{{ t('designer.notLocked') }}</p>
            <p class="fs-6 mb-0">{{ t('designer.notLockedHint') }}</p>
          </div>
          <div v-else>
            <!-- the file picker of the import : hidden, openImport() clicks it -->
            <input ref="importInput" type="file" accept=".yaml,.yml,text/yaml" class="d-none" @change="onImportFile" />
            <!-- the categories' and the constants' : openKeyImport() clicks it -->
            <input
              ref="keyImportInput"
              type="file"
              accept=".yaml,.yml,text/yaml"
              class="d-none"
              @change="onKeyImportFile"
            />
            <!-- Every gap in the card matches its side padding : the card's 1px border plus
                 the body's 16px = 17px from the card edge. Above the buttons that is all there
                 is (no padding here) ; below them this 9px is followed by the 8px bottom
                 margin of the empty <label> BsInput always renders, 17px again ; and under
                 the editor the wrapper's margin is removed (see the global style block), so
                 the editor ends 17px above the card's bottom edge as well. -->
            <!-- a preview has no toolbar : the row then takes no room (unless a notice shows), and the
                 preview starts where the toolbar does -->
            <div
              class="d-flex align-items-center flex-wrap gap-2"
              :style="{
                paddingTop: 0,
                paddingBottom:
                  editorView === 'preview' && !lockError && !configTemplated && !(lock && !lock.match && !lock.free)
                    ? 0
                    : '9px',
              }"
            >
              <small
                v-if="lockError !== ''"
                class="d-inline-flex px-2 py-1 fw-semibold text-warning-emphasis bg-warning-subtle border border-warning-subtle rounded-2"
                >{{ lockError }}</small
              >
              <!-- the stored config is a ytt template : what the designer holds
                     is its expansion, so nothing here may be written back -->
              <small
                v-if="configTemplated"
                class="d-inline-flex px-2 py-1 fw-semibold text-warning-emphasis bg-warning-subtle border border-warning-subtle rounded-2"
                >{{ t('settings.settingsPage.configTemplated') }}</small
              >
              <template v-if="lock && lock.match && editorView !== 'preview'">
                <!-- the section's actions : their icons, titles and order from config/designerActions.js,
                     the same in every section (toolbarActions says which and what they do) -->
                <AppDesignerToolbar :actions="toolbarActions" />
              </template>
            </div>
            <div
              class="designer-layout"
              :class="{ 'designer-layout-preview': editorView === 'preview' }"
              :style="
                currentTab == 'Forms' || keyTab ? { gridTemplateColumns: explorerColumns(treeWidthPct) } : undefined
              "
            >
              <div class="designer-editor">
                <!-- Preview : the Forms page's menu, from the categories as they are now -->
                <div v-if="loaded && currentTab == 'Categories' && editorView === 'preview'" class="designer-preview">
                  <div class="designer-preview-bar">
                    <span class="text-body-secondary small">
                      <FaIcon icon="circle-info" class="me-1" />{{ t('designer.menuPreviewHint') }}
                    </span>
                  </div>
                  <div class="designer-menu-preview">
                    <AppFormsMenu
                      :formConfig="menuPreview"
                      :currentCategory="previewCategory"
                      preview
                      @select="(path) => (previewCategory = path)"
                    />
                  </div>
                </div>
                <!-- Visual : the categories as a table, on the same YAML (saved with Save) -->
                <div
                  v-else-if="loaded && currentTab == 'Categories' && editorView === 'visual'"
                  class="designer-visual"
                >
                  <AppCategoriesEditor
                    ref="visualEditor"
                    v-model="categoriesVisual"
                    :readOnly="!(lock && lock.match) || configTemplated || !canDesignForms"
                  />
                </div>
                <div v-else-if="loaded && currentTab == 'Categories'">
                  <BsInput
                    type="editor"
                    :readonly="!lock?.match || configTemplated || !canDesignForms"
                    :isFloating="false"
                    v-model="categoriesEdit"
                    @save="saveForms()"
                    @init="onEditorInit"
                    lang="yaml"
                    :theme="editorTheme"
                    :liveSync="true"
                    :style="editorStyle('100%')"
                  />
                </div>
                <!-- a section still to build : its Visual tab empty, its YAML an empty text area, nothing
                     saved -->
                <!-- the playbooks and the vars files : one explorer and the file open for the YAML and the
                     Visual tab alike (switching keeps the file and its changes) -->
                <div v-if="loaded && FILE_SECTIONS[currentTab]" class="designer-files">
                  <AppProjectFiles
                    ref="projectFiles"
                    :kind="FILE_SECTIONS[currentTab]"
                    :forms="formsForPreview"
                    :view="editorView"
                    :readOnly="!(lock && lock.match) || !canDesignFiles(FILE_SECTIONS[currentTab])"
                    :theme="editorTheme"
                    :editorStyle="editorStyle('100%')"
                    @init="onEditorInit"
                    @reveal="showView('yaml')"
                  />
                </div>
                <!-- the RTE images, their builds and the builders -->
                <div v-else-if="loaded && RTE_SECTIONS.includes(currentTab)" class="designer-files">
                  <AppRteImages
                    ref="rteSection"
                    :view="editorView"
                    :readOnly="!(lock && lock.match) || !canDesignRte"
                    :canBuild="canBuildRte"
                    :theme="editorTheme"
                    :editorStyle="editorStyle('100%')"
                    @init="onEditorInit"
                  />
                </div>
                <!-- a section's preview, still to build -->
                <div
                  v-else-if="loaded && draftSections.includes(currentTab) && editorView === 'preview'"
                  class="designer-visual d-flex flex-column"
                >
                  <AppDesignerEmpty :icon="'eye'" :title="t('designer.noFiles')" :text="t('designer.sectionToBuild')" />
                </div>
                <div
                  v-else-if="loaded && draftSections.includes(currentTab) && editorView === 'visual'"
                  class="designer-visual d-flex flex-column"
                >
                  <AppDesignerEmpty
                    :icon="tabs.find((x) => x.name === currentTab)?.icon"
                    :title="t('designer.noFiles')"
                    :text="t('designer.sectionToBuild')"
                  />
                </div>
                <!-- a section still to build : nothing to edit yet, nothing typed to lose -->
                <div
                  v-else-if="loaded && draftSections.includes(currentTab)"
                  class="designer-visual d-flex flex-column"
                >
                  <AppDesignerEmpty
                    :icon="tabs.find((x) => x.name === currentTab)?.icon"
                    :title="t('designer.noFiles')"
                    :text="t('designer.sectionToBuild')"
                  />
                </div>
                <!-- Preview : each constant, its reference ($(NAME)) and the forms using it -->
                <div v-if="loaded && currentTab == 'Constants' && editorView === 'preview'" class="designer-visual">
                  <AppValuesPreview :text="constants" mode="constants" :forms="formsForPreview" />
                </div>
                <!-- Visual : the constants as a table, on the same YAML (saved with Save) -->
                <div v-else-if="loaded && currentTab == 'Constants' && editorView === 'visual'" class="designer-visual">
                  <AppConstantsEditor
                    ref="visualEditor"
                    v-model="constantsVisual"
                    :readOnly="!(lock && lock.match) || configTemplated || !canDesignForms"
                  />
                </div>
                <div v-else-if="loaded && currentTab == 'Constants'">
                  <BsInput
                    type="editor"
                    :readonly="!lock?.match || configTemplated || !canDesignForms"
                    :isFloating="false"
                    v-model="constantsEdit"
                    @save="saveForms()"
                    @init="onEditorInit"
                    lang="yaml"
                    :theme="editorTheme"
                    :liveSync="true"
                    :style="editorStyle('100%')"
                  />
                </div>
                <div v-if="currentTab == 'Forms'">
                  <template v-if="loaded">
                    <!-- nothing selected (or the selection was just deleted) : the
                       pane would be blank, so say what to do with it -->
                    <div
                      v-if="!editorTarget"
                      class="d-flex flex-column align-items-center justify-content-center py-5 text-muted"
                    >
                      <FaIcon icon="pen-to-square" style="font-size: 2.5rem; opacity: 0.3" class="mb-3" />
                      <p class="mb-3 fw-semibold" style="font-size: 1.2rem">{{ t('designer.noFormSelected') }}</p>
                      <p class="fs-6 mb-0">{{ t('designer.noFormSelectedHint') }}</p>
                    </div>
                    <!-- ONE editor, keyed by the form it edits. This used to be rendered
                       inside v-for="f in files", and `files` is derived from the PARSED
                       yaml : the moment a keystroke left the document invalid the form's
                       source flipped to "Parsing issues", the enclosing v-for key changed
                       with it, and vue tore the editor down and mounted a new one - so
                       typing an incomplete line (which every line is, halfway through
                       typing it) threw away the ace instance along with the cursor and the
                       focus. Keying on currentForm keeps the editor alive while the yaml
                       is broken, and still gives each form its own instance - and its own
                       undo stack - when you switch forms. -->
                    <!-- the Preview tab : the form page in a frame, its own menu and header left out
                         (embed) ; refreshed with the YAML as it is now, or opened in a new window -->
                    <div v-if="editorTarget && editorView === 'preview'" class="designer-preview">
                      <div class="designer-preview-bar">
                        <span class="text-body-secondary small">
                          <FaIcon icon="circle-info" class="me-1" />{{ t('designer.previewHint') }}
                        </span>
                        <span class="d-flex gap-1">
                          <BsButton
                            icon="rotate-right"
                            :isIconButton="true"
                            :title="t('designer.previewRefresh')"
                            @click="refreshPreview"
                          />
                          <BsButton
                            icon="arrow-up-right-from-square"
                            :isIconButton="true"
                            :title="t('designer.previewForm')"
                            @click="previewForm"
                          />
                        </span>
                      </div>
                      <iframe
                        v-if="previewUrl"
                        :key="previewKey"
                        :src="previewUrl"
                        class="designer-preview-frame"
                        :title="t('designer.preview')"
                      ></iframe>
                    </div>
                    <!-- the Visual tab : what the form is, and its fields as an outline, on the same
                         YAML (saved with Save) -->
                    <div v-else-if="editorTarget && editorView === 'visual'" class="designer-visual">
                      <!-- a subform the user only uses : read only, said as on the YAML tab -->
                      <div v-if="formReadOnly" class="alert alert-secondary py-2 mb-2">
                        <FaIcon icon="lock" class="me-2" />{{ t('designer.subformReadOnly') }}
                      </div>
                      <!-- a copy for another version of AnsibleForms (appVersion) : not checked here -->
                      <div v-if="currentVersionNote" class="alert alert-warning py-2 mb-2" role="alert">
                        <FaIcon icon="triangle-exclamation" class="me-2" />{{ currentVersionNote }}
                      </div>
                      <AppFormVisualEditor
                        :key="'formvisual-' + currentForm"
                        ref="visualEditor"
                        v-model="forms[currentForm]"
                        :readOnly="!(lock && lock.match) || configTemplated || !canDesignForms || formReadOnly"
                        :categoryOptions="visualCategoryOptions"
                        :roleOptions="visualRoleOptions"
                        :otherForms="visualOtherForms"
                        :ownRepository="currentFormRepository"
                      />
                    </div>
                    <div v-else-if="editorTarget" :key="'formeditor-' + currentForm">
                      <!-- a subform the user only uses : read only, said -->
                      <div v-if="formReadOnly" class="alert alert-secondary py-2 mb-2">
                        <FaIcon icon="lock" class="me-2" />{{ t('designer.subformReadOnly') }}
                      </div>
                      <!-- a copy for another version of AnsibleForms (appVersion) : not checked here -->
                      <div v-if="currentVersionNote" class="alert alert-warning py-2 mb-2" role="alert">
                        <FaIcon icon="triangle-exclamation" class="me-2" />{{ currentVersionNote }}
                      </div>
                      <BsInput
                        type="editor"
                        :readonly="!lock?.match || configTemplated || !canDesignForms || formReadOnly"
                        :isFloating="false"
                        v-model="forms[currentForm]"
                        @save="saveForms()"
                        @init="onEditorInit"
                        lang="yaml"
                        :theme="editorTheme"
                        :liveSync="true"
                        :style="editorStyle('100%')"
                      />
                    </div>
                  </template>
                </div>
              </div>
              <div
                v-if="currentTab == 'Forms' || keyTab"
                class="designer-resize"
                @mousedown="!explorerFolded && startResize($event)"
              ></div>
              <!-- folded away : only its < remains, to bring it back -->
              <div v-if="(currentTab == 'Forms' || keyTab) && explorerFolded" class="designer-explorer-folded">
                <span
                  role="button"
                  class="tree-add-btn"
                  :title="t('designer.files.showExplorer')"
                  @click="explorerFolded = false"
                  ><FaIcon icon="chevron-left"
                /></span>
              </div>
              <AppExplorerColumn v-else-if="currentTab == 'Forms'" class="designer-tree">
                <AppFileExplorer
                  :explorer="formsExplorer"
                  :rows="fileTreeFlat"
                  :allCollapsed="allTreeCollapsed"
                  newFolder
                  newFile
                  @toggleAll="formsExplorer.toggleAll(allTreeKeys)"
                  @newFolder="openNewFolder()"
                  @newFile="openNewFile()"
                  @folderMenu="
                    (e, row) => openContextMenu(e, { type: 'folder', name: row.name, path: row.path, root: !!row.root })
                  "
                >
                  <template #folder-actions="{ row: item }">
                    <span class="d-flex gap-2 flex-shrink-0 ms-2">
                      <span
                        role="button"
                        class="tree-add-btn"
                        @click.stop="openNewFileInFolder(item.path)"
                        :title="t('designer.newFile')"
                        ><FaIcon icon="file"
                      /></span>
                      <span
                        v-if="!item.root"
                        role="button"
                        class="tree-del-btn"
                        @click.stop="confirmDeleteFolder(item.path)"
                        :title="t('designer.deleteFolder')"
                        ><FaIcon icon="times"
                      /></span>
                    </span>
                  </template>
                  <!-- a forms file, its forms under it -->
                  <template #row="{ row: item }">
                    <div
                      class="d-flex justify-content-between align-items-center py-1 tree-node"
                      :class="{ 'tree-drop-target': dragFormId && dragFormId !== null }"
                      :style="{ paddingLeft: item.depth * 1.25 + 'rem' }"
                      @click="toggleCollapse(item.key)"
                      @contextmenu="openContextMenu($event, { type: 'file', source: item.source, name: item.name })"
                      @dragover="onDragOver"
                      @drop="onDropOnFile(item.source, $event)"
                      role="button"
                    >
                      <span class="d-flex align-items-center min-w-0">
                        <FaIcon
                          :icon="isCollapsed(item.key) ? 'chevron-right' : 'chevron-down'"
                          class="me-1 flex-shrink-0 tree-chevron"
                          size="xs"
                        />
                        <FaIcon icon="file-code" class="text-secondary me-2 flex-shrink-0" />
                        <span class="fw-semibold text-truncate" :title="item.name || t('designer.baseFile')">{{
                          item.name || t('designer.baseFile')
                        }}</span>
                      </span>
                      <span class="d-flex gap-2 flex-shrink-0 ms-2">
                        <span
                          role="button"
                          class="tree-add-btn"
                          @click.stop="addForm(item.source)"
                          :title="t('designer.addForm')"
                        >
                          <FaIcon icon="plus" />
                        </span>
                        <!-- no delete for the base file : it is not a file on disk -->
                        <span
                          v-if="item.source"
                          role="button"
                          class="tree-del-btn"
                          @click.stop="confirmDeleteFile(item.source)"
                          :title="t('designer.deleteFile')"
                        >
                          <FaIcon icon="times" />
                        </span>
                      </span>
                    </div>
                    <template v-if="!isCollapsed(item.key) || treeFilter">
                      <div
                        v-for="n in formnames(item.source).filter(
                          (f) => !treeFilter || (f.name || '').toLowerCase().includes(treeFilter.toLowerCase()),
                        )"
                        :key="n.id"
                        class="d-flex justify-content-between align-items-center py-1 tree-node tree-form"
                        :class="{
                          'tree-active': isCurrentForm(n.id),
                          'tree-dirty': isFormDirty(n.id),
                          'tree-drop-above': dropTargetId === n.id && dragFormId,
                        }"
                        :style="{ paddingLeft: (item.depth + 1) * 1.25 + 'rem' }"
                        role="button"
                        :draggable="!readOnlyForm(n.id)"
                        @click="selectForm(n.id)"
                        @contextmenu="openContextMenu($event, { type: 'form', id: n.id, name: n.name })"
                        @dragstart="onDragStart(n.id, $event)"
                        @dragend="
                          dragFormId = null;
                          dropTargetId = null;
                        "
                        @dragover="onFormDragOver(n.id, $event)"
                        @drop="onDropOnForm(n.id, $event)"
                        @dragleave="dropTargetId === n.id && (dropTargetId = null)"
                      >
                        <span class="d-flex align-items-center min-w-0">
                          <FaIcon v-if="n.icon" :icon="n.icon" class="me-2 flex-shrink-0" />
                          <span
                            class="text-truncate"
                            :class="{ 'text-body-secondary': notCheckedHere(n.id) }"
                            :title="n.name"
                            >{{ n.name }}</span
                          >
                          <!-- the versions of AnsibleForms this copy is for (appVersion) -->
                          <span
                            v-if="versionOf(n.id)"
                            class="badge text-bg-light border ms-2 flex-shrink-0 af-tree-version"
                            :class="{ 'text-decoration-line-through': notCheckedHere(n.id) }"
                            :title="t('designer.formAppVersion')"
                            >{{ versionOf(n.id) }}</span
                          >
                        </span>
                        <span
                          v-if="!readOnlyForm(n.id)"
                          role="button"
                          class="tree-del-btn flex-shrink-0 ms-2"
                          @click.stop="deleteForm(n.id)"
                        >
                          <FaIcon icon="times" />
                        </span>
                      </div>
                    </template>
                  </template>
                </AppFileExplorer>
              </AppExplorerColumn>
              <!-- the categories' or the constants' files : each file, its entries under it ; the file
                   clicked is the one the editors show (lib/keyFiles.js) -->
              <AppExplorerColumn v-else-if="keyTab" class="designer-tree">
                <AppFileExplorer
                  :explorer="keyExplorers[keyTab]"
                  :key="keyTab"
                  :rows="keyTreeRows(keyTab)"
                  :allCollapsed="keyAllCollapsed(keyTab)"
                  :newFolder="!keyReadOnly"
                  :newFile="!keyReadOnly"
                  @toggleAll="keyExplorers[keyTab].toggleAll(keyCollapseKeys(keyTab))"
                  @newFolder="openKeyNewFile(true)"
                  @newFile="openKeyNewFile(false)"
                >
                  <template #row="{ row }">
                    <div
                      class="d-flex justify-content-between align-items-center py-1 tree-node"
                      :class="{ 'tree-active': !keySplit(keyTab) || keySelected[keyTab] === row.file }"
                      role="button"
                      :style="{ paddingLeft: row.depth * 1.25 + 'rem' }"
                      @click="selectKeyFile(keyTab, row.file)"
                    >
                      <span class="d-flex align-items-center min-w-0">
                        <FaIcon
                          :icon="row.unread ? 'triangle-exclamation' : 'file-code'"
                          :class="row.unread ? 'text-warning' : 'text-secondary'"
                          class="me-2 flex-shrink-0"
                        />
                        <span class="text-truncate" :title="row.file || t('designer.baseFile')">{{
                          row.name || t('designer.baseFile')
                        }}</span>
                      </span>
                      <span
                        v-if="keySplit(keyTab) && row.file && !keyReadOnly"
                        role="button"
                        class="tree-del-btn flex-shrink-0 ms-2"
                        @click.stop="confirmDeleteKeyFile(keyTab, row.file)"
                        :title="t('designer.deleteFile')"
                        ><FaIcon icon="times"
                      /></span>
                    </div>
                  </template>
                </AppFileExplorer>
              </AppExplorerColumn>
            </div>
          </div>
        </template>
      </AppSettings>
      <!-- the user being checked : the title and placeholders where the designer comes -->
      <AppPageSkeleton v-else />
    </main>
  </div>
</template>
<style lang="scss" scoped>
.designer-layout {
  display: grid;
  /* the explorer's width when it opens : EXPLORER_WIDTH.start (config/fileExplorer.js), set
     inline as soon as the forms show it */
  grid-template-columns: 1fr 1rem 30%;
  align-items: start;
}
.designer-layout:not(:has(.designer-tree)) {
  grid-template-columns: 1fr;
}
.designer-editor {
  min-width: 0;
}
/* someone else holds the lock : the switch on and disabled (Bootstrap's faded blue), its label
   (the lock, who holds it) in the normal text colour, as Start designer - Bootstrap fades a
   disabled switch's label too */
/* the admin's Release stands a little apart from whose lock it is : more than the title
   controls' gap, which otherwise zeroes a control's margin (bootstrap-override.scss) */
.af-title-controls > .designer-release {
  /* with the 8px gap, 14px from the lock's label */
  margin-left: 6px !important;
}
.designer-switch-other .form-check-input:disabled ~ .form-check-label {
  opacity: 1;
  cursor: default;
}
.designer-resize {
  cursor: col-resize;
  align-self: stretch;
  // matches the editor column's own top offset, which is the 0.5rem bottom margin
  // of the empty <label> BsInput renders above the ace box - so the handle, the
  // tree and the editor all start on the same line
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
.designer-explorer-folded {
  margin-top: 0.5rem;
  display: flex;
  justify-content: center;
}
.designer-tree {
  // its height is the editor's column (AppExplorerColumn) : the panel scrolls its file list,
  // not itself, the header with its buttons (and the search bar) staying in place
  // see .designer-resize : aligns the panel's top edge with the ace box
  margin-top: 0.5rem;
  // its bottom edge already lines up : the editor's wrapper has no bottom margin here (see
  // the global style block), so the grid row ends where the ace box ends
}
@media (max-width: 991.98px) {
  .designer-layout {
    grid-template-columns: 1fr !important;
  }
  .designer-resize,
  .designer-tree {
    display: none;
  }
}
.icon-section-header {
  display: flex;
  align-items: center;
  padding: 0.5rem 0;
  margin-bottom: 0.25rem;
  user-select: none;
}
.icon-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
  gap: 0.25rem;
}
.icon-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.55rem;
  padding: 0.85rem 0.25rem 0.5rem;
  border-radius: 0.375rem;
  border: 2px solid transparent;
  cursor: pointer;
}
.icon-cell:hover {
  background-color: var(--bs-tertiary-bg);
}
.icon-selected {
  border-color: var(--bs-primary);
  background-color: var(--bs-primary-bg-subtle);
}
.icon-label {
  font-size: 0.85rem;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  color: var(--bs-secondary-color);
}
.tile-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 0.5rem;
}
.tile-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem;
  border-radius: 0.375rem;
  border: 2px solid transparent;
  cursor: pointer;
}
.tile-cell:hover {
  border-color: var(--bs-border-color);
}
.tile-selected {
  border-color: var(--bs-primary);
}
.tile-swatch {
  width: 3.5rem;
  height: 3.5rem;
  border-radius: 0.375rem;
  border: 1px solid var(--bs-border-color);
}
.tile-label {
  font-size: 0.75rem;
  color: var(--bs-secondary-color);
}
.v-enter-from {
  opacity: 0;
  translate: -100px 0;
}

.v-enter-to {
  opacity: 1;
  translate: 0 0;
}

.v-leave-from {
  opacity: 1;
  translate: 0 0;
}

.v-leave-to {
  opacity: 0;
  translate: 100px 0;
}

// a flex item defaults to min-width:auto, which keeps it from shrinking below
// its content : without this the text-truncate inside never gets to ellipsis and
// a long form/file name overflows the tree column (bootstrap has no such utility)
.min-w-0 {
  min-width: 0;
}
.field-editor-table {
  table-layout: fixed;
}
.field-grip {
  cursor: grab;
}
.field-drag-over td {
  border-top: 2px solid var(--bs-primary);
}
.field-values-panel {
  background: var(--bs-tertiary-bg);
  border: 1px solid var(--bs-border-color);
}
.warning-entry {
  border-radius: 0.25rem;
  padding: 0.25rem 0.5rem;
  margin-left: -0.5rem;
}
.warning-entry:hover {
  background-color: var(--bs-tertiary-bg);
}
</style>
<style>
/* The editors fill whatever height the viewport leaves over instead of a
   hard-coded 75vh, so they end at the card and the card ends just short of the
   bottom of the screen. `af-fill-page` (bootstrap-override.scss) already turns
   the chain from this page's wrapper down to the AppSettings card body into a
   flex column; these rules continue it through the designer's own wrappers and
   into BsInput/AceEditor, which is why they live in the global block - a scoped
   rule cannot reach another component's DOM.
   The `:has(.ace_editor)` selector is what keeps it robust: it matches exactly
   the wrappers that lead to the visible editor, so the empty divs the Forms
   v-for renders for every non-selected form claim no space (giving all of them
   flex-grow would split the height between them). */
/* af-fill-page sizes the card body but leaves it a block container (on /logs it
   is just the scroll pane), so its child would not stretch - make it a column
   here, otherwise every flex rule below it is ignored and the editor collapses
   back to its content height. */
.designer-page > main > .section > .container-fluid > .card > .card-body,
.designer-page > main > .section > .container-fluid > .card > .card-body > div,
.designer-page .designer-editor,
.designer-page .designer-editor div:has(.ace_editor),
.designer-page .designer-editor div:has(.designer-preview),
.designer-page .designer-editor div:has(.designer-visual) {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}
/* the grid is a flex item here, and its columns must be full height (default
   `align-items: start` would collapse them back to content height) */
.designer-page .designer-layout {
  flex: 1 1 auto;
  min-height: 0;
  align-items: stretch;
}
/* the playbooks and the vars files : their editor and explorer side by side (AppProjectFiles),
   a grid the rule above would make a column ; its editor's column still fills the height */
/* a file section takes the editor's whole height, so its empty message stands in the card's middle */
.designer-page .designer-editor .designer-files {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.designer-page .designer-editor .designer-files > .af-files {
  display: grid;
}
/* the editor's BsInput wrapper keeps no bottom margin : the card body's own padding is
   the gap under the editor, the same as the card's side padding */
.designer-page .card-body .mb-3:has(.ace_editor) {
  margin-bottom: 0 !important;
}
/* breathing room between the bottom of the card and the bottom of the screen ;
   flexbox subtracts item margins before handing out the free space, so the card
   shrinks by this much rather than overflowing */
.designer-page > main > .section > .container-fluid > .card {
  margin-bottom: 1rem;
}
.ctx-menu {
  position: fixed;
  z-index: 1060;
  min-width: 10rem;
  background: var(--bs-body-bg);
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  box-shadow: 0 0.25rem 0.75rem rgba(0, 0, 0, 0.15);
  padding: 0.25rem 0;
}
.ctx-item {
  padding: 0.35rem 0.75rem;
  cursor: pointer;
  font-size: 0.875rem;
  white-space: nowrap;
}
.ctx-item:hover {
  background-color: var(--bs-tertiary-bg);
}
.ctx-item-disabled {
  opacity: 0.4;
  cursor: default;
  pointer-events: none;
}
.ctx-divider {
  margin: 0.25rem 0;
  border-color: var(--bs-secondary-color);
  opacity: 0.5;
}
.ctx-item-danger {
  color: var(--bs-danger);
}
.ctx-item-danger:hover {
  background-color: var(--bs-danger-bg-subtle);
}
.ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1059;
}
/* the designer toolbar only : keep the pointer events so a disabled button still
   shows its title (why it is disabled). Never widen this beyond .designer-toolbar,
   bootstrap relies on pointer-events:none as the activation guard of .btn.disabled */
.designer-toolbar > .btn:disabled,
.designer-toolbar > .btn.disabled {
  pointer-events: auto;
  cursor: not-allowed;
}

/* a preview : no toolbar over it, so no room for one - the preview and the file explorer
   beside it start where the toolbar does */
.designer-layout-preview .designer-preview,
.designer-layout-preview .designer-tree {
  margin-top: 0;
}
/* the card's tabs : their height, whatever the card under them holds - the page is a column
   that fills the window, and a tall preview squeezed them */
.designer-tabs {
  flex-shrink: 0;
}
/* the visual editors (categories, constants, a form) : as far down as the YAML editor, and
   scrolling inside themselves as it does - the file explorer beside them stays where it is */
.designer-visual {
  margin-top: 0.5rem;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  /* room for a field's focus ring, which a scrolling pane would cut at its edges ; pulled back
     by as much, so the fields stay where they were */
  padding: 0.25rem 0.5rem 0.25rem 0.25rem;
  margin-left: -0.25rem;
}
/* a form's preview : a bar (what it is, refresh, a new window) over the form page in a frame,
   the editor's height ; as far down as the editor and the file explorer beside it */
.designer-preview {
  margin-top: 0.5rem;
  display: flex;
  flex-direction: column;
  /* the card's height, as the YAML editor (the full-height rules above), never less than a
     usable height on a short window */
  flex: 1 1 auto;
  min-height: 20rem;
  border: 1px solid var(--af-field-border);
  border-radius: 0.375rem;
  overflow: hidden;
}
.designer-preview-bar {
  /* one height for every preview's bar : a form's, with its buttons (38px and the padding),
     and the categories', with its text alone */
  min-height: calc(2.375rem + 0.75rem + 1px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem 0.375rem 0.75rem;
  border-bottom: 1px solid var(--af-field-border);
  background: var(--bs-tertiary-bg);
}
.designer-menu-preview {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--bs-body-bg);
}
.designer-preview-frame {
  flex: 1 1 auto;
  width: 100%;
  border: 0;
  background: var(--bs-body-bg);
}
</style>
<route lang="yaml">
meta:
  layout: standard
</route>
