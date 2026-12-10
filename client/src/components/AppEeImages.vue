<script setup>
/******************************************************************/
/*                                                                */
/*  The Designer's EE images (server lib/eeImages.js) : the     */
/*  definitions of the repositories used for them, each an entry  */
/*  of a runner_execution_environments: list. An explorer of them on the right, the  */
/*  one open on the left : Visual (its fields), YAML (the whole   */
/*  file holding it, as it is on disk : runner_execution_environments:, every image, */
/*  its comments) and Preview (the Dockerfile a builder is        */
/*  handed, and its files). The file's text is what is edited :   */
/*  the Visual tab reads the image from it and writes it back     */
/*  into its entry, the rest of the file as it is. Save writes    */
/*  the file whole (PUT /api/v2/ee-images/file), Push commits    */
/*  and pushes,                                                   */
/*  Build hands it to a builder (a job : its log on the job page).*/
/*  Import adds definitions of a YAML file, each saved as a new   */
/*  one (as Save writes a new one).                               */
/*  Its toolbar actions are read by the Designer (actions).       */
/*                                                                */
/*  Props                                                         */
/*    view          'visual', 'yaml' or 'preview'                 */
/*    readOnly      nothing can be changed (no lock, or no role   */
/*                  option)                                       */
/*    canBuild      the user may build (allowRteBuild)            */
/*    theme         the editors' theme                            */
/*    editorStyle   the editors' size                             */
/*                                                                */
/******************************************************************/
import { noteSectionChange } from '@/composables/useSectionCounts';
import 'ace-builds/src-noconflict/mode-dockerfile';
import 'ace-builds/src-noconflict/mode-ini';
import 'ace-builds/src-noconflict/mode-text';
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { jobsPath } from '@/lib/jobsPath';
import axios from 'axios';
import YAML from 'yaml';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import { askConfirm } from '@/lib/confirmPrompt';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { DESIGNER_ACTIONS } from '@/config/designerActions';
import { applyRteInsert, rteListIn, rteEntryLine, withImageFields, RTE_KEYS } from '@/lib/eeImageEdit';
import {
  treeRows,
  treeFolders,
  folderPathProblem,
  emptyFolders,
  explorerRoot,
  newItemFolder,
  SECTION_FOLDERS,
} from '@/lib/fileTree';
import { useExplorer } from '@/composables/useExplorer';
import { useExplorerResize } from '@/composables/useExplorerResize';
import { useSectionSave } from '@/composables/useSectionSave';
import { rteDefinitionsFromYaml, pickEntries } from '@/lib/importEntries';
import { useImportPick } from '@/composables/useImportPick';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { useSectionTools } from '@/composables/useSectionTools';
import { useWholeFileYaml } from '@/composables/useWholeFileYaml';
import { leavesDesignerSection } from '@/config/designerTabs';
import { useAppStore } from '@/stores/app';
import { explorerFolded, explorerColumns, openFirstExplorerItem } from '@/config/fileExplorer';

const props = defineProps({
  view: { type: String, default: 'visual' },
  readOnly: { type: Boolean, default: false },
  canBuild: { type: Boolean, default: false },
  theme: { type: String, default: 'chrome' },
  editorStyle: { type: [String, Object], default: '' },
});
const { t } = useI18n();
const router = useRouter();
const store = useAppStore();
const api = '/api/v2/ee-images';
// the save of the file read whole, and the question before entries are taken out (useSectionSave)
const { putHashed, confirmRemovals } = useSectionSave();
// the YAML file an import picks, read (useImportPick)
const { readYamlFile } = useImportPick();

// the versions an image is made of, as the server knows them (lib/eeDockerfile.js versionsOf) :
// the architectures an image is built for : both (one multi-architecture image), or one
const ARCH_CHOICES = ['all', 'amd64', 'arm64'];
// the pythons rte-base may get, the one rte-core brings, and the ansible-core releases with the
// pythons each runs on
const versions = ref({ os: '', pythons: [], defaultPython: '3.15', ansibleCore: {} });

// ===========================================================================
// STATE
// ===========================================================================

const images = ref([]);
const repositories = ref([]);
const registries = ref([]);
const signingKeys = ref([]);
const builders = ref([]);
// the builds (jobs of type build), newest first : the images last built for an older release
const builds = ref([]);
const busy = ref(false);
// the image open : its name as saved (null for a new one), what it was and what it is now
const selected = ref(null);
const isNew = ref(false);
const original = ref('');
const draft = ref(null);
// a new image's repository, when there are several
const newRepository = ref('');
// the folder of the repository a new image's own folder goes in ('' : its root)
const newFolder = ref('');
// a new image's entry as YAML (its YAML tab, until it is saved to a file of its own), and why the
// YAML tab's text does not read when it does not
const yamlText = ref('');
const yamlError = ref('');
// the file holding the image open : where it is ({ repository, file })
const fileAt = ref(null);
// the image's place in the file's runner_execution_environments: list : it stays the one open while its name is
// typed in the YAML
const entryIndex = ref(-1);
// the file's text now (the YAML tab's, the one source of truth : the Visual tab reads the image
// from it and writes it back into it, only the fields changed since it was read), and as read or
// saved with its hash (what its save sends back) : the whole file's YAML (useWholeFileYaml)
const rteFile = useWholeFileYaml({
  // the image open, as its fields give it (imageOf) : a Visual edit is a change from it
  entryOf: (text) => {
    const read = rteListIn(text);
    const entry = read.list?.[entryIndex.value];
    if (!entry || typeof entry !== 'object') return { error: read.error || 'no entry' };
    return { value: imageOf(draftOf(entry)) };
  },
  withEntry: (text, before, now) => withImageFields(text, entryIndex.value, before || {}, now),
  // the text typed in (the YAML tab, a restore, the text saved) : the image open read from it again
  onRead: (text) => {
    if (fileMode.value) readEntry(text, selected.value, entryIndex.value);
  },
});
const { text: fileText, read: fileRead } = rteFile;
// what it builds (the Preview tab)
const preview = ref(null);
const previewError = ref('');
// commits not pushed yet (a save since the last push)
const unpushed = ref(false);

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

/**
 * An image's tag : its registry's, a tag beside the registry (as before) read as it ; app when none.
 *
 * Args:
 *   image (object): the definition.
 *
 * Returns:
 *   string: app (the app's release) or its own tag.
 */
const tagOf = (image) => String(image?.registry?.tag || image?.tag || 'app');

/**
 * An image as its fields are edited : every list there, the texts of the lists as lines.
 *
 * Args:
 *   image (object): the definition.
 *
 * Returns:
 *   object: the draft.
 */
function draftOf(image) {
  return {
    name: image.name || '',
    description: image.description || '',
    // what it is built for : both architectures when none is given
    arch: image.arch || 'all',
    // none given : the default one
    python: String(image.python || versions.value.defaultPython),
    ansible_core: image.ansible_core || '',
    collections: (image.ansible_collections || []).map((c) =>
      typeof c === 'string' ? { name: c, version: '' } : { name: c.name, version: c.version || '' },
    ),
    python_packages: (image.python_packages || []).join('\n'),
    os_packages: (image.os_packages || []).join('\n'),
    // the registry : its name (a Registry's, Connections > Registries) and the image's path in it
    // (a repository of before read as it)
    registry_name: image.registry?.name || '',
    registry_path: image.registry?.path || image.registry?.repository || '',
    // the registry's tag (a tag beside the registry, as before, read as it) : app, or its own
    tag_mode: tagOf(image) === 'app' ? 'app' : 'fixed',
    tag: tagOf(image) === 'app' ? '' : tagOf(image),
    sbom: image.sbom !== false,
    // signed with the credential named (a key: or name: of before read as it)
    sign: !!(image.sign?.credential || image.sign?.key || image.sign?.name),
    sign_credential: image.sign?.credential || image.sign?.key || image.sign?.name || '',
  };
}

/**
 * A draft as the definition the server saves : empty fields left out.
 *
 * Args:
 *   d (object): the draft.
 *
 * Returns:
 *   object: the definition.
 */
function imageOf(d) {
  const image = { name: d.name.trim() };
  if (d.description.trim()) image.description = d.description.trim();
  image.arch = d.arch || 'all';
  image.python = d.python;
  if (d.ansible_core.trim()) image.ansible_core = d.ansible_core.trim();
  const collections = d.collections
    .filter((c) => c.name.trim())
    .map((c) => (c.version.trim() ? { name: c.name.trim(), version: c.version.trim() } : { name: c.name.trim() }));
  if (collections.length) image.ansible_collections = collections;
  const packages = d.python_packages
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (packages.length) image.python_packages = packages;
  const os = d.os_packages
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (os.length) image.os_packages = os;
  // the registry : its name first, the image's path in it, then its tag
  image.registry = {};
  if (d.registry_name) image.registry.name = d.registry_name;
  if (d.registry_path.trim()) image.registry.path = d.registry_path.trim();
  image.registry.tag = d.tag_mode === 'app' ? 'app' : d.tag.trim() || 'app';
  image.sbom = !!d.sbom;
  if (d.sign && d.sign_credential) image.sign = { credential: d.sign_credential };
  return image;
}

const current = computed(() => (draft.value ? imageOf(draft.value) : null));

// ─── the base and its python, and ansible-core : two dropdowns that only offer what runs together ───

/**
 * The release of an ansible-core version (2.22.1 : 2.22).
 *
 * Args:
 *   version (string): the version or the release.
 *
 * Returns:
 *   string: the release ; '' for none.
 */
const releaseOf = (version) => String(version || '').match(/^(\d+\.\d+)/)?.[1] || '';

/**
 * Whether an ansible-core runs on a python : a release the table does not know (a newer one)
 * is let through, as the server does.
 *
 * Args:
 *   version (string): the ansible-core version or release ('' : rte-core's own).
 *   python (string): the python.
 *
 * Returns:
 *   boolean: true when they run together.
 */
function fits(version, python) {
  const pythons = versions.value.ansibleCore[releaseOf(version)];
  return !version || !pythons || pythons.includes(python);
}

// the python the image runs on now
const draftPython = computed(() => draft.value?.python || versions.value.defaultPython);

// the Python dropdown : every python ; it leads, ansible-core follows (baseChoice)
const baseChoices = computed(() => versions.value.pythons.map((p) => ({ value: p, label: `Python ${p}` })));

// the ansible-core dropdown : the releases that run on the python, newest first ; an exact version
// from the file kept as a choice of its own when it runs on it
const coreChoices = computed(() => {
  const releases = Object.keys(versions.value.ansibleCore).sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true }),
  );
  const choices = [];
  const own = draft.value?.ansible_core;
  if (own && !releases.includes(own) && fits(own, draftPython.value))
    choices.push({ value: own, label: `ansible-core ${own}` });
  for (const r of releases) if (fits(r, draftPython.value)) choices.push({ value: r, label: `ansible-core ${r}` });
  return choices;
});

// the ansible-core dropdown's choice : the release (or version) the image installs
const coreChoice = computed({
  get: () => draft.value?.ansible_core || '',
  set: (v) => (draft.value.ansible_core = v),
});

/**
 * The newest ansible-core release that runs on a python.
 *
 * Args:
 *   python (string): the python.
 *
 * Returns:
 *   string: the release ; '' when none does.
 */
function newestFor(python) {
  return (
    Object.keys(versions.value.ansibleCore)
      .filter((r) => versions.value.ansibleCore[r].includes(python))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] || ''
  );
}

// the Python dropdown's choice ; a python its ansible-core does not run on takes the newest
// release that does
const baseChoice = computed({
  get: () => draftPython.value,
  set: (python) => {
    draft.value.python = python;
    if (!draft.value.ansible_core || !fits(draft.value.ansible_core, python))
      draft.value.ansible_core = newestFor(python);
  },
});
// the python and the OS packages : both as tall as the longer list, never taller (one line when empty)
const packageRows = computed(() =>
  Math.max(1, ...['python_packages', 'os_packages'].map((k) => String(draft.value?.[k] || '').split('\n').length)),
);
// the image open is in a file : its text is edited (a new one is not, until it is saved)
const fileMode = computed(() => !!draft.value && !isNew.value && !!fileAt.value);
// changed : the file's text since it was read (a new image : its fields since it was made)
const dirty = computed(() =>
  fileMode.value ? rteFile.dirty.value : !!draft.value && JSON.stringify(current.value) !== original.value,
);
// the images built for the app's release (tag app) whose last good build was for another one
// the banner's list of them, folded until its sentence or caret is clicked
const staleOpen = ref(false);
const stale = computed(() =>
  images.value
    .filter((i) => !i.error && tagOf(i.image) === 'app')
    .filter((i) => {
      const last = builds.value.find((b) => b.image === i.name && b.status === 'success');
      return last && last.appVersion && last.appVersion !== store.version;
    })
    .map((i) => i.name),
);
// the release each of them was built for (its last good build), shown beside its name in the banner
const staleBuiltFor = computed(() =>
  Object.fromEntries(
    stale.value.map((name) => [
      name,
      builds.value.find((b) => b.image === name && b.status === 'success')?.appVersion || '',
    ]),
  ),
);

/**
 * Builds again the images of an older release, one after the other.
 */
async function rebuildStale() {
  busy.value = true;
  try {
    for (const name of stale.value) await axios.post(`${api}/${encodeURIComponent(name)}/build`);
    toast.success(t('designer.rte.rebuildStarted', { count: stale.value.length }, stale.value.length));
    // their builds are jobs : the running jobs, to follow them (as a single Build opens its job)
    router.push(jobsPath('running'));
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

const onlineBuilders = computed(() => builders.value.filter((b) => b.online).length);
// the section's first load done (its images read, the first one open) : until then its placeholders
// (AppSkeleton), never its empty state ; a reload keeps what shows
const firstLoaded = ref(false);
// the folders made with New folder, still without an execution environment : listed in the explorer
// (and offered by the New dialog) until one is saved in them, let go of once one is
const extraFolders = ref([]);
watch(images, (list) => {
  extraFolders.value = emptyFolders(
    extraFolders.value,
    list.map((i) => String(i.file || '')),
  );
});
// the folders folded, and the search
const explorer = useExplorer();
const { collapsed, toggle, allCollapsed, toggleAll, filter, query } = explorer;
// the file of an image in a folder of its own (<folder>/<name>/execution_environment.yaml, or
// rte.yaml before 7.11.0) : that folder is the image, never a folder the images share
const OWN_FILE = /\/(execution_environment|rte)\.yaml$/;

/**
 * The explorer's root row (lib/fileTree.js explorerRoot) : the deepest folder every runtime
 * environment of the repository shares (execution_environments), an image's own folder counted as the image ; the
 * repository itself when they sit at its root. Several repositories have no folder in common :
 * their names, joined.
 */
const root = computed(() => {
  const files = images.value.map((i) => String(i.file || ''));
  const names = [...new Set(images.value.map((i) => i.repository).filter(Boolean))];
  const repository = (names.length ? names : repositories.value).join(', ');
  const items = files.map((f) => (OWN_FILE.test(f) ? f.replace(OWN_FILE, '') : f));
  return explorerRoot(items, { roots: [{ prefix: '', repository, folder: '' }], folders: extraFolders.value });
});

// the explorer's rows, as the forms explorer's : the root, then the folders of the images' files,
// each file - the image itself when it holds one (a folder of the image's name, its own file in
// it), else its images under it -, each level its folders first then its files, by name
// (lib/fileTree.js) ; the search keeps the images it finds, with their file and folders, all open.
// Folders and files fold ; the folders made with New folder are listed too, empty, while nothing
// is searched.
const rows = computed(() => {
  const f = query.value;
  const images = byRepository.value.flatMap((g) => g.list).filter((img) => !f || img.name.toLowerCase().includes(f));
  if (pendingImage.value) images.push(pendingImage.value);
  // the images of each file
  const byFile = new Map();
  for (const img of images) {
    const file = String(img.file || '');
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(img);
  }
  const imageRow = (img, label, depth) => ({
    type: 'image',
    key: `image:${img.repository}/${img.name}`,
    name: img.name,
    label,
    depth,
    img,
  });
  const shape = { collapsed: f ? new Set() : collapsed.value, folders: f ? [] : extraFolders.value, root: root.value };
  return treeRows([...byFile.keys()], shape).flatMap((row) => {
    if (row.type === 'folder') return [row.root ? row : { ...row, title: row.path }];
    const list = byFile.get(row.path);
    // a file of one image (each new image's own file, in its folder) : the file is the image
    if (list.length === 1) return [imageRow(list[0], row.name, row.depth)];
    const under = row.open ? [...list].sort((a, b) => a.name.localeCompare(b.name)) : [];
    return [{ ...row, title: row.path }, ...under.map((img) => imageRow(img, img.name, row.depth + 1))];
  });
});
// the folders and the files under the root, for Collapse all (the root stays open)
const folders = computed(() => rows.value.filter((r) => r.type !== 'image' && !r.root).map((r) => r.key));
const allFolded = computed(() => allCollapsed(folders.value));
// the explorer's width (useExplorerResize, as every section's)
const { treeWidthPct, startResize } = useExplorerResize('.af-files');

// the new image not saved yet (Create, then Save) : listed in the explorer at the file Save writes
// (<folder>/<name>/execution_environment.yaml), marked as changed
const pendingImage = computed(() => {
  if (!isNew.value || !draft.value) return null;
  const name = String(draft.value.name || '').trim() || '…';
  const file = [newFolder.value, name, 'execution_environment.yaml'].filter(Boolean).join('/');
  return { name, repository: newRepository.value, file, pending: true };
});

const byRepository = computed(() => {
  const groups = new Map();
  for (const img of images.value) groups.set(img.repository, [...(groups.get(img.repository) || []), img]);
  // the repositories by name, each one's images by name : the order firstExplorerFile reads
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repository, list]) => ({ repository, list: [...list].sort((a, b) => a.name.localeCompare(b.name)) }));
});

// ===========================================================================
// LOADING
// ===========================================================================

/**
 * Reads the images, the repositories, the registries (Connections > Registries : none for a user
 * without connections access, the dropdown then empty), the signing keys and the builders.
 */
async function load() {
  busy.value = true;
  try {
    const [list, repos, creds, bld, regs] = await Promise.all([
      axios.get(api),
      axios.get(`${api}/repositories`),
      axios.get('/api/v2/credential').catch(() => ({ data: { records: [] } })),
      axios.get(`${api}/builders`).catch(() => ({ data: { records: [] } })),
      axios.get('/api/v2/registry').catch(() => ({ data: { records: [] } })),
    ]);
    versions.value = (await axios.get(`${api}/versions`)).data;
    builds.value = (await axios.get(`${api}/builds`).catch(() => ({ data: { records: [] } }))).data.records || [];
    images.value = list.data.records || [];
    // the designer's menu counts the execution environments : read again now (useSectionCounts)
    noteSectionChange('RteImages');
    repositories.value = repos.data.records || [];
    const all = creds.data.records || creds.data || [];
    // the registries by name, as an execution environment's registry: names one
    registries.value = (regs.data.records || regs.data || []).map((r) => r.name).filter(Boolean);
    signingKeys.value = all.filter((c) => c.credential_type === 'signing_key').map((c) => c.name);
    builders.value = bld.data.records || [];
    if (!newRepository.value) newRepository.value = repositories.value[0] || '';
  } catch (e) {
    toast.error(t('designer.rte.loadFailed', { error: why(e) }));
  } finally {
    busy.value = false;
  }
}

// the one open waits for a build : saved, and changed since its last good build (the server says,
// lib/eeImages.js needsBuild)
const needsBuildNow = computed(
  () =>
    !!selected.value &&
    !isNew.value &&
    !dirty.value &&
    !!images.value.find((i) => i.name === selected.value)?.needsBuild,
);

// a build that ends changes what needs one : the list and the builds read again, once the job
// events of a build calm down (its output sends one per line)
let buildsTimer = null;
useLiveEvent('jobs', () => {
  clearTimeout(buildsTimer);
  buildsTimer = setTimeout(async () => {
    const [list, bld] = await Promise.all([
      axios.get(api).catch(() => null),
      axios.get(`${api}/builds`).catch(() => null),
    ]);
    if (list) images.value = list.data.records || [];
    if (bld) builds.value = bld.data.records || [];
  }, 3000);
});
onBeforeUnmount(() => clearTimeout(buildsTimer));

/**
 * Opens an image (asks first when the one open has changes).
 *
 * Args:
 *   name (string): its name.
 */
async function open(name) {
  const found = images.value.find((i) => i.name === name);
  if (!found) return;
  // another image of the file open : its text stays as it is typed ; another file : the changes
  // asked about first (the app's Unsaved changes dialog, mayLeave)
  const sameFile = fileMode.value && fileAt.value.repository === found.repository && fileAt.value.file === found.file;
  if (!sameFile && !(await mayLeave())) return;
  if (!(sameFile && dirty.value) && !(await readFile(found.repository, found.file))) return;
  selected.value = name;
  isNew.value = false;
  showEntry(name);
}

// ===========================================================================
// THE FILE OPEN : ITS TEXT, AND THE IMAGE READ FROM IT AND WRITTEN BACK INTO IT
// ===========================================================================

/**
 * Reads a file of the images as it is on disk (GET /api/v2/ee-images/file).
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
    rteFile.load(res.data);
    return true;
  } catch (e) {
    toast.error(t('designer.rte.loadFailed', { error: why(e) }));
    return false;
  }
}

/**
 * Puts an image of the file's text in the fields : the one at the place given while it is there
 * (its name typed in the YAML), else the one of that name.
 *
 * Args:
 *   text (string): the file's text.
 *   name (string): the image's name.
 *   index (number): its place in the list (-1 : by its name).
 *
 * Returns:
 *   boolean: false when the text does not read or holds no such image (yamlError says why).
 */
function readEntry(text, name, index = -1) {
  const read = rteListIn(text);
  if (!read.list) {
    yamlError.value = read.error || t('designer.rte.fileList');
    return false;
  }
  let at = index >= 0 && read.list[index] && typeof read.list[index] === 'object' ? index : -1;
  if (at < 0) at = read.list.findIndex((e) => e && typeof e === 'object' && e.name === name);
  if (at < 0) {
    yamlError.value = t('designer.rte.entryGone', { name });
    return false;
  }
  entryIndex.value = at;
  draft.value = draftOf(read.list[at]);
  original.value = JSON.stringify(imageOf(draft.value));
  yamlError.value = '';
  return true;
}

/**
 * Shows an image of the file open : its fields, and the YAML tab's cursor on its entry.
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

// the YAML tab's editor, to put its cursor on the image open
let aceEditor = null;

/**
 * The YAML tab's editor made : the designer's toolbar told, its cursor on the image open.
 *
 * Args:
 *   editor (object): the ace editor.
 */
function onEditorInit(editor) {
  aceEditor = editor;
  emit('init', editor);
  nextTick(goToEntry);
}

/** Puts the YAML tab's cursor on the image open (a file of several images opens on its entry). */
function goToEntry() {
  if (!aceEditor || !fileMode.value || props.view !== 'yaml') return;
  const line = rteEntryLine(fileText.value, entryIndex.value);
  if (!line) return;
  aceEditor.gotoLine(line, 0, false);
  aceEditor.scrollToLine(line - 1, true, false, () => {});
}

/**
 * Writes the fields' image back into its entry of the file's text : only the fields changed since
 * it was read, each set in its place (the entry's other fields, its comments and the rest of the
 * file as they are).
 */
function writeBack() {
  // the text does not read (yamlError says it) : nothing written into it (useWholeFileYaml)
  rteFile.writeEntry(current.value);
}

/**
 * Starts a new image : its fields empty, its file execution_environment.yaml of a folder of its name once saved, in
 * the folder given (a folder row's New file), else the last one made with New folder while it is
 * still there, else the repository's root.
 *
 * Args:
 *   folder (string, optional): the folder its own folder goes in.
 */
async function newImage(folder) {
  if (!(await mayLeave())) return;
  if (!repositories.value.length) {
    toast.error(t('designer.rte.noRepository'));
    return;
  }
  // its name first, in a dialog : the name is its folder's (<folder>/<name>/execution_environment.yaml)
  newName.value = '';
  if (!repositories.value.includes(newRepository.value)) newRepository.value = repositories.value[0] || '';
  // a folder row's own, else the last one made, else the default one (defaultFolder) ; the
  // repository's own row ('') is the default one too, its root picked in the dialog when wanted
  const wanted = folder ? folder : lastFolder.value || defaultFolder.value;
  newFolder.value = folderChoices.value.includes(wanted) ? wanted : defaultFolder.value;
  asking.value = true;
}

// ─── New folder : its path, kept in the explorer until an execution environment is saved in it ───
// the dialog open : { path } ; the last folder made, the New dialog's folder by default
const makingFolder = ref(null);
const lastFolder = ref('');

/**
 * The folders a new image may go in : execution_environments/ (the section's root in its repository,
 * defaultFolder) and the folders under it, those of the images' files (an image's own folder left
 * out : a folder of its name holding its own file) and those made with New folder, by path.
 */
const folderChoices = computed(() => {
  const top = defaultFolder.value;
  const files = images.value.map((i) => String(i.file || ''));
  const own = new Set(files.filter((f) => OWN_FILE.test(f)).map((f) => f.replace(OWN_FILE, '')));
  const found = treeFolders(files).filter((d) => !own.has(d));
  const under = (d) => !top || d === top || d.startsWith(`${top}/`);
  return [...new Set([top, ...found, ...extraFolders.value])].filter(under).sort((a, b) => a.localeCompare(b));
});

/**
 * The folder a new execution environment goes in by default (lib/fileTree.js newItemFolder) : the
 * repository's execution_environments/ (execution_environments/<name>/execution_environment.yaml),
 * also when its others are elsewhere (rte/ before 7.11.0) ; another one can be picked.
 */
const defaultFolder = computed(() => {
  const repository = newRepository.value || repositories.value[0] || '';
  return newItemFolder([], { roots: [{ prefix: '', repository, folder: '' }], convention: SECTION_FOLDERS.rte });
});
// why the folder's path is refused, as it is typed ('' : fine) : every folder listed is taken
const folderProblem = computed(() => {
  if (!makingFolder.value) return '';
  const why = folderPathProblem(
    makingFolder.value.path,
    treeFolders(images.value.map((i) => String(i.file || ''))).concat(extraFolders.value),
  );
  if (why === 'invalid') return t('designer.rte.folderInvalid');
  if (why === 'taken') return t('designer.rte.folderTaken');
  return '';
});

/** New folder : its path asked, in a dialog. */
function startFolder() {
  if (props.readOnly || busy.value) return;
  makingFolder.value = { path: '' };
}

/** Keeps the new folder in the explorer, and as the New dialog's folder from now on. */
function makeFolder() {
  const path = String(makingFolder.value?.path || '')
    .trim()
    .replace(/\/+$/, '');
  if (!path || folderProblem.value) return;
  extraFolders.value = [...new Set([...extraFolders.value, path])];
  lastFolder.value = path;
  makingFolder.value = null;
}

// ─── the New dialog : its name, and its repository when there are several ───
const asking = ref(false);
const newName = ref('');
// a name as the server takes it (lib/eeImages.js NAME), and one no execution environment has
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const newNameError = computed(() => {
  const name = newName.value.trim();
  if (!name) return '';
  if (!NAME.test(name)) return t('designer.rte.nameInvalid');
  if (images.value.some((i) => i.name === name)) return t('designer.rte.nameTaken', { name });
  return '';
});

/**
 * Create : the new execution environment opened with its name, to fill in ; listed in the explorer
 * at once (pendingImage), its file written by Save.
 */
function createImage() {
  const name = newName.value.trim();
  if (!name || newNameError.value) return;
  asking.value = false;
  selected.value = null;
  isNew.value = true;
  draft.value = draftOf({ name });
  draft.value.ansible_core = newestFor(draft.value.python);
  original.value = '';
}

// ===========================================================================
// IMPORT : DEFINITIONS OF A YAML FILE, EACH SAVED AS A NEW ONE
// ===========================================================================

// the file picker (hidden, openImport clicks it), and the import under way : { entries, skipped }
const importInput = ref(null);
const importing = ref(null);

/** Import : the file picker (refused without a repository to save them to). */
function openImport() {
  if (props.readOnly || busy.value) return;
  if (!repositories.value.length) {
    toast.error(t('designer.rte.noRepository'));
    return;
  }
  importInput.value?.click();
}

/**
 * Reads the file picked : its definitions (a runner_execution_environments: list, a list, or one) offered in the
 * shared dialog (AppImportPickDialog), a name an execution environment has unchecked and marked.
 *
 * Args:
 *   event (Event): the file input's change.
 */
async function onImportFile(event) {
  // Step 1 : a YAML file, read (useImportPick)
  const picked = await readYamlFile(event);
  if (!picked) return;
  const { text } = picked;
  // Step 2 : its definitions, each with a name the server takes
  const read = rteDefinitionsFromYaml(text, NAME);
  if (read.error) {
    toast.error(t('designer.importBadYaml'));
    return;
  }
  if (!read.definitions.length) {
    toast.warning(t('designer.imports.noRte'));
    return;
  }
  // Step 3 : offered, into the repository a new one goes to
  const entries = pickEntries(
    read.definitions.map((d) => d.name),
    images.value.map((i) => i.name),
    t('designer.imports.takenBadge'),
  );
  entries.forEach((e, i) => (e.definition = read.definitions[i]));
  if (!repositories.value.includes(newRepository.value)) newRepository.value = repositories.value[0] || '';
  importing.value = { entries, skipped: read.skipped };
}

/**
 * Saves each definition checked as a new one, through the create path Save takes for a new one
 * (POST /api/v2/ee-images), its fields read as the editor reads them ; then opens the first.
 * The names an execution environment has are skipped and said.
 */
async function doImport() {
  const imp = importing.value;
  if (!imp || props.readOnly || busy.value) return;
  const skipped = imp.entries.filter((e) => e.disabled).map((e) => e.name);
  const added = [];
  busy.value = true;
  try {
    for (const e of imp.entries.filter((x) => x.include && !x.disabled)) {
      try {
        const res = await axios.post(api, { image: imageOf(draftOf(e.definition)), repository: newRepository.value });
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
  toast.success(t('designer.imports.rteDone', { count: added.length }, added.length));
  await load();
  await open(added[0]);
}

// ===========================================================================
// THE YAML AND THE PREVIEW
// ===========================================================================

// a new image (no file yet) : the YAML tab shows its entry as the fields make it ; typed in, it
// sets the fields when it reads
watch(
  () => [props.view, current.value],
  () => {
    if (fileMode.value) return;
    if (props.view !== 'yaml' && current.value) {
      yamlText.value = YAML.stringify(current.value);
      yamlError.value = '';
    }
  },
  { immediate: true, deep: true },
);
watch(
  () => props.view,
  (v) => {
    if (v === 'yaml' && current.value && !fileMode.value) yamlText.value = YAML.stringify(current.value);
    if (v === 'preview') refreshPreview();
  },
);
// another image opened (or a new one) : its YAML and its Dockerfile, whatever tab shows - the YAML
// tab open when the section opens on its first image showed nothing until the tabs were switched
watch(
  () => [selected.value, isNew.value],
  () => {
    if (!current.value) return;
    if (!fileMode.value) {
      yamlText.value = YAML.stringify(current.value);
      yamlError.value = '';
    }
    if (props.view === 'preview') refreshPreview();
  },
);
watch(yamlText, (text) => {
  if (props.view !== 'yaml' || !draft.value || fileMode.value) return;
  try {
    const parsed = YAML.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('designer.rte.yamlMap'));
    draft.value = draftOf(parsed);
    yamlError.value = '';
  } catch (e) {
    yamlError.value = e.message;
  }
});

// the fields edited (the Visual tab, a YAML tab dialog) : written back into the file's text
watch(
  current,
  () => {
    if (fileMode.value && !yamlError.value) writeBack();
  },
  { deep: true },
);

// the YAML tab's text : the file's whole, a new image's entry
const yamlModel = computed({
  get: () => (fileMode.value ? fileText.value : yamlText.value),
  set: (v) => {
    if (fileMode.value) fileText.value = v;
    else yamlText.value = v;
  },
});

/** The Files tab's files : the Dockerfile first, then the files it copies, by name. */
const previewFiles = computed(() =>
  preview.value ? { Dockerfile: preview.value.dockerfile, ...(preview.value.files || {}) } : {},
);

// the files folded by their name (all open at first)
const foldedFiles = ref(new Set());

/**
 * Folds or unfolds a file of the Files tab.
 *
 * Args:
 *   name (string): the file's name.
 */
function toggleFile(name) {
  const next = new Set(foldedFiles.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  foldedFiles.value = next;
}

/**
 * The editor language a file is coloured in, by its name.
 *
 * Args:
 *   name (string): the file's name.
 *
 * Returns:
 *   string: an ace mode (dockerfile, ini, yaml or text).
 */
const langOf = (name) =>
  name === 'Dockerfile' ? 'dockerfile' : /\.(cfg|ini)$/.test(name) ? 'ini' : /\.ya?ml$/.test(name) ? 'yaml' : 'text';

/**
 * Makes a file's editor as tall as its text : it never scrolls up and down inside.
 *
 * Args:
 *   editor (object): the ace editor, once made.
 */
function fitContent(editor) {
  editor.setOptions({ minLines: 1, maxLines: Infinity, highlightActiveLine: false });
}

/** What the definition builds now : its Dockerfile and its files, or why it does not build. */
async function refreshPreview() {
  if (!current.value) return;
  try {
    const res = await axios.post(`${api}/preview`, { image: current.value });
    preview.value = res.data;
    previewError.value = '';
  } catch (e) {
    preview.value = null;
    previewError.value = why(e);
  }
}

// ===========================================================================
// THE ACTIONS
// ===========================================================================

/**
 * Saves : the file open whole, as its text is (PUT /api/v2/ee-images/file, the hash it was read
 * with sent back) ; a new image to rte.yaml of a folder of its name (POST /api/v2/ee-images), then
 * opened as its file.
 */
async function save() {
  if (!dirty.value || busy.value) return;
  busy.value = true;
  try {
    if (isNew.value) {
      const res = await axios.post(api, {
        image: current.value,
        repository: newRepository.value,
        folder: newFolder.value || undefined,
      });
      toast.success(t('designer.rte.saved', { name: res.data.name, file: `${res.data.repository}/${res.data.file}` }));
      unpushed.value = true;
      await load();
      if (await readFile(res.data.repository, res.data.file)) {
        selected.value = res.data.name;
        isNew.value = false;
        showEntry(res.data.name);
      }
      return;
    }
    const at = fileAt.value;
    // images taken out of the file : asked first, named
    const namesOf = (text) => (rteListIn(text).list || []).map((e) => String(e?.name ?? '')).filter(Boolean);
    const kept = new Set(namesOf(fileText.value));
    const gone = namesOf(fileRead.value.text).filter((name) => !kept.has(name));
    if (gone.length) {
      busy.value = false;
      const question = t('designer.keyFiles.removeImages', { count: gone.length }, gone.length);
      const yes = await confirmRemovals(gone, question, t('designer.rte.remove'));
      if (!yes) return;
      busy.value = true;
    }
    const sent = fileText.value;
    // changed since it was read (another tab, a pull) : said so (useSectionSave)
    const res = await putHashed(
      `${api}/file`,
      { text: sent, hash: fileRead.value.hash },
      at,
      `${at.repository}/${at.file}`,
    );
    // the text written (the document start marker, ---, given a file without it) : the file's from
    // now on, and the editor's while it still has the text sent, so the file is not seen as changed
    rteFile.applySaved(sent, res.data);
    const name = draft.value?.name || selected.value;
    toast.success(t('designer.rte.saved', { name, file: `${at.repository}/${at.file}` }));
    unpushed.value = true;
    await load();
    // the image open : as it is named now (renamed in the YAML), else the first of its file
    const inFile = images.value.filter((i) => i.repository === at.repository && i.file === at.file);
    const next = inFile.find((i) => i.name === name) || inFile[0];
    if (!next || res.data.removed) {
      selected.value = null;
      draft.value = null;
      fileAt.value = null;
      // the one open is gone from its file : the first one instead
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
 * Removes an image from its file, once asked : the one open, or the one the explorer's X is on.
 *
 * Args:
 *   name (string): the image (the one open when not given).
 */
async function remove(name = selected.value) {
  if (!name || busy.value) return;
  // an image of the file open while it has changes : they are saved first (its file changes)
  const found = images.value.find((i) => i.name === name);
  if (
    dirty.value &&
    fileMode.value &&
    found?.repository === fileAt.value.repository &&
    found?.file === fileAt.value.file
  ) {
    toast.warning(t('designer.syncSaveFirst'));
    return;
  }
  if (!(await askConfirm(t('designer.rte.removeAsk', { name }), { title: t('designer.rte.remove'), icon: 'trash' })))
    return;
  busy.value = true;
  try {
    await axios.delete(`${api}/${encodeURIComponent(name)}`);
    toast.success(t('designer.rte.removed', { name }));
    unpushed.value = true;
    if (name === selected.value) {
      selected.value = null;
      draft.value = null;
      fileAt.value = null;
      original.value = '';
    }
    await load();
    // the file open lost an image : read again
    if (fileMode.value && found?.repository === fileAt.value.repository && found?.file === fileAt.value.file) {
      if (await readFile(fileAt.value.repository, fileAt.value.file)) showEntry(selected.value);
    }
    // the one open deleted : the first one instead
    if (!draft.value) await openFirst();
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/** Commits and pushes the images' repositories. */
async function push() {
  busy.value = true;
  try {
    const res = await axios.post(`${api}/push`);
    toast.success(t('designer.rte.pushed', { repository: res.data.repository }));
    unpushed.value = false;
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/** Builds the image on a builder : the build's job opens on the Jobs page. */
async function build() {
  if (!selected.value || dirty.value || busy.value) return;
  busy.value = true;
  try {
    const res = await axios.post(`${api}/${encodeURIComponent(selected.value)}/build`);
    toast.success(t('designer.rte.buildStarted', { ref: res.data.ref, builder: res.data.builder }));
    router.push({ path: '/jobs', query: { id: res.data.jobId } });
  } catch (e) {
    toast.error(why(e));
  } finally {
    busy.value = false;
  }
}

/** The image as it was saved. */
function revert() {
  if (isNew.value) {
    draft.value = null;
    isNew.value = false;
    return;
  }
  // the file's text as it was read, the image open read from it again
  if (!fileMode.value) return;
  rteFile.revert();
  readEntry(fileText.value, selected.value, entryIndex.value);
}

// ─── leaving with changes ─────────────────────────────────────────────────────
// another file, a new execution environment, another page, or another section of the designer :
// asked first in the app's Unsaved changes dialog, as every section and every page that saves
// (useUnsavedGuard) : Save and leave while the lock is held (not read only) and the YAML reads,
// Leave without saving (the changes dropped : revert), or Cancel to stay. An address (Back,
// Forward, a link) asks through the router, whose guard waits for the answer : the address and the
// history stay as they were on Cancel ; its YAML, Visual and Preview tabs show the same runtime
// environment, no question between them (leavesDesignerSection). Closing or reloading the tab
// asks in the browser's own words.
const { ask: askToLeaveImage } = useUnsavedGuard(dirty, () => save(), {
  canSave: () => !props.readOnly && !yamlError.value,
  discard: revert,
  asksOnUpdate: leavesDesignerSection,
});

/**
 * Asks before a step that closes the execution environment open with changes ; without changes it
 * goes on at once.
 *
 * Returns:
 *   Promise<boolean>: true to go on (saved, or left without saving : the changes dropped), false
 *     to stay.
 */
async function mayLeave() {
  if (!dirty.value) return true;
  // left without saving : the changes dropped (discard), so the step finds it clean
  return askToLeaveImage();
}

/**
 * Runs a step that closes the execution environment open (another section or tab of the designer) :
 * at once without changes, after the question with.
 *
 * Args:
 *   go (function): what to do once agreed.
 */
async function leave(go) {
  if (await mayLeave()) go();
}

// the toolbar's actions (config/designerActions.js), as the Designer shows them
const actions = computed(() => [
  { key: 'newFile', run: newImage, disabled: busy.value || props.readOnly, title: t('designer.rte.new') },
  { key: 'import', run: openImport, disabled: busy.value || props.readOnly },
  { key: 'save', run: save, disabled: !dirty.value || busy.value || props.readOnly || !!yamlError.value },
  {
    key: 'push',
    run: push,
    disabled: dirty.value || busy.value || props.readOnly || !unpushed.value,
    color: unpushed.value && !dirty.value ? 'orange' : undefined,
  },
  {
    key: 'build',
    run: build,
    disabled: !selected.value || dirty.value || busy.value || !props.canBuild || !onlineBuilders.value,
    title: !onlineBuilders.value ? t('designer.rte.noBuilder') : undefined,
    // orange while its definition changed since its last good build (or it never built), as Save
    // and Push while something waits for them
    color: needsBuildNow.value ? 'orange' : undefined,
  },
  // the YAML tab : a part of the image set or added in a dialog, its text written again
  ...[
    'rteArch',
    'rtePython',
    'rteCore',
    'rteCollection',
    'rtePythonPackages',
    'rteOsPackages',
    'rteRegistry',
    'rteSigning',
  ].map((key) => ({
    key,
    run: () => openInsert(key),
    show: props.view === 'yaml',
    disabled: !draft.value || busy.value || props.readOnly,
  })),
  { key: 'reload', run: load, disabled: busy.value },
]);

// ─── the text tools : Format, Diff, Download and Revert, as every section gives them ───
// its name (a new one's as typed), '' with none open
const openName = computed(() => (draft.value ? selected.value || draft.value.name || 'new' : ''));
/**
 * The execution environment open as it was saved, as YAML : its file's text as read, a new one's
 * entry as it was made (nothing for a new one).
 *
 * Returns:
 *   string: the text.
 */
const savedText = () =>
  fileMode.value ? fileRead.value?.text || '' : original.value ? YAML.stringify(JSON.parse(original.value)) : '';
// the designer's toolbar calls them (useSectionTools) ; Format lays out the file's YAML, as in
// the other sections
const tools = useSectionTools({
  getText: () => yamlModel.value,
  setText: (text) => (yamlModel.value = text),
  diffTexts: () => (openName.value ? { saved: savedText(), current: yamlModel.value || '' } : null),
  downloadFile: () => (openName.value ? { text: yamlModel.value, name: `${openName.value}.yaml` } : null),
  // Revert on a new one, never saved : it goes, and the first one opens (leaving for another one
  // reverts through the guard, which then opens that one)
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
// THE YAML TAB'S DIALOGS : A PART OF THE IMAGE SET OR ADDED, AS A FORM'S ICON OR ROLES
// ===========================================================================

// the dialog open (its action's key), and what it holds
const insert = ref(null);
const ins = ref({});

/**
 * Opens a YAML tab dialog, its fields as the image has them ; refused while the YAML does not read.
 *
 * Args:
 *   key (string): the action (rteArch, rtePython, rteCore, rteCollection, rtePythonPackages, rteOsPackages,
 *     rteRegistry, rteSigning).
 */
function openInsert(key) {
  if (yamlError.value) {
    toast.warning(t('designer.rte.fixYamlFirst', { error: yamlError.value }));
    return;
  }
  const d = draft.value;
  ins.value = {
    arch: d.arch,
    python: d.python,
    core: d.ansible_core || newestFor(d.python),
    name: '',
    version: '',
    packages: '',
    path: d.registry_path,
    registry: d.registry_name,
    signing: d.sign_credential,
  };
  insert.value = key;
}

// the ansible-core releases that run on the dialog's python (the Python dialog keeps ansible-core
// when it runs on it, else takes the newest that does)
const insertCores = computed(() =>
  Object.keys(versions.value.ansibleCore)
    .filter((r) => fits(r, draftPython.value))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
);

/** Applies the dialog to the image (lib/eeImageEdit.js), and writes its YAML again. */
function applyInsert() {
  const why = applyRteInsert(draft.value, insert.value, ins.value, { fits, newestFor });
  if (why) {
    toast.warning(t(`designer.rte.${why}`));
    return;
  }
  // a new image : its entry written again (a file's text is written by writeBack)
  if (!fileMode.value) {
    yamlText.value = YAML.stringify(current.value);
    yamlError.value = '';
  }
  insert.value = null;
}

const addCollection = () => draft.value.collections.push({ name: '', version: '' });
const removeCollection = (i) => draft.value.collections.splice(i, 1);

// ===========================================================================
// RESTORE : AN EARLIER VERSION OF ITS DEFINITION (AppRestoreVersionDialog, from the designer)
// ===========================================================================

/**
 * A definition's YAML in the shape the YAML tab gives it : an earlier version compared with the
 * one open line by line, both written the same way.
 *
 * Args:
 *   text (string): the definition's YAML (an entry of a runner_execution_environments: list).
 *
 * Returns:
 *   string: its YAML as the editor writes it (the text as it is when it is no map).
 */
function shapeText(text) {
  try {
    const parsed = YAML.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;
    return YAML.stringify(imageOf(draftOf(parsed)));
  } catch {
    return text;
  }
}

/**
 * Puts an earlier version of the definition open in the editor, unsaved : its fields and its
 * YAML, its name kept (the version is the entry of that name).
 *
 * Args:
 *   text (string): the definition's YAML.
 *
 * Raises:
 *   Error: the text is no map of a definition's fields.
 */
function restoreText(text) {
  const parsed = YAML.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('designer.rte.yamlMap'));
  // a whole file (its entry not in that version) : the file's text
  if (fileMode.value && RTE_KEYS.some((k) => k in parsed)) {
    fileText.value = text;
    return;
  }
  draft.value = draftOf({ ...parsed, name: draft.value?.name || parsed.name });
  if (!fileMode.value) {
    yamlText.value = YAML.stringify(current.value);
    yamlError.value = '';
  }
}

/**
 * Loads the images and opens the first the explorer lists, as every Designer section opens on
 * its first item (config/fileExplorer.js openFirstExplorerItem).
 */
async function loadAndOpen() {
  await load();
  await openFirst();
  firstLoaded.value = true;
}

/**
 * Opens the first execution environment the explorer lists, when none is open : the section never
 * shows an empty editor while it has some (on its load, and after the one open is gone).
 */
async function openFirst() {
  await openFirstExplorerItem({
    isOpen: () => !!draft.value,
    paths: images.value.map((i) => `${i.repository}/${i.name}`),
    open: (path) => open(path.slice(path.indexOf('/') + 1)),
  });
}

onMounted(loadAndOpen);
// the designer's toolbar : the YAML tab's text actions, Validate, Diff and Download on the image open
const emit = defineEmits(['init']);
defineExpose({
  actions,
  dirty,
  leave,
  load,
  busy,
  readOnly: computed(() => props.readOnly),
  // its name (a new one's as typed), '' with none open
  selected: openName,
  // the YAML tab's text : the file's whole (a new image : its entry), and whether it is a file's
  getText: () => yamlModel.value,
  isFile: fileMode,
  // the image open as its entry, as an earlier version of it is compared (Restore)
  entryText: () => (current.value ? YAML.stringify(current.value) : ''),
  // its name as saved ('' for a new one, not saved yet) : the one whose versions Restore lists
  savedName: computed(() => (draft.value && !isNew.value ? selected.value || '' : '')),
  // a save pushed since (its history in git changes then)
  unpushed,
  shapeText,
  restoreText,
  // as it was saved, as YAML (a new one : nothing)
  savedText,
  // Format, Diff, Download and Revert (useSectionTools)
  tools,
});
</script>

<template>
  <!-- the images built for an older release of the app : rebuilt from here ; looking as
       far from the toolbar above (less, its buttons' gaps widen it) as from the editor under it ;
       on the Files tab (no toolbar), where the toolbar starts -->
  <div
    v-if="stale.length"
    class="alert alert-warning"
    role="button"
    :aria-expanded="staleOpen"
    :style="{ margin: view === 'preview' ? '0 0 0.6875rem' : '0.5rem 0 0.6875rem' }"
    @click="staleOpen = !staleOpen"
  >
    <div class="d-flex align-items-center gap-2">
      <FaIcon icon="triangle-exclamation" />
      <!-- the sentence and its caret : a click anywhere on the bar (but its button) shows or
           hides which environments they are -->
      <span class="me-auto af-stale-toggle"
        ><FaIcon icon="caret-right" class="me-2" :class="{ 'fa-rotate-90': staleOpen }" />{{
          t('designer.rte.staleImages', { count: stale.length, version: store.version }, stale.length)
        }}</span
      >
      <!-- no builder online : why it is disabled, on hover (a disabled button takes no hover, its
           wrapper does) ; a click on it never folds the bar -->
      <span :title="!onlineBuilders ? t('designer.rte.noBuilder') : undefined" @click.stop>
        <BsButton
          icon="hammer"
          colorClass="orange"
          cssClass="af-stale-rebuild"
          :disabled="busy || !canBuild || !onlineBuilders"
          @click="rebuildStale"
          >{{ t('designer.rte.rebuild') }}</BsButton
        >
      </span>
    </div>
    <ul v-if="staleOpen" class="mb-0 mt-2" style="padding-left: 4.5rem">
      <li v-for="name in stale" :key="name">{{ name }} (v{{ staleBuiltFor[name] }})</li>
    </ul>
  </div>
  <!-- its first load : its editor and its explorer as grey placeholders (AppSkeleton), never its
       empty state -->
  <AppSkeleton v-if="!firstLoaded" shape="section" :count="40" :columns="explorerColumns(treeWidthPct)" />
  <!-- the editor and, on its right, the explorer, as the other sections' (AppProjectFiles) -->
  <div v-else class="af-files" :style="{ gridTemplateColumns: explorerColumns(treeWidthPct) }">
    <div class="af-files-editor">
      <AppDesignerEmpty
        v-if="!draft"
        icon="cubes"
        :title="t('designer.noFiles')"
        :text="t('designer.files.noFiles', { button: t('designer.rte.new') })"
      />
      <!-- Files : the Dockerfile a builder is handed and the files it copies -->
      <div v-else-if="view === 'preview'" class="af-rte-preview af-files-visual">
        <div v-if="previewError" class="alert alert-warning">{{ previewError }}</div>
        <template v-else-if="preview">
          <!-- each file coloured as its language, read-only and as tall as its text, the Dockerfile
               first ; its name folds it -->
          <div v-for="(text, name) in previewFiles" :key="name" class="af-rte-file-block">
            <button
              type="button"
              class="btn btn-link p-0 text-reset text-decoration-none fw-semibold text-start mb-1 af-rte-file-name"
              :aria-expanded="!foldedFiles.has(name)"
              @click="toggleFile(name)"
            >
              <FaIcon :icon="foldedFiles.has(name) ? 'caret-right' : 'caret-down'" fixedwidth class="me-1" />{{ name }}
            </button>
            <AceEditor
              v-if="!foldedFiles.has(name)"
              :modelValue="text"
              :lang="langOf(name)"
              readonly
              class="af-rte-file"
              style="width: 100%; font-size: 1rem"
              @init="fitContent"
            />
          </div>
        </template>
      </div>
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
      <!-- Visual : its fields -->
      <form v-else class="af-rte-form af-files-visual" @submit.prevent="save">
        <fieldset :disabled="readOnly">
          <div class="row g-3">
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-name"
                >{{ t('designer.rte.name') }}<span class="text-danger ms-1">*</span></label
              >
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="font" /></span>
                <input id="rte-name" v-model="draft.name" class="form-control" placeholder="rte-vmware" />
              </div>
              <div class="form-text">{{ t('designer.rte.nameHelp') }}</div>
            </div>
            <div class="col-12">
              <label class="form-label fw-bold" for="rte-desc">{{ t('designer.rte.description') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="info-circle" /></span>
                <input id="rte-desc" v-model="draft.description" class="form-control" />
              </div>
            </div>
            <!-- what it is built on : its python, then ansible-core (the operating system is always
                 rte-base's, so it is not asked) -->
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-base">Python<span class="text-danger ms-1">*</span></label>
              <!-- the python, which the image gets from scratch on rte-base (uv) -->
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="fab,python" /></span>
                <select id="rte-base" v-model="baseChoice" class="form-select">
                  <option v-for="c in baseChoices" :key="c.value" :value="c.value">
                    {{ c.label }}
                  </option>
                </select>
              </div>
              <div class="form-text">{{ t('designer.rte.pythonHelp') }}</div>
            </div>
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-core"
                >ansible-core<span class="text-danger ms-1">*</span></label
              >
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="fac,ansible" /></span>
                <select id="rte-core" v-model="coreChoice" class="form-select">
                  <option v-for="c in coreChoices" :key="c.value" :value="c.value">
                    {{ c.label }}
                  </option>
                </select>
              </div>
              <div class="form-text">
                {{ t('designer.rte.coreHelp', { python: draftPython }) }}
              </div>
            </div>
            <!-- its python and OS packages, the same height side by side -->
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-pip">{{ t('designer.rte.pythonPackages') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="cubes" /></span>
                <textarea
                  id="rte-pip"
                  v-model="draft.python_packages"
                  class="form-control font-monospace"
                  :rows="packageRows"
                  placeholder="pyvmomi==8.0.3.0.1"
                ></textarea>
              </div>
              <div class="form-text">{{ t('designer.rte.pythonPackagesHelp') }}</div>
            </div>
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-os">{{ t('designer.rte.osPackages') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="boxes-stacked" /></span>
                <textarea
                  id="rte-os"
                  v-model="draft.os_packages"
                  class="form-control font-monospace"
                  :rows="packageRows"
                  placeholder="sshpass"
                ></textarea>
              </div>
              <div class="form-text">{{ t('designer.rte.osPackagesHelp') }}</div>
            </div>
            <!-- what it is built for : one architecture, or one image for both (a line of its own, the
                 packages filling the one before) -->
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-arch"
                >{{ t('designer.rte.arch') }}<span class="text-danger ms-1">*</span></label
              >
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="server" /></span>
                <select id="rte-arch" v-model="draft.arch" class="form-select">
                  <option v-for="a in ARCH_CHOICES" :key="a" :value="a">{{ t(`designer.rte.arch_${a}`) }}</option>
                </select>
              </div>
              <div class="form-text">{{ t('designer.rte.archHelp') }}</div>
            </div>
            <!-- the image it is built on, the same for every one : rte-base of the app's release -->
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-base-image"
                >{{ t('designer.rte.baseImage') }}<span class="text-danger ms-1">*</span></label
              >
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="layer-group" /></span>
                <input
                  id="rte-base-image"
                  :value="versions.baseImage || '-'"
                  class="form-control bg-body-secondary"
                  readonly
                />
              </div>
              <div class="form-text">{{ t('designer.rte.baseImageHelp') }}</div>
            </div>
            <!-- its collections -->
            <div class="col-12">
              <label class="form-label fw-bold d-block">{{ t('designer.rte.collections') }}</label>
              <!-- none yet : said, the button under it as every add button -->
              <div v-if="!draft.collections.length" class="text-body-secondary fst-italic mb-2">
                {{ t('designer.rte.noCollections') }}
              </div>
              <div v-for="(c, i) in draft.collections" :key="i" class="d-flex gap-2 mb-2">
                <div class="input-group">
                  <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="box-open" /></span>
                  <input v-model="c.name" class="form-control" placeholder="community.vmware" />
                </div>
                <div class="input-group af-rte-version">
                  <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="tag" /></span>
                  <input
                    v-model="c.version"
                    class="form-control af-rte-version"
                    :placeholder="t('designer.rte.latestVersion')"
                  />
                </div>
                <BsButton icon="trash" :title="t('designer.rte.removeCollection')" @click="removeCollection(i)" />
              </div>
              <BsButton icon="plus" @click="addCollection">{{ t('designer.rte.addCollection') }}</BsButton>
              <div class="form-text">{{ t('designer.rte.collectionsHelp') }}</div>
            </div>
            <!-- where it is pushed -->
            <!-- the registry it is pushed to, then the image's path in it -->
            <div class="col-md-6">
              <label class="form-label fw-bold" for="rte-reg"
                >{{ t('designer.rte.registry') }}<span class="text-danger ms-1">*</span></label
              >
              <AppCredentialSelect
                id="rte-reg"
                v-model="draft.registry_name"
                :options="registries"
                section="registries"
                :emptyText="t('designer.rte.noRegistries')"
                icon="warehouse"
                :newLabel="t('designer.rte.newRegistry')"
                :disabled="readOnly"
                @created="load"
              />
            </div>
            <!-- its path : only in a registry, so only once one is chosen -->
            <div v-if="draft.registry_name" class="col-md-6">
              <label class="form-label fw-bold" for="rte-path">{{ t('designer.rte.registryPath') }}</label>
              <div class="input-group">
                <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="route" /></span>
                <input
                  id="rte-path"
                  v-model="draft.registry_path"
                  class="form-control"
                  :placeholder="'af/' + (draft.name || 'rte-vmware')"
                />
              </div>
            </div>
            <div class="col-md-6">
              <label class="form-label fw-bold"
                >{{ t('designer.rte.tag') }}<span class="text-danger ms-1">*</span></label
              >
              <div class="form-check">
                <input id="rte-tag-app" v-model="draft.tag_mode" class="form-check-input" type="radio" value="app" />
                <label class="form-check-label" for="rte-tag-app"
                  >{{ t('designer.rte.tagApp') }}
                  <span class="text-body-secondary small">{{ t('designer.rte.tagAppHint') }}</span></label
                >
              </div>
              <div class="form-check d-flex align-items-center gap-2">
                <input
                  id="rte-tag-fixed"
                  v-model="draft.tag_mode"
                  class="form-check-input"
                  type="radio"
                  value="fixed"
                />
                <label class="form-check-label" for="rte-tag-fixed">{{ t('designer.rte.tagFixed') }}</label>
                <input
                  v-if="draft.tag_mode === 'fixed'"
                  v-model="draft.tag"
                  class="form-control form-control-sm af-rte-version"
                  placeholder="stable"
                />
              </div>
            </div>
            <div class="col-md-6">
              <!-- what the build adds : its SBOM, its signature -->
              <div class="form-label fw-bold">{{ t('designer.rte.options') }}</div>
              <div class="form-check">
                <input id="rte-sbom" v-model="draft.sbom" class="form-check-input" type="checkbox" />
                <label class="form-check-label" for="rte-sbom"
                  >SBOM <span class="text-body-secondary small">{{ t('designer.rte.sbomHint') }}</span></label
                >
              </div>
              <div class="form-check">
                <input id="rte-sign" v-model="draft.sign" class="form-check-input" type="checkbox" />
                <label class="form-check-label" for="rte-sign"
                  >{{ t('designer.rte.sign') }}
                  <span class="text-body-secondary small">{{ t('designer.rte.signHint') }}</span></label
                >
              </div>
              <template v-if="draft.sign">
                <AppCredentialSelect
                  class="mt-2"
                  v-model="draft.sign_credential"
                  :options="signingKeys"
                  type="signing_key"
                  icon="signature"
                  :newLabel="t('designer.rte.newSigningKey')"
                  :noneLabel="t('designer.rte.none')"
                  :disabled="readOnly"
                  @created="load"
                />
              </template>
            </div>
          </div>
        </fieldset>
      </form>
    </div>
    <!-- the line between the editor and the explorer : dragged, it sets the explorer's width ; the
         explorer folded away, its chevron (AppExplorerHandle) -->
    <AppExplorerHandle @resize="startResize" />
    <!-- the images, in the folders of their files -->
    <AppExplorerColumn v-if="!explorerFolded" class="af-files-tree">
      <AppFileExplorer
        :explorer="explorer"
        :rows="rows"
        :allCollapsed="allFolded"
        :collapseAll="folders.length > 0"
        even
        :indent="0.25"
        :newFolder="!readOnly"
        :newFile="!readOnly"
        @toggleAll="toggleAll(folders)"
        @newFolder="startFolder()"
        @newFile="newImage()"
      >
        <!-- a folder (not an image's own), the root too : a new execution environment in it -->
        <template #folder-actions="{ row: item }">
          <span
            v-if="!readOnly && (item.root || folderChoices.includes(item.path))"
            class="d-flex gap-2 flex-shrink-0 ms-2"
          >
            <span role="button" class="tree-add-btn" @click.stop="newImage(item.path)" :title="t('designer.newFile')"
              ><FaIcon icon="file"
            /></span>
          </span>
        </template>
        <template #row="{ row: item }">
          <!-- a file : its images under it -->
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
          <!-- an image : its file in the tooltip, or why it is not valid -->
          <div
            v-else
            class="d-flex justify-content-between align-items-center py-1 tree-node tree-file"
            :class="{
              'tree-active': item.img.pending || (item.name === selected && !isNew),
              'tree-dirty': item.img.pending || (item.name === selected && dirty),
            }"
            role="button"
            :style="{ paddingLeft: item.depth * 1.25 + 1 + 'rem' }"
            @click="item.img.pending || open(item.name)"
          >
            <span class="d-flex align-items-center min-w-0">
              <!-- the file it is (its own file), or one image among others of its file -->
              <FaIcon
                :icon="item.img.error ? 'triangle-exclamation' : item.label !== item.name ? 'file-code' : 'cube'"
                :class="item.img.error ? 'text-warning' : 'text-secondary'"
                class="me-2 flex-shrink-0"
              />
              <span class="text-truncate" :title="item.img.error || item.img.file">{{ item.label }}</span>
            </span>
            <span v-if="!readOnly" class="d-flex gap-2 flex-shrink-0 ms-2">
              <span
                role="button"
                class="tree-del-btn"
                @click.stop="item.img.pending ? revert() : remove(item.name)"
                :title="t('designer.rte.remove')"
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
    <!-- New : its name first (its folder's), and its repository when there are several -->
    <BsModal v-if="asking" size="md" icon="plus" @close="asking = false">
      <template #title>{{ t('designer.rte.new') }}</template>
      <template #default>
        <label class="form-label fw-bold" for="rte-new-name"
          >{{ t('designer.rte.name') }}<span class="text-danger ms-1">*</span></label
        >
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="font" /></span>
          <input
            id="rte-new-name"
            v-model="newName"
            class="form-control"
            :class="{ 'is-invalid': newNameError }"
            placeholder="rte-vmware"
            autofocus
            @keydown.enter.prevent="createImage()"
          />
        </div>
        <div v-if="newNameError" class="invalid-feedback d-block">{{ newNameError }}</div>
        <div v-else class="form-text">{{ t('designer.rte.nameHelp') }}</div>
        <template v-if="folderChoices.length > 1">
          <label class="form-label fw-bold mt-3" for="rte-new-folder">{{ t('designer.rte.folder') }}</label>
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="folder" /></span>
            <select id="rte-new-folder" v-model="newFolder" class="form-select">
              <option v-for="f in folderChoices" :key="f" :value="f">{{ f }}</option>
            </select>
          </div>
          <div class="form-text">{{ t('designer.rte.folderHelp') }}</div>
        </template>
        <template v-if="repositories.length > 1">
          <label class="form-label fw-bold mt-3" for="rte-new-repo"
            >{{ t('designer.rte.repository') }}<span class="text-danger ms-1">*</span></label
          >
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="code-branch" /></span>
            <select id="rte-new-repo" v-model="newRepository" class="form-select">
              <option v-for="r in repositories" :key="r" :value="r">{{ r }}</option>
            </select>
          </div>
        </template>
      </template>
      <template #footer>
        <BsButton icon="check" :disabled="!newName.trim() || !!newNameError" @click="createImage()">{{
          t('common.create')
        }}</BsButton>
      </template>
    </BsModal>
    <!-- New folder : its path, checked as it is typed -->
    <!-- a new folder : its path, checked as typed (AppNameDialog) -->
    <AppNameDialog
      v-if="makingFolder"
      v-model="makingFolder.path"
      :title="t('designer.newFolder')"
      icon="folder"
      :label="t('designer.files.path')"
      placeholder="teams/infra"
      :help="t('designer.files.folderHelp')"
      :problem="folderProblem"
      buttonIcon="folder"
      :buttonText="t('designer.files.create')"
      :disabled="!makingFolder.path.trim() || !!folderProblem"
      @create="makeFolder()"
      @close="makingFolder = null"
    />
    <!-- Import : the definitions of a YAML file, into a repository when there are several -->
    <input ref="importInput" type="file" accept=".yaml,.yml,text/yaml" class="d-none" @change="onImportFile" />
    <AppImportPickDialog
      v-if="importing"
      :title="t('designer.imports.rteTitle')"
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
    <!-- the YAML tab's dialogs : a part of the image set or added -->
    <BsModal v-if="insert" size="md" :icon="DESIGNER_ACTIONS[insert].icon" @close="insert = null">
      <template #title>{{ t(DESIGNER_ACTIONS[insert].title) }}</template>
      <template #default>
        <template v-if="insert === 'rteArch'">
          <label class="form-label fw-bold" for="ins-arch">{{ t('designer.rte.arch') }}</label>
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="server" /></span>
            <select id="ins-arch" v-model="ins.arch" class="form-select">
              <option v-for="a in ARCH_CHOICES" :key="a" :value="a">{{ t(`designer.rte.arch_${a}`) }}</option>
            </select>
          </div>
          <div class="form-text">{{ t('designer.rte.archHelp') }}</div>
        </template>
        <template v-else-if="insert === 'rtePython'">
          <label class="form-label fw-bold" for="ins-python">Python</label>
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="fab,python" /></span>
            <select id="ins-python" v-model="ins.python" class="form-select">
              <option v-for="c in baseChoices" :key="c.value" :value="c.value">{{ c.label }}</option>
            </select>
          </div>
          <div class="form-text">{{ t('designer.rte.pythonHelp') }}</div>
        </template>
        <template v-else-if="insert === 'rteCore'">
          <label class="form-label fw-bold" for="ins-core">ansible-core</label>
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="fac,ansible" /></span>
            <select id="ins-core" v-model="ins.core" class="form-select">
              <option v-for="r in insertCores" :key="r" :value="r">ansible-core {{ r }}</option>
            </select>
          </div>
          <div class="form-text">{{ t('designer.rte.coreHelp', { python: draftPython }) }}</div>
        </template>
        <template v-else-if="insert === 'rteCollection'">
          <label class="form-label fw-bold" for="ins-col">{{ t('designer.rte.collections') }}</label>
          <div class="d-flex gap-2">
            <div class="input-group">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="box-open" /></span>
              <input id="ins-col" v-model="ins.name" class="form-control" placeholder="community.vmware" />
            </div>
            <div class="input-group af-rte-version">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="tag" /></span>
              <input
                v-model="ins.version"
                class="form-control af-rte-version"
                :placeholder="t('designer.rte.latestVersion')"
              />
            </div>
          </div>
        </template>
        <template v-else-if="insert === 'rtePythonPackages' || insert === 'rteOsPackages'">
          <label class="form-label fw-bold" for="ins-pkg">{{
            t(insert === 'rtePythonPackages' ? 'designer.rte.pythonPackages' : 'designer.rte.osPackages')
          }}</label>
          <div class="input-group">
            <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="cubes" /></span>
            <textarea
              id="ins-pkg"
              v-model="ins.packages"
              class="form-control font-monospace"
              rows="4"
              :placeholder="insert === 'rtePythonPackages' ? 'pyvmomi==8.0.3.0.1' : 'sshpass'"
            ></textarea>
          </div>
          <div class="form-text">
            {{ t(insert === 'rtePythonPackages' ? 'designer.rte.pythonPackagesHelp' : 'designer.rte.osPackagesHelp') }}
          </div>
        </template>
        <!-- the registry : its name (a Registry of Connections > Registries, which holds its
             address and names its login), then the image's path in it -->
        <template v-else-if="insert === 'rteRegistry'">
          <label class="form-label fw-bold" for="ins-reg">{{ t('designer.rte.registry') }}</label>
          <AppCredentialSelect
            id="ins-reg"
            v-model="ins.registry"
            class="mb-3"
            :options="registries"
            section="registries"
            :emptyText="t('designer.rte.noRegistries')"
            icon="warehouse"
            :newLabel="t('designer.rte.newRegistry')"
            @created="load"
          />
          <!-- its path : only in a registry, so only once one is chosen -->
          <template v-if="ins.registry">
            <label class="form-label fw-bold" for="ins-path">{{ t('designer.rte.registryPath') }}</label>
            <div class="input-group">
              <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="route" /></span>
              <input
                id="ins-path"
                v-model="ins.path"
                class="form-control"
                :placeholder="'af/' + (draft.name || 'rte-vmware')"
              />
            </div>
          </template>
        </template>
        <template v-else-if="insert === 'rteSigning'">
          <label class="form-label fw-bold" for="ins-sign">{{ t('designer.rte.sign') }}</label>
          <AppCredentialSelect
            id="ins-sign"
            v-model="ins.signing"
            :options="signingKeys"
            type="signing_key"
            icon="signature"
            :newLabel="t('designer.rte.newSigningKey')"
            :noneLabel="t('designer.rte.none')"
            @created="load"
          />
          <div class="form-text">{{ t('designer.rte.signingHelp') }}</div>
        </template>
      </template>
      <template #footer>
        <BsButton icon="check" @click="applyInsert()">{{ t('common.apply') }}</BsButton>
      </template>
    </BsModal>
  </div>
</template>

<style lang="scss" scoped>
/* the editor and, on its right, the explorer, as every section's (styles/_designer.scss) */
@use '@/styles/designer';
/* a collection's version, a fixed tag : a short field beside another */
.af-rte-version {
  max-width: 10rem;
}
/* the Files tab : its first file's name right at the top, as the YAML tab's editor */
.af-rte-preview {
  margin-top: 0;
  padding-top: 0;
}
/* the Dockerfile and the files it copies : each as tall as its text, one under the other. The
   designer makes every block holding an editor a flex item that fills the page (designer.vue,
   div:has(.ace_editor)), which would squeeze them into the card's height : not these. */
.af-rte-file-block {
  display: block !important;
  flex: none !important;
  margin-bottom: 1rem !important;
}
.af-rte-file-block > div {
  display: block !important;
  flex: none !important;
}
/* the stale banner's Rebuild : in the bar's colours, not the app's blue, its text, icon and
   border the bar's own text colour ; a tinted background while it can be clicked, a
   deeper orange on hover, a faint orange while it waits for a builder */
.af-stale-rebuild {
  --bs-btn-color: var(--bs-warning-text-emphasis);
  --bs-btn-border-color: var(--bs-warning-text-emphasis);
  --bs-btn-bg: color-mix(in srgb, var(--af-approve) 5%, transparent);
  --bs-btn-hover-color: var(--bs-warning-text-emphasis);
  --bs-btn-hover-border-color: var(--bs-warning-text-emphasis);
  --bs-btn-hover-bg: color-mix(in srgb, var(--af-approve) 18%, transparent);
  --bs-btn-active-color: var(--bs-warning-text-emphasis);
  --bs-btn-active-border-color: var(--bs-warning-text-emphasis);
  --bs-btn-active-bg: color-mix(in srgb, var(--af-approve) 20%, transparent);
  --bs-btn-disabled-color: color-mix(in srgb, var(--bs-warning-text-emphasis) 40%, transparent);
  --bs-btn-disabled-border-color: color-mix(in srgb, var(--bs-warning-text-emphasis) 30%, transparent);
  --bs-btn-disabled-bg: transparent;
  --bs-btn-disabled-opacity: 1;
}
/* the stale banner : its caret turning as the list opens */
.af-stale-toggle :deep(svg) {
  transition: transform 0.15s;
}
</style>
