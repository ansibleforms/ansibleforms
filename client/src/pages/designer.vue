<script setup>
import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch, provide } from 'vue';
import { slugOf, slugMatches, findBySlug } from '@/lib/formsPath';
import { DESIGNER_TABS } from '@/config/designerTabs';
import { designerViews } from '@/config/designerViews';
import { explorerColumns } from '@/config/fileExplorer';
import { useSectionCounts, sectionChange } from '@/composables/useSectionCounts';
import { wasHeld, rememberHeld, startAsked } from '@/lib/designerHeld';
import { designerEditorTabs, DESIGNER_EDITORS } from '@/lib/pageSkeleton';
import { pageShape } from '@/lib/pageShape';
import { useExplorerResize } from '@/composables/useExplorerResize';
import Lock from '@/lib/Lock';
import { useAppStore } from '@/stores/app';
import { useLiveEvent } from '@/composables/useLiveEvent';
import Backup from '@/lib/Backup';
import Profile from '@/lib/Profile';
import YAML from 'yaml';
import { toast } from 'vue-sonner';
import { useRoute, useRouter } from 'vue-router';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { usePushTarget } from '@/composables/usePushTarget';
import { useVersions } from '@/composables/useVersions';
import Helpers from '@/lib/Helpers';
import { RTE_KEYS } from '@/lib/eeImageEdit';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { editorStyle } from '@/config/editorStyle';
import { mayOpen } from '@/lib/routePermission';
import { SECTION_USAGE, pushTargetChoices } from '@/lib/pushTarget';
import { useI18n } from 'vue-i18n';
import { useDesignerConfig } from '@/composables/useDesignerConfig';

// the designer was the user's the last time this browser read its lock : drawn so until read
const heldBefore = wasHeld();
// the switch as it stands : the lock read, whether it is mine ; until then, what it was the last
// time, as the page under it (the sections' placeholders, or Designer is not active), from the first frame
const switchOn = computed(() => (lockRead.value ? !!lock.value?.match : heldBefore));
// the sections' placeholders shown (before the lock is read when it was the user's, while it is
// taken, while the configuration is read) : the editor's tabs too, grey (YAML, Visual, Preview)
const sectionPlaceholders = computed(
  () =>
    (!lockRead.value && !lockLoading.value && heldBefore) ||
    lockLoading.value ||
    (!!lock.value?.match && !loaded.value && !loadFailed.value),
);
dayjs.extend(relativeTime);

const { t, locale } = useI18n();
const lockLoading = ref(false);
// the views (config/designerViews.js) : name is the internal key (warnings and the editors switch
// on it), label what the menu shows, description the line under the page title
const tabs = designerViews(t);
// the EE images (AppEeImages) ; their builds are jobs (the Jobs page), their builders Connections > Builders :
// each section its own component, its toolbar its actions
// the credential types (AppCredentialTypes) : a section of the same shape
const RTE_SECTIONS = ['RteImages', 'CredentialTypes'];
const rteSection = ref(null);
// building an EE image (allowRteBuild) : an admin's
// unless a role gives them ; the images themselves follow allowRteDesign
const canBuildRte = computed(() => !!store.profile?.options?.allowRteBuild);
const canDesignRte = computed(() => store.profile?.options?.allowRteDesign !== false);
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
const authenticated = ref(false);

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
// the Push dialog : its state, the repositories' New dialog over it, the clone awaited (usePushTarget)
const {
  pushTarget,
  pushTargetBusy,
  repoDialog,
  repoDialogSettings,
  openPushTarget,
  onPushTarget,
  onPushTargetAll,
  onPushTargetNew,
  onRepoCreated,
} = usePushTarget({ canCreateRepositories });
// the section components of the configuration (AppFormsSection, AppCategoriesSection,
// AppConstantsSection) : their own toolbar actions, the form's preview, their Visual tab
const formsSection = ref(null);
const categoriesSection = ref(null);
const constantsSection = ref(null);
// the one shown
const configSection = computed(() => formsSection.value || categoriesSection.value || constantsSection.value);
// the visual tab's table, for the toolbar's + button
const visualEditor = computed(() => configSection.value?.visualEditor || null);
// where the sections' dialogs go (their Teleport's target, #af-designer-dialogs in the template) :
// beside the designer's own
const dialogsTo = '#af-designer-dialogs';
// the form the address names (/designer/forms/<form>), as the configuration opens on it
const addressedForm = () => addressOf(route.params).form;

// ─── the configuration : the forms, the categories and the constants (useDesignerConfig) ───
const config = useDesignerConfig({
  lock,
  currentTab,
  action,
  nextAction,
  resetAction,
  showWarnings,
  loadLock,
  openPushTarget,
  canCreateRepositories,
  addressedForm,
});
const {
  canSaveForms,
  backupBeforeRestore,
  backupToRestore,
  backups,
  busy,
  busyOrTemplated,
  canDesignForms,
  canRestore,
  categoriesObj,
  collapsedPaths,
  configTemplated,
  currentForm,
  currentFormName,
  editorTarget,
  ensureFormOpened,
  fileTextMessage,
  forms,
  formsForPreview,
  formsObj,
  formsRepos,
  hasUnpushed,
  idmapping,
  isDirty,
  isValid,
  keyTab,
  loadBackups,
  loadConfigMode,
  formReadOnly,
  loadConfigTemplated,
  loadFailed,
  loadForms,
  loadFormsRepos,
  loadRepo,
  loadRepoOptions,
  loadRepository,
  loaded,
  loadingRepos,
  localConfigTab,
  pullAndReload,
  pushLocalConfig,
  pushToRepo,
  reloadConfig,
  repoConfigMode,
  saveForms,
  showLoadModal,
  syncing,
  treeFilter,
  validateSection,
  warnings,
  withReloadConfirm,
} = config;

// ─── each section's count, beside its entry in the left menu, once the designer is started ───
const sectionCounts = useSectionCounts({
  loaded,
  forms: config.forms,
  categories: config.categoriesObj,
  constants: config.constantsObj,
});
// read as the page opens, the designer off too, so they are there at once when it is started ;
// again whenever a section opens (a file made or removed in one shows once another opens)
watch(currentTab, () => sectionCounts.refresh(), { immediate: true });
// a section said its list changed (made, imported, saved, removed) : its count read again at once
watch(sectionChange, (change) => {
  if (change?.section) sectionCounts.refresh(change.section);
});

// a local inventory goes only into a new repository (each IS one inventory) : with the inventories'
// role option and the repositories ; the existing inventories stay open to edit
const canCreateInventories = computed(
  () => canDesignFiles('inventories') && mayOpen('/settings/repositories', store.profile?.options),
);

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
const route = useRoute();
const router = useRouter();
const store = useAppStore();

// the explorer's width of the forms, the categories and the constants (useExplorerResize)
const { treeWidthPct, startResize } = useExplorerResize('.designer-layout');

// ─── the section shown, and its text tools (useSectionTools) ──────────────────
// every section component exposes Format, Diff, Download and Revert the same way (tools) : the
// toolbar calls the shown one's, whatever section it is
const activeSection = computed(() => configSection.value || projectFiles.value || rteSection.value);
const showDiffModal = ref(false);
const diffSaved = ref('');
const diffCurrent = ref('');
/**
 * Diff : what the section has open, as read and as it is now, in the designer's dialog.
 *
 * Args:
 *   texts (object|null): { saved, current } from the section's tools ; null : nothing open.
 */
function showDiff(texts) {
  if (!texts) return;
  diffSaved.value = texts.saved;
  diffCurrent.value = texts.current;
  showDiffModal.value = true;
}

// the icon dialog's folded parts (AppFormsSection's) : kept while the designer is open, whatever
// section is shown in between
const iconSections = ref({ icons: true, style: false, overlay: false });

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
  if (view === 'preview' && currentTab.value === 'Forms') formsSection.value?.refreshPreview();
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
watch(currentForm, async (form) => {
  if (currentTab.value !== 'Forms' || editorView.value === 'yaml') return;
  if (!form) editorView.value = 'yaml';
  else if (editorView.value === 'preview') {
    // its file read first (the Designer reads a file when one of its forms is opened)
    await ensureFormOpened(form);
    if (currentForm.value === form) formsSection.value?.refreshPreview();
  }
});

const lockAge = computed(() => {
  if (lock.value?.lock) {
    return dayjs(lock.value.lock.created).fromNow();
  } else {
    return '';
  }
});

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
    // what the next reload draws before it reads the lock (lib/designerHeld.js)
    rememberHeld(!!lock.value?.match);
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

function isCurrentTab(name) {
  return currentTab.value == name;
}

function selectTab(name) {
  if (projectFiles.value?.dirty && name !== currentTab.value) {
    projectFiles.value.leave(() => selectTab(name));
    return;
  }
  // an execution environment with changes : asked first too (saved, or its changes dropped, it is
  // clean once the question lets the switch go on)
  if (rteSection.value?.dirty && name !== currentTab.value) {
    rteSection.value.leave(() => selectTab(name));
    return;
  }
  currentTab.value = name;
}

// the page title : the open view's name and icon once the designer is started (the lock ours) ;
// before that, or while somebody else holds it, the designer alone, as the header names it (the section, so the title is not Designer ›
// Designer)
// the designer started, or its sections' placeholders showing (it was the user's the last time) :
// the title names the section the address does
const titled = computed(() => !!lock.value?.match || sectionPlaceholders.value);
const pageTitle = computed(() => {
  if (!titled.value) return { title: t('nav.designer'), icon: 'pen-to-square' };
  const tab = tabs.find((x) => x.name === currentTab.value);
  return tab ? { title: tab.label(), icon: tab.icon } : { title: t('nav.designer'), icon: 'pen-to-square' };
});

// once it runs, the title names everything its address does, each step a link : the view, the
// form in the forms view, the editor - Designer › Forms › Approval demo › Preview (the section
// first, AppSettings)
const titleCrumbs = computed(() => {
  if (!titled.value) return [];
  const tab = tabs.find((x) => x.name === currentTab.value);
  if (!tab) return [];
  const formName = currentTab.value === 'Forms' ? currentFormName.value || formAsLeft() : '';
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

/**
 * The form the address names while the sections' placeholders show : its name as the page showed it
 * when it was left (lib/pageShape.js ; the address has its slug).
 *
 * Returns:
 *   string: the name ; empty when not known.
 */
function formAsLeft() {
  if (!sectionPlaceholders.value || !addressOf(route.params).form) return '';
  const crumbs = pageShape(route.path)?.crumbs;
  return crumbs?.length === 4 ? crumbs[2] : '';
}

// the line under the title describes the open view once the designer is started, and
// what the designer is for until then
const tabDescription = computed(() => {
  if (!titled.value) return t('designer.offDescription');
  return tabs.find((tab) => tab.name === currentTab.value)?.description() || '';
});

// the left menu : one entry per view ; until the designer is started (locked) the entries
// are shown greyed out, so it is clear what the designer holds but nothing can be opened
const sidebarSections = computed(() => {
  // started : the lock is ours ; free or somebody else's, the sections are greyed out. Before the
  // lock is read (a reload), as it was the last time here (lib/designerHeld.js) : not greyed when
  // it was the user's, so the menu does not turn grey and back
  const started = !!lock.value?.match || (!lockRead.value && heldBefore);
  return [
    {
      title: '',
      items: sortedTabs.value.map((tab) => ({
        title: tab.label(),
        icon: tab.icon,
        active: started && isCurrentTab(tab.name),
        disabled: !started,
        // its count once the designer is started ; a grey pill while it is read, never a false 0
        badge: started ? sectionCounts.countOf(tab.name) : null,
        badgeLoading: started && !sectionCounts.ready.value,
        action: () => selectTab(tab.name),
      })),
    },
  ];
});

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

function restore() {
  // start from no selection : a leftover pick from a previous open points at a
  // backup that a restore since then may have replaced
  backupToRestore.value = null;
  action.value = 'restore';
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
  // the lock not read yet : the switch shows what it was the last time ; the click is kept and
  // done once the lock is read (watch below), never lost (a click right after the page opens)
  if (!lockRead.value) {
    if (event?.target) event.target.checked = switchOn.value;
    wantedOn.value = wantedOn.value === null ? !switchOn.value : null;
    return;
  }
  const held = !!lock.value?.match;
  if (event?.target) event.target.checked = held;
  if (held) releaseLock();
  else setLock();
}

// the state a click asked for before the lock was read : null when none
const wantedOn = ref(null);
/** The click made before the lock was read, done now that it is : when the lock is not already as
 * asked, nor taken by somebody else (their switch, disabled, shows instead). */
function doWanted() {
  if (!lockRead.value || wantedOn.value === null) return;
  const wanted = wantedOn.value;
  wantedOn.value = null;
  const held = !!lock.value?.match;
  if (wanted === held || (lock.value?.lock && !held)) return;
  if (held) releaseLock();
  else setLock();
}
watch(lockRead, doWanted);
// Start designer clicked on the switch the start-up screen or the page drew before it read the lock
// (AppDesignerOffPage, lib/designerHeld.js) : started once the lock is read
watch(
  startAsked,
  (asked) => {
    if (!asked) return;
    startAsked.value = false;
    wantedOn.value = true;
    doWanted();
  },
  { immediate: true },
);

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

/**
 * The Validate of an execution environment, or of a credential type : its file checked as a whole (valid YAML, runner_execution_environments:
 * only) ; a new one, not in a file yet, its YAML read. The definitions are checked on Save.
 *
 * Args:
 *   r (object): the section (AppEeImages, AppCredentialTypes).
 */
function validateRte(r) {
  if (!r.isFile) return validateYaml(r.getText());
  const problem = fileTextMessage(r.getText(), r.fileKeys || RTE_KEYS);
  if (problem) toast.error(problem);
  else toast.success(t('designer.yamlValid'));
}

async function loadAll() {
  await loadLock();
  await loadForms();
  await loadBackups();
}

// Unsaved work : the designer keeps everything in memory until Save, so leaving
// the page throws it away. Two guards, because they cover different exits (useUnsavedGuard) :
// 1. reload / tab close / external link : only the browser's own prompt can stop that.
// 2. in-app navigation (navbar, sidebar, browser back) and releasing the lock : the app's
//    Unsaved changes dialog (AppUnsavedDialog), as every page that saves : Save and leave,
//    Leave without saving, or Cancel to stay. Save and leave only when the forms can be saved
//    from here (canSaveForms : the lock ours, forms designable, not a ytt template) ; else it
//    says so.
const { ask: askToLeaveForms } = useUnsavedGuard(isDirty, () => saveForms(), {
  canSave: () => canSaveForms.value,
});

// ─── Restore : an earlier version of what is open (useVersions, AppRestoreVersionDialog) ─────
const {
  restoreVersions,
  showRestoreVersion,
  canRestoreVersion,
  openRestoreVersion,
  loadRestoreVersion,
  restoreCurrentText,
  restoreVersion,
} = useVersions({ currentTab, lock, projectFiles, rteSection, FILE_SECTIONS, RTE_SECTIONS, canDesignFiles });

// ─── the toolbar ──────────────────────────────────────────────────────────────
// What the section shown offers : the actions of config/designerActions.js (their icons, titles
// and order are its, the same in every section), each with what it does and when it is off.
const toolbarActions = computed(() => {
  const own = sectionActions();
  // a section not there yet (its component still to mount) : no bar
  if (!own) return [];
  // Format, Diff, Download and Revert : the section's own handlers, each on as it says
  const tools = activeSection.value?.tools || {};
  return [
    ...own,
    { key: 'format', run: () => tools.format?.(), disabled: !tools.canFormat, show: editorView.value === 'yaml' },
    { key: 'diff', run: () => showDiff(tools.diff?.()), disabled: !tools.canDiff },
    { key: 'download', run: () => tools.download?.(), disabled: !tools.canDownload },
    { key: 'revert', run: () => tools.revert?.(), disabled: !tools.canRevert },
  ];
});

/**
 * The actions of the section shown besides its text tools : its own, and the text editor's.
 *
 * Returns:
 *   object[]|null: the actions ; null while the section's component is not there.
 */
function sectionActions() {
  const yaml = editorView.value === 'yaml';
  const visual = editorView.value === 'visual';
  // the text editor's own : undo, redo, cut, copy, paste, find
  const textActions = (off) => [
    { key: 'undo', run: editorUndo, disabled: off, show: yaml },
    { key: 'redo', run: editorRedo, disabled: off, show: yaml },
    { key: 'cut', run: editorCut, disabled: off, show: yaml },
    { key: 'copy', run: editorCopy, disabled: off, show: yaml },
    { key: 'paste', run: editorPaste, disabled: off, show: yaml },
    { key: 'find', run: editorFind, disabled: off, show: yaml },
  ];

  // the EE images, their builds, the builders : their own (each component's actions)
  if (RTE_SECTIONS.includes(currentTab.value)) {
    const r = rteSection.value;
    if (!r) return null;
    const none = r.busy || !r.selected;
    // its own (new, save, push, build, its inserts, reload), and the YAML tab's text actions and
    // validate, as every section with YAML has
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
      ...textActions(none || r.readOnly),
    ];
  }

  // the playbooks, the vars files, the inventories : the file open
  if (FILE_SECTIONS[currentTab.value]) {
    const f = projectFiles.value;
    if (!f) return null;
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
      ...textActions(none),
      // a variable added to the vars file open (its Visual tab) : the same Add as the other sections'
      {
        key: 'add',
        run: () => f.addVar(),
        show: visual && f.canAddVar,
        disabled: f.busy || !(lock.value && lock.value.match),
        title: t('designer.files.addKey'),
      },
      { key: 'reload', run: () => f.reload(), disabled: f.busy },
    ];
  }

  // the categories, the constants and the forms : the configuration
  const tab = currentTab.value;
  const forms = tab === 'Forms';
  const repos = formsRepos.value.length > 0;
  return [
    // the section's own (AppFormsSection, AppCategoriesSection, AppConstantsSection) : a new file,
    // an import, a form's settings and dialogs, a category or a constant added in a dialog
    ...(configSection.value?.actions || []),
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
    // a read-only form : its text is not pasted into nor cut
    ...textActions(busy.value || !editorTarget.value || (forms && formReadOnly.value)),
    // the visual tab : a row added to its outline (a category, a constant, a field)
    {
      key: 'add',
      run: () => visualEditor.value?.add(),
      show: visual,
      disabled: busyOrTemplated.value || !!visualEditor.value?.locked,
      title:
        tab === 'Categories' ? t('designer.addCategory') : forms ? t('designer.addField') : t('designer.addConstant'),
    },
  ];
}

onMounted(async () => {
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
  unmounted.value = true;
  if (lockInterval.value) clearInterval(lockInterval.value);
  themeObserver.disconnect();
});

// what the sections are given (inject 'designer') : the configuration, and the designer's own they use
provide('designer', {
  ...config,
  action,
  activeEditor,
  currentTab,
  dialogsTo,
  editorTheme,
  editorView,
  iconSections,
  lock,
  menuPreview,
  onEditorInit,
  previewCategory,
  resetAction,
  selectForm,
  showView,
  startResize,
});
</script>
<template>
  <AppNav />
  <div class="af-fill-page designer-page">
    <main class="d-flex flex-nowrap af-settings-layout af-with-sidebar">
      <!-- the designer's views (categories, roles, constants, forms) : a left menu like
           the settings pages, listed once the designer is started -->
      <BsSidebar :sections="sidebarSections" storageKey="af_designer_sidebar_collapsed" />
      <!-- the dialogs of the section open (AppFormsSection, AppKeySection ...) : here, as the
           designer's own, each section's through a Teleport -->
      <div id="af-designer-dialogs" style="display: contents"></div>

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

      <!-- Modal - an earlier version of the file or the execution environment open (the shared dialog) -->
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
        <!-- while the sections' placeholders show : the editor's tabs as grey ones, in their place -->
        <template v-if="sectionPlaceholders" #tabs>
          <AppSkeleton
            shape="tabs"
            :count="3"
            :tabs="designerEditorTabs(t, currentTab)"
            :activeTab="Math.max(0, DESIGNER_EDITORS.indexOf(editorView))"
          />
        </template>
        <template v-else-if="lock && lock.match && loaded" #tabs>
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
                <!-- an EE image's : the files it builds from, the Dockerfile first -->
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
          <!-- shown from the start : as it was the last time (lib/designerHeld.js) until the lock is
               read, then as it is ; a click waits for the read -->
          <popper v-if="lock && lock.lock && !lock.match">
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
            v-if="lock && lock.lock && !lock.match && store.isAdmin"
            icon="unlock"
            cssClass="designer-release"
            colorClass="danger"
            @click="forceRelease()"
            >{{ t('designer.release') }}</BsButton
          >
          <div v-else class="form-check form-switch d-inline-flex align-items-center ms-3 mb-0">
            <input class="form-check-input" type="checkbox" :checked="switchOn" @change="onLockToggle" role="button" />
            <label
              class="form-check-label"
              :class="switchOn ? 'text-success' : ''"
              style="margin-left: 0.75rem"
              role="button"
              @click="onLockToggle()"
            >
              <font-awesome-icon :icon="switchOn ? 'lock' : 'unlock'" size="sm" class="me-1" />{{
                switchOn ? t('designer.lockedByMe') : t('designer.startDesigner')
              }}
            </label>
          </div>
        </template>
        <template #default>
          <!-- the lock not read yet : what it was the last time (lib/designerHeld.js) - the user's, the
               sections' placeholders ; else its message, from the first frame. The read corrects it -->
          <AppSkeleton
            v-if="!lockRead && !lockLoading && heldBefore"
            shape="section"
            :count="40"
            toolbar
            :columns="explorerColumns(treeWidthPct)"
          />
          <AppDesignerOff v-else-if="!lockRead && !lockLoading" />
          <!-- the lock being taken (Start designer) : the editor's lines as grey placeholders, filling
               the card (which fills the page) -->
          <AppSkeleton
            v-else-if="lockLoading"
            shape="section"
            :count="40"
            toolbar
            :columns="explorerColumns(treeWidthPct)"
          />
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
          <!-- the configuration read : the section's toolbar, editor and explorer as grey placeholders -->
          <AppSkeleton
            v-else-if="lock && !lock.free && !loaded"
            shape="section"
            :count="40"
            toolbar
            :columns="explorerColumns(treeWidthPct)"
          />
          <AppDesignerOff v-else-if="lock && lock.free" />
          <div v-else>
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
              <!-- the forms, the categories, the constants : a section of their own each (its editor,
                   its explorer, its dialogs) ; the other sections' editors below -->
              <AppFormsSection v-if="currentTab == 'Forms'" ref="formsSection" />
              <AppCategoriesSection v-else-if="currentTab == 'Categories'" ref="categoriesSection" />
              <AppConstantsSection v-else-if="currentTab == 'Constants'" ref="constantsSection" />
              <div v-else class="designer-editor">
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
                <!-- the EE images, their builds and the builders -->
                <div v-else-if="loaded && RTE_SECTIONS.includes(currentTab)" class="designer-files">
                  <!-- the credential types : changed with the forms' role option -->
                  <AppCredentialTypes
                    v-if="currentTab === 'CredentialTypes'"
                    ref="rteSection"
                    :view="editorView"
                    :readOnly="!(lock && lock.match) || !canDesignForms"
                    :theme="editorTheme"
                    :editorStyle="editorStyle('100%')"
                    @init="onEditorInit"
                  />
                  <AppEeImages
                    v-else
                    ref="rteSection"
                    :view="editorView"
                    :readOnly="!(lock && lock.match) || !canDesignRte"
                    :canBuild="canBuildRte"
                    :theme="editorTheme"
                    :editorStyle="editorStyle('100%')"
                    @init="onEditorInit"
                  />
                </div>
              </div>
            </div>
          </div>
        </template>
      </AppSettings>
      <!-- the user being checked : the designer's page while off, all of it, as the start-up screen
           shows it (AppDesignerOffPage) - the page then reads the lock and stays so when off -->
      <AppDesignerOffPage v-else-if="!heldBefore" />
      <AppPageSkeleton v-else />
    </main>
  </div>
</template>
<style lang="scss" scoped>
/* the editor, the line to drag and the explorer, as every section's (styles/_designer.scss) */
@use '@/styles/designer';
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
