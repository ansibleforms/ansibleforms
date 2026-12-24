<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's Forms section : the forms files in an explorer */
/*  on the right (each file its forms under it : dragged, renamed,*/
/*  moved, duplicated, deleted from its menu), the form open in   */
/*  its YAML, its Visual tab or its Preview, and its own dialogs : */
/*  its icon, its tile, its image, its categories, its roles, a   */
/*  constant inserted, forms imported from a YAML file.           */
/*                                                                */
/******************************************************************/
import { ref, onMounted, computed, inject } from 'vue';
import { explorerFolded } from '@/config/fileExplorer';
import YAML from 'yaml';
import { yamlText, setDocValue, setDocValueIfChanged, hoistSeqComment, parseDocOrNull } from '@/lib/yamlBlock';
import { toast } from 'vue-sonner';
import BaseUrl from '@/lib/BaseUrl';
import { availableIcons } from '@/config/icons';
import { editorStyle } from '@/config/editorStyle';
import { categoryPaths } from '@/config/categories';
import { formPath } from '@/lib/formsPath';
import { EVERYONE_ROLES } from '@/composables/useRoleSupport';
import { treeRows, treeFolders, explorerRoot, newItemFolder, SECTION_FOLDERS } from '@/lib/fileTree';
import { useI18n } from 'vue-i18n';
import { useImportPick } from '@/composables/useImportPick';
import { useSectionTools, downloadText } from '@/composables/useSectionTools';

const { t } = useI18n();
// the YAML file an import picks, read (useImportPick)
const { readYamlFile } = useImportPick();
// what the designer gives its sections (pages/designer.vue, useDesignerConfig)
const {
  action,
  activeEditor,
  baselineRaw,
  busy,
  busyOrTemplated,
  canDesignForms,
  categoriesObj,
  collapsedPaths,
  configTemplated,
  constantsObj,
  currentForm,
  currentFormName,
  currentFormRepository,
  currentTab,
  dialogsTo,
  editorTarget,
  editorTheme,
  editorView,
  files,
  folders,
  formMeta,
  formOrderMap,
  formReadOnly,
  isFormTemplated,
  formnames,
  forms,
  formsExplorer,
  formsFolders,
  formsObj,
  iconSections,
  idmapping,
  versionOf,
  notCheckedHere,
  currentVersionNote,
  isCollapsed,
  isFormDirty,
  loaded,
  lock,
  onEditorInit,
  parseConstantsYaml,
  resetAction,
  rolesObj,
  saveForms,
  selectDefaultForm,
  selectForm,
  showView,
  startResize,
  textChangesOn,
  textToolsOn,
  toggleCollapse,
  treeFilter,
  ensureFormsRead,
} = inject('designer');

/**
 * Reads the forms files given whole before a change to them (the Designer reads a file when one of
 * its forms is opened) : a save sends the files read, so a change to a file not read would be lost.
 *
 * Args:
 *   sources (Array<string|null|undefined>): the files (a form's source).
 *   ids (string[]): forms, whose files are read too.
 *
 * Returns:
 *   Promise<void>: settles once read.
 */
async function readFirst(sources = [], ids = []) {
  const wanted = new Set(sources.filter((x) => x != null));
  const inFiles = Object.keys(forms.value).filter((id) => wanted.has(formMeta.value[id]?.source));
  await ensureFormsRead([...ids, ...inFiles]);
}

// the Add constant dialog (AppAddConstantDialog), from Insert constant
const showAddConstant = ref(false);

/** Opens the Add constant dialog. */
function openAddConstant() {
  showAddConstant.value = true;
}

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
  const opts = files.value.filter((f) => f && !fileTemplated(f)).map((f) => ({ value: f, label: f }));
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
  // the YAML file picked, read (useImportPick)
  const picked = await readYamlFile(event);
  if (!picked) return;
  const { text } = picked;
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
  importFileName.value = importFileNameFrom(picked.name);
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

async function doImport() {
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
  if (refusedTemplate(target)) return;
  await readFirst([target]);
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

function isCurrentForm(id) {
  return currentForm.value == id;
}
// ─── read-only forms ────────────────────────────────────────────────────────────
// a subform a form of the user's uses, none of their roles in its own (the role option
// designAllForms off) : shown, never deleted nor moved - the server keeps it as stored, so the
// designer would say saved while it is back on the next load ; and a form of a file that is a ytt
// template, which the server refuses to change
const readOnlyForm = (id) => !!formMeta.value[id]?.readOnly || isFormTemplated(id);
// whether a file is a ytt template : no form goes into it either
const fileTemplated = (source) =>
  Object.keys(forms.value).some((id) => formMeta.value[id]?.source === source && isFormTemplated(id));
// why a form, or a file, is read only (its text's key)
const readOnlyNote = (templated) => (templated ? 'designer.formTemplated' : 'designer.subformReadOnly');
// a file holding one : not renamed, moved nor deleted (its read-only form would stay behind)
const fileHoldsReadOnly = (source) =>
  Object.keys(forms.value).some((id) => formMeta.value[id]?.source === source && readOnlyForm(id));
// a folder holding such a file : not deleted
const folderHoldsReadOnly = (folder) =>
  files.value.some((s) => s && s.startsWith(folder + '/') && fileHoldsReadOnly(s));
const folderTemplated = (folder) => files.value.some((s) => s && s.startsWith(folder + '/') && fileTemplated(s));

/**
 * Refuses a change to a read-only form (or a file or folder holding one), said in a toast.
 *
 * Args:
 *   held (boolean): whether the target is or holds a read-only form.
 *   templated (boolean): whether it is, or holds, a ytt template.
 *
 * Returns:
 *   boolean: true when it is refused.
 */
function refusedReadOnly(held, templated) {
  if (held) toast.warning(t(readOnlyNote(templated)));
  return held;
}

/**
 * Refuses a form put into a file that is a ytt template (added, moved, imported, or a file renamed
 * to it), said in a toast.
 *
 * Args:
 *   source (string|undefined): the file.
 *
 * Returns:
 *   boolean: true when it is refused.
 */
function refusedTemplate(source) {
  return refusedReadOnly(fileTemplated(source), true);
}

function deleteForm(id) {
  if (refusedReadOnly(readOnlyForm(id), isFormTemplated(id))) return;
  selectForm(id);
  action.value = 'delete';
}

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
const dropTargetId = ref(null);

function onDragStart(id, event) {
  // a read-only form stays in its file
  if (readOnlyForm(id)) {
    event.preventDefault();
    return;
  }
  dragFormId.value = id;
  event.dataTransfer.effectAllowed = 'move';
}

async function onDropOnFile(targetSource, event) {
  event.preventDefault();
  const id = dragFormId.value;
  if (!id || !(id in forms.value) || refusedTemplate(targetSource)) return;
  await readFirst([targetSource], [id]);
  if (!forms.value[id]) return;
  if (formMeta.value[id]?.source === targetSource) return;
  if (!formMeta.value[id]) formMeta.value[id] = {};
  formMeta.value[id].source = targetSource;
  dragFormId.value = null;
  dropTargetId.value = null;
}

async function onDropOnForm(targetId, event) {
  event.preventDefault();
  event.stopPropagation();
  const dragId = dragFormId.value;
  dropTargetId.value = null;
  if (!dragId || dragId === targetId) {
    dragFormId.value = null;
    return;
  }
  await readFirst([], [dragId, targetId]);
  const dragMap = idmapping.value.find((x) => x.id === dragId);
  const targetMap = idmapping.value.find((x) => x.id === targetId);
  if (!dragMap || !targetMap) {
    dragFormId.value = null;
    return;
  }
  if (dragMap.source !== targetMap.source) {
    if (refusedTemplate(targetMap.source)) {
      dragFormId.value = null;
      return;
    }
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
  if (!source || refusedReadOnly(fileHoldsReadOnly(source), fileTemplated(source))) return;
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

async function doRenameFile() {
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
  if (refusedTemplate(newName)) return;
  await readFirst([renameSource.value]);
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
  while (`form_${idx}` in forms.value) idx++;
  return `form_${idx}`;
}

async function ctxDuplicateForm() {
  const srcId = ctxMenu.value.target.id;
  closeContextMenu();
  // the copy goes into the same file
  if (refusedReadOnly(isFormTemplated(srcId), true)) return;
  await readFirst([], [srcId]);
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
async function ctxDuplicateFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  if (busyOrTemplated.value) {
    toast.warning(t('designer.readOnly'));
    return;
  }
  // the base file is not a file on disk (see confirmDeleteFile) : there is
  // nothing to copy it to
  if (!source) return;
  await readFirst([source]);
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
  const id = ctxMenu.value.target.id;
  if (refusedReadOnly(readOnlyForm(id), isFormTemplated(id))) {
    closeContextMenu();
    return;
  }
  moveFormId.value = id;
  const currentSource = idmapping.value.find((x) => x.id === moveFormId.value)?.source;
  moveTarget.value = files.value.find((f) => f !== currentSource && !fileTemplated(f)) || '';
  closeContextMenu();
  showMoveModal.value = true;
}

function ctxAddFormToFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  addForm(source);
}

async function ctxDownloadFile() {
  const source = ctxMenu.value.target.source;
  closeContextMenu();
  await readFirst([source]);
  const formIds = Object.keys(forms.value).filter((id) => formMeta.value[id]?.source === source);
  const content = formIds.map((id) => forms.value[id]).join('\n---\n');
  downloadText(content, source || 'forms.yaml');
}

const fileToDelete = ref(null);

function confirmDeleteFile(source) {
  // the base file is not a file on disk (the forms without a `source` live in
  // the main config) : there is nothing to delete, so don't open a modal whose
  // Delete button would do nothing
  if (!source || refusedReadOnly(fileHoldsReadOnly(source), fileTemplated(source))) return;
  fileToDelete.value = source;
  action.value = 'deleteFile';
}

async function doDeleteFile() {
  const source = fileToDelete.value;
  // never leave the modal open on a Delete that can't do anything
  if (!source) {
    action.value = null;
    return;
  }
  // read first : a save then names the file, emptied, and removes it
  await readFirst([source]);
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
  if (!source || refusedReadOnly(fileHoldsReadOnly(source), fileTemplated(source))) return;
  moveFileSource.value = source;
  const currentFolder = source.includes('/') ? source.substring(0, source.lastIndexOf('/')) : '';
  moveFileTarget.value = folders.value.find((f) => f !== currentFolder) || '';
  showMoveFileModal.value = true;
}

async function doMoveFileToFolder() {
  const source = moveFileSource.value;
  if (source == null) return;
  const fileName = source.includes('/') ? source.substring(source.lastIndexOf('/') + 1) : source;
  const newSource = moveFileTarget.value ? `${moveFileTarget.value}/${fileName}` : fileName;
  if (newSource === source) {
    showMoveFileModal.value = false;
    return;
  }
  if (refusedTemplate(newSource)) return;
  await readFirst([source]);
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
  if (!sources.length || refusedReadOnly(folderHoldsReadOnly(folder), folderTemplated(folder))) return;
  fileToDelete.value = folder;
  action.value = 'deleteFolder';
}

async function doDeleteFolder() {
  const folder = fileToDelete.value;
  if (!folder) return;
  const sources = files.value.filter((s) => s && s.startsWith(folder + '/'));
  await readFirst(sources);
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

async function doMoveToFile() {
  showMoveModal.value = false;
  await readFirst([moveTarget.value], [moveFormId.value]);
  if (!moveFormId.value || !forms.value[moveFormId.value]) return;
  if (!formMeta.value[moveFormId.value]) formMeta.value[moveFormId.value] = {};
  if (moveTarget.value) formMeta.value[moveFormId.value].source = moveTarget.value;
  else delete formMeta.value[moveFormId.value].source;
}

const moveFileOptions = computed(() => {
  if (!moveFormId.value) return [];
  const currentSource = idmapping.value.find((x) => x.id === moveFormId.value)?.source;
  // never into a ytt template
  const targets = files.value.filter((f) => f !== currentSource && !fileTemplated(f));
  return targets.map((f) => ({ value: f, label: f || t('designer.baseFile') }));
});

function addForm(file) {
  if (refusedTemplate(file)) return false;
  // add a new form to the forms list
  // check if the form "New Form" already exists

  if (idmapping.value.find((x) => x.name == 'New Form')) {
    toast.error(t('designer.newFormExists'));
    return false;
  }

  let idx = Object.keys(forms.value).length;
  while (`form_${idx}` in forms.value) idx++;
  const id = `form_${idx}`;
  formMeta.value[id] = { source: file };
  forms.value[id] = YAML.stringify({ ...formTemplate });
  currentForm.value = id;
  collapsedPaths.value.delete(`file:${file || '__base__'}`);
  return true;
}

async function doDeleteForm() {
  // delete the form by id from forms list. Keyed on the id, not on the name : a
  // form whose yaml doesn't parse has no name of its own (currentFormName falls
  // back to the internal id) and deleting it is exactly what is wanted then.
  // Its file read first : a save sends the files read.
  if (currentForm.value) await readFirst([], [currentForm.value]);
  if (currentForm.value) {
    delete forms.value[currentForm.value];
    delete formMeta.value[currentForm.value];
    // select default form
    selectDefaultForm();
  }
  action.value = null;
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

/**
 * Makes the forms file the New file dialog names (AppNewFileDialog : a YAML file's name), with a
 * new form in it, and closes the dialog.
 *
 * Args:
 *   name (string): the file, trimmed.
 */
function addFile(name) {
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

// ─── the toolbar ──────────────────────────────────────────────────────────────
// a new forms file, forms imported from a YAML file, and a form's own : its settings and fields
// (the Visual tab), its icon, its tile, its image, its categories, its roles, a constant inserted
const actions = computed(() => {
  const noForm = busyOrTemplated.value || !currentForm.value;
  const formOnly = noForm || currentFormIsSubform.value || formReadOnly.value;
  const formWords = (key) => (currentFormIsSubform.value ? t('designer.notForSubforms') : t(key));
  return [
    { key: 'newFile', run: openNewFile, disabled: busyOrTemplated.value },
    { key: 'import', run: openImport, disabled: busyOrTemplated.value },
    { key: 'formSettings', run: () => showView('visual'), disabled: noForm },
    { key: 'icon', run: openIconPicker, disabled: formOnly, title: formWords('designer.chooseIcon') },
    { key: 'tileColor', run: openTilePicker, disabled: formOnly, title: formWords('designer.chooseBackground') },
    { key: 'image', run: openImagePicker, disabled: formOnly, title: formWords('designer.chooseImage') },
    { key: 'categories', run: openCatPicker, disabled: formOnly, title: formWords('designer.assignCategories') },
    { key: 'roles', run: openRolePicker, disabled: formOnly, title: formWords('designer.assignRoles') },
    {
      key: 'insertConstant',
      run: openInsertConstant,
      disabled: busy.value || !editorTarget.value || formReadOnly.value,
    },
    { key: 'fieldProperties', run: () => showView('visual'), disabled: noForm },
  ];
});

// opened on the Preview tab (an address naming it) : the form rendered at once
onMounted(() => {
  if (editorView.value === 'preview') refreshPreview();
});

// ─── the text tools : Format, Diff, Download and Revert, as every section gives them ───
// the form open : its YAML laid out, compared with the form as read, saved as its file (by the
// file's name), put back as read ; the designer's toolbar calls them (useSectionTools)
const tools = useSectionTools({
  getText: () => (currentForm.value ? forms.value[currentForm.value] : undefined),
  setText: (text) => {
    if (currentForm.value) forms.value[currentForm.value] = text;
  },
  diffTexts: () =>
    currentForm.value
      ? { saved: baselineRaw.value.forms[currentForm.value] || '', current: forms.value[currentForm.value] || '' }
      : null,
  downloadFile: () =>
    currentForm.value
      ? {
          text: forms.value[currentForm.value] || '',
          name: idmapping.value.find((x) => x.id === currentForm.value)?.source || 'form.yaml',
        }
      : null,
  revert: () => {
    if (currentForm.value && baselineRaw.value.forms[currentForm.value] !== undefined)
      forms.value[currentForm.value] = baselineRaw.value.forms[currentForm.value];
  },
  canFormat: () => textToolsOn.value && !formReadOnly.value,
  canDiff: () => textChangesOn.value,
  canDownload: () => textToolsOn.value,
  canRevert: () => textChangesOn.value,
});

defineExpose({ actions, refreshPreview, tools, visualEditor });
</script>
<template>
  <div class="designer-editor">
    <!-- the file picker of the import : hidden, openImport() clicks it -->
    <input ref="importInput" type="file" accept=".yaml,.yml,text/yaml" class="d-none" @change="onImportFile" />
    <div v-if="currentTab == 'Forms'">
      <template v-if="loaded">
        <!-- nothing selected (or the selection was just deleted) : the
             pane would be blank, so say what to do with it -->
        <!-- the form opened is in a file being read (the Designer reads a file when it is opened) -->
        <div v-if="!editorTarget && currentForm && forms[currentForm] === null" class="p-4 text-body-secondary">
          <FaIcon icon="spinner" spin class="me-2" />{{ t('common.loading') }}
        </div>
        <AppDesignerEmpty
          v-else-if="!editorTarget"
          icon="pen-to-square"
          :title="t('designer.noFiles')"
          :text="t('designer.files.noFiles', { button: t('designer.newFile') })"
        />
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
          <!-- a subform the user only uses, a ytt template : read only, said as on the YAML tab -->
          <div v-if="formReadOnly" class="alert alert-secondary py-2 mb-2">
            <FaIcon icon="lock" class="me-2" />{{ t(readOnlyNote(isFormTemplated(currentForm))) }}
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
          <!-- a subform the user only uses, a ytt template : read only, said -->
          <div v-if="formReadOnly" class="alert alert-secondary py-2 mb-2">
            <FaIcon icon="lock" class="me-2" />{{ t(readOnlyNote(isFormTemplated(currentForm))) }}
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
  <!-- the line to drag, or the chevron of the explorer folded away (AppExplorerHandle) -->
  <AppExplorerHandle @resize="startResize" />
  <AppExplorerColumn v-if="!explorerFolded" class="designer-tree">
    <AppFileExplorer
      :explorer="formsExplorer"
      :rows="fileTreeFlat"
      :allCollapsed="allTreeCollapsed"
      newFolder
      newFile
      @toggleAll="formsExplorer.toggleAll(allTreeKeys)"
      @newFolder="openNewFolder()"
      @newFile="openNewFile()"
      @folderMenu="(e, row) => openContextMenu(e, { type: 'folder', name: row.name, path: row.path, root: !!row.root })"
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
            <span role="button" class="tree-add-btn" @click.stop="addForm(item.source)" :title="t('designer.addForm')">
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
              <span class="text-truncate" :class="{ 'text-body-secondary': notCheckedHere(n.id) }" :title="n.name">{{
                n.name
              }}</span>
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
  <!-- the section's dialogs, where the designer's own are (pages/designer.vue) -->
  <Teleport defer :to="dialogsTo">
    <!-- Modal - delete verify -->
    <AppDeleteDialog
      v-if="action == 'delete'"
      :title="`${t('designer.deleteForm')} ${currentFormName || ''}`"
      keypath="designer.deleteConfirm"
      :name="currentFormName"
      @confirm="doDeleteForm()"
      @close="resetAction()"
    />

    <!-- Modal - delete file verify -->
    <AppDeleteDialog
      v-if="action == 'deleteFile'"
      :title="t('designer.deleteFile')"
      keypath="designer.deleteFileConfirm"
      :name="fileToDelete"
      @confirm="doDeleteFile()"
      @close="
        resetAction();
        fileToDelete = null;
      "
    />

    <!-- Modal - delete folder verify -->
    <AppDeleteDialog
      v-if="action == 'deleteFolder'"
      :title="t('designer.deleteFolder')"
      keypath="designer.deleteFolderConfirm"
      :name="fileToDelete"
      @confirm="doDeleteFolder()"
      @close="
        resetAction();
        fileToDelete = null;
      "
    />

    <!-- Modal - new file -->
    <AppNewFileDialog v-if="showNewFile" v-model="newFileName" @create="addFile" @close="showNewFile = false" />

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
          <FaIcon :icon="iconSections.overlay ? 'chevron-down' : 'chevron-right'" class="me-2 tree-chevron" size="xs" />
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

    <!-- Modal - add constant, from Insert constant -->
    <AppAddConstantDialog v-if="showAddConstant" @close="showAddConstant = false" />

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
  </Teleport>

  <!-- Context menu -->
  <Teleport to="body">
    <div
      v-if="ctxMenu.show"
      class="ctx-menu"
      :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
      @click="closeContextMenu()"
    >
      <template v-if="ctxMenu.target?.type === 'file'">
        <div
          class="ctx-item"
          :class="{ 'ctx-item-disabled': fileTemplated(ctxMenu.target?.source) }"
          @click="ctxAddFormToFile()"
        >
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
        <div
          class="ctx-item"
          :class="{ 'ctx-item-disabled': isFormTemplated(ctxMenu.target?.id) }"
          @click="ctxDuplicateForm()"
        >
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
</template>
<style lang="scss" scoped>
/* the editor, the line to drag and the explorer, as every section of the designer's (and the
   icon grids of its dialogs) */
@use '@/styles/designer';
/* the tile backgrounds of a form */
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
</style>
