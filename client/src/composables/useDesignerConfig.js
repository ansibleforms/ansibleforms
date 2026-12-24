/******************************************************************/
/*                                                                */
/*  useDesignerConfig : the configuration the designer's Forms,   */
/*  Categories and Constants sections edit together. The forms,   */
/*  the categories, the constants and the roles as texts, read    */
/*  as an index (Form.loadAll), each forms file whole when one   */
/*  of its forms is opened (Form.loadFile), saved at once (the    */
/*  files of the categories and the constants saved whole first : */
/*  useKeyFiles) ; what was last read or saved (the baseline the  */
/*  unsaved changes are measured from), the warnings that hold a  */
/*  save back, the forms repositories, their pull and push, and   */
/*  the configuration's backups.                                  */
/*                                                                */
/*  The designer (pages/designer.vue) makes it once and gives it  */
/*  to its sections (provide 'designer') : switching sections     */
/*  keeps every change, the explorers' folding and the search.    */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import Form from '@/lib/Form';
import { findBySlug } from '@/lib/formsPath';
import { firstExplorerFile } from '@/config/fileExplorer';
import { useAppStore } from '@/stores/app';
import Backup from '@/lib/Backup';
import YAML from 'yaml';
import { copyStatuses, clashingCopies, OTHER_VERSION, REPLACED, INVALID } from '@engine/appVersion.js';
import { toast } from 'vue-sonner';
import Helpers from '@/lib/Helpers';
import { pushRepository } from '@/lib/repositoryPush';
import axios from 'axios';
import { KEY_SECTIONS, isFileText, fileKeyOf } from '@/lib/keyFiles';
import { skippedPulls } from '@/lib/pullResults';
import { SECTION_USAGE, keyIsLocal, pushTargetChoices } from '@/lib/pushTarget';
import { treeFolders } from '@/lib/fileTree';
import { useExplorer } from '@/composables/useExplorer';
import { useI18n } from 'vue-i18n';
import { useKeyFiles } from '@/composables/useKeyFiles';

/**
 * The configuration of the designer's Forms, Categories and Constants sections.
 *
 * Args:
 *   deps (object): what it takes from the designer (pages/designer.vue) : {
 *     lock (Ref<object>): the designer's lock (a save needs it ours),
 *     currentTab (Ref<string>): the section shown (Forms, Categories, Constants ...),
 *     action (Ref<string|null>): the designer's open confirmation (confirmReload, restore ...),
 *     nextAction (Ref<Function|false>): what that confirmation runs once answered,
 *     resetAction (Function): closes it,
 *     showWarnings (Ref<boolean>): the warnings panel shown,
 *     loadLock (Function): reads the lock again (after a pull or a push),
 *     openPushTarget (Function): opens the Push dialog (local content into a repository),
 *     canCreateRepositories (Ref<boolean>): whether the user may make a repository,
 *     addressedForm (Function): the form the address names (its slug), or undefined,
 *   }.
 *
 * Returns:
 *   object: the texts (forms, categories, constants, roles), their parsed values (formsObj,
 *     categoriesObj ...), the files of the categories and the constants (useKeyFiles), the
 *     baseline and isDirty, the warnings, the explorers' state, the repositories and their
 *     pull and push, the load (loadForms), the save (saveForms) and the backups.
 */
export function useDesignerConfig({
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
}) {
  const { t } = useI18n();
  const store = useAppStore();

  const categories = ref('');
  const roles = ref('');
  const constants = ref('');
  // the categories and the constants over the files of their repository (useKeyFiles)
  const keyFiles = useKeyFiles({ categories, constants });
  const {
    keyInfo,
    keyBuffers,
    keySelected,
    keyRaw,
    keyRead,
    keySplit,
    loadKeyFiles,
    saveKeyTexts,
    withWrittenTexts,
    fileTextMessage,
    confirmKeyRemovals,
    keyHomes,
    keyFileTexts,
    savedHomes,
  } = keyFiles;
  const forms = ref({});
  const formMeta = ref({});
  const loaded = ref(false);
  // the last load of the configuration failed : a Retry is offered instead of the placeholders,
  // which otherwise stayed on screen for ever
  const loadFailed = ref(false);
  const currentForm = ref(null);
  const backups = ref([]);
  const backupToRestore = ref(null);
  const backupBeforeRestore = ref(false);

  // ytt templating : any line starting (after optional whitespace) with '#@' is a ytt
  // directive, so the stored config is a TEMPLATE. The test itself now lives on the server
  // (GET /api/v2/config/templated) because only the raw stored text still carries the
  // directives and this page cannot read it - see loadConfigTemplated.
  const configTemplated = ref(false);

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

  /**
   * The sections a save writes : the ones whose content differs from the baseline (contentSnapshot's
   * parts : the forms, the categories and the constants with their files).
   *
   * Returns:
   *   string[]: of 'forms', 'categories', 'constants', in that order.
   */
  function changedSections() {
    const before = JSON.parse(dirtyBaseline.value || '{}');
    const now = JSON.parse(contentSnapshot());
    const differs = (...parts) => parts.some((get) => JSON.stringify(get(before)) !== JSON.stringify(get(now)));
    const out = [];
    if (differs((x) => x.f)) out.push('forms');
    if (
      differs(
        (x) => x.c,
        (x) => x.h?.categories,
        (x) => x.t?.categories,
      )
    )
      out.push('categories');
    if (
      differs(
        (x) => x.k,
        (x) => x.h?.constants,
        (x) => x.t?.constants,
      )
    )
      out.push('constants');
    return out;
  }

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
  // the texts read so (each row of the tree asks for its form and its form as loaded, on every
  // redraw) : by text, so a form is read once per text ; emptied with each load
  const canonicalTexts = new Map();
  function parsedForm(raw) {
    if (raw === undefined) return undefined;
    if (canonicalTexts.has(raw)) return canonicalTexts.get(raw);
    let out;
    try {
      out = JSON.stringify(YAML.parse(raw));
    } catch {
      // unparsable: fall back to the text
      out = raw;
    }
    // each text typed is one more : emptied once there are many (read again as needed)
    if (canonicalTexts.size > 5000) canonicalTexts.clear();
    canonicalTexts.set(raw, out);
    return out;
  }
  function isFormDirty(id) {
    if (!baselineRaw.value.forms[id] && forms.value[id]) return true;
    if (!forms.value[id]) return false;
    return parsedForm(forms.value[id]) !== parsedForm(baselineRaw.value.forms[id]);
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

  // computed values

  const files = computed(() => {
    return formsObj.value.map((x) => x.source).filter((v, i, a) => a.indexOf(v) === i);
  });

  // every folder the forms files are in (lib/fileTree.js)
  const folders = computed(() => treeFolders(files.value));

  // each form's YAML read once per text (by its id) : the forms list and the map of the forms read
  // every form on each change of any of them, each keystroke included ; with hundreds of forms that
  // was a whole read of all of them every time. A form is read again only when its own text changed.
  const parsedForms = new Map();

  /**
   * A form's YAML, read : from the cache while its text is the same (readForm ; parsedForm is the
   * text the tree compares, to mark a form unsaved).
   *
   * Args:
   *   id (string): the form's id (form_0, form_1...).
   *
   * Returns:
   *   object: { value } read, or { error } when it does not parse.
   */
  function readForm(id) {
    const text = forms.value[id];
    // a form of a file not read yet : its summary from the index (its name, type, icon...)
    if (text == null && formMeta.value[id]?.summary) return { text, value: formMeta.value[id].summary };
    const hit = parsedForms.get(id);
    if (hit && hit.text === text) return hit;
    let entry;
    try {
      entry = { text, value: YAML.parse(text) };
    } catch (error) {
      entry = { text, error };
    }
    parsedForms.set(id, entry);
    return entry;
  }

  // the forms' ids in per-file DISPLAY order, so drag-to-reorder (which only updates formOrderMap)
  // is persisted in the saved file. The ordered source list is derived from idmapping (which
  // depends only on forms/formMeta) rather than from `files` (which is derived from formsObj), to
  // avoid a circular computed dependency.
  const orderedFormIds = computed(() => {
    const sources = [];
    for (const m of idmapping.value) {
      if (!sources.includes(m.source)) sources.push(m.source);
    }
    const orderedIds = sources.flatMap((s) => formIdsForSave(s));
    // safety net : keep any ids not covered by formnames (eg unparsable forms)
    for (const id of Object.keys(forms.value)) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }
    return orderedIds;
  });

  // every form : read whole, or its summary while its file is not read (the tree, the menu
  // preview, the form dialogs) ; savedFormsObj : the forms a save sends, the ones read whole
  const formsObj = computed(() => orderedFormIds.value.map(formObjOf));
  const savedFormsObj = computed(() => orderedFormIds.value.filter(isFormRead).map(formObjOf));

  /**
   * A form as an object, with the file it is in (source, repository).
   *
   * Args:
   *   x (string): the form's id.
   *
   * Returns:
   *   object: the form ; { name: id, source } when it does not parse.
   */
  function formObjOf(x) {
    try {
      const read = readForm(x);
      if (read.error) throw read.error;
      // a copy : the cached form itself is never changed
      const result = read.value && typeof read.value === 'object' ? { ...read.value } : null;
      if (result?.name) {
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
  }

  // ─── The files of the categories and the constants : read when their section is entered ────────
  const keyFilesRead = ref(false);
  let keyFilesReading = null;

  /**
   * Reads where the categories and the constants are, and each of their files (loadKeyFiles), the
   * first time the Categories or the Constants section is entered. Reading them is never a change :
   * the baseline gets them, and a category added from a form meanwhile stays, in its file.
   *
   * Returns:
   *   Promise<void>: settles once read.
   */
  function ensureKeyFiles() {
    if (keyFilesRead.value || !loaded.value) return Promise.resolve();
    if (keyFilesReading) return keyFilesReading;
    const generation = loadGeneration;
    keyFilesReading = (async () => {
      const wasClean = !isDirty.value;
      // the texts as they are now, and as they were read : a change made meanwhile is put back
      const typed = { categories: categories.value, constants: constants.value };
      const before = { categories: baselineRaw.value.categories, constants: baselineRaw.value.constants };
      await loadKeyFiles();
      if (generation !== loadGeneration) return;
      keyFilesRead.value = true;
      if (wasClean) {
        setDirtyBaseline();
        return;
      }
      // unsaved changes : the baseline's categories and constants as the files are on disk
      const snapshot = JSON.parse(dirtyBaseline.value || '{}');
      Object.assign(snapshot, { c: categoriesObj.value, k: constantsObj.value, h: keyHomes(), t: keyFileTexts() });
      dirtyBaseline.value = JSON.stringify(snapshot);
      const combined = JSON.parse(combinedBaseline.value || '{}');
      Object.assign(combined, {
        c: keyRaw.value.categories ? null : categoriesObj.value,
        k: keyRaw.value.constants ? null : constantsObj.value,
        h: savedHomes() || null,
      });
      combinedBaseline.value = JSON.stringify(combined);
      baselineRaw.value = {
        ...baselineRaw.value,
        categories: categories.value,
        constants: constants.value,
        keyBuffers: { categories: { ...keyBuffers.value.categories }, constants: { ...keyBuffers.value.constants } },
      };
      // a text changed before the files were read (a category added from a form) : put back, each
      // entry into its file
      for (const key of Object.values(KEY_SECTIONS)) {
        if (typed[key] !== before[key]) (key === 'categories' ? categories : constants).value = typed[key];
      }
    })().finally(() => {
      keyFilesReading = null;
    });
    return keyFilesReading;
  }
  watch(currentTab, (tab) => {
    if (KEY_SECTIONS[tab]) ensureKeyFiles();
  });

  // the form opened : its file read whole, and its subforms' (the form's preview shows them)
  watch(currentForm, (id) => {
    if (id && loaded.value) ensureFormOpened(id);
  });

  // ─── The forms files read : the forms come as an index, a file whole when it is opened ─────────
  // the files whose forms are read whole, by their key (formsFileKey)
  const loadedFiles = ref(new Set());
  // the reads in flight, by their key : a second ask waits for the same read
  const loadingFiles = new Map();
  // each load of the configuration counts one : a file read that a reload overtook is dropped
  let loadGeneration = 0;

  /**
   * The key of a forms file : its repository (none : local) and its path.
   *
   * Args:
   *   meta (object): a form's meta ({ source, repository }).
   *
   * Returns:
   *   string: "<repository>\0<source>", the server's key (Form.fileHashes).
   */
  function formsFileKey(meta) {
    return `${meta?.repository || ''}\0${meta?.source || ''}`;
  }

  /** Whether a form is read whole (its file read), not only its summary. */
  function isFormRead(id) {
    return forms.value[id] != null;
  }

  /**
   * Reads the forms files of these forms whole, the ones not read yet (the forms of the index
   * keep their place, their summary replaced by the form).
   *
   * Args:
   *   ids (string[]): forms' ids.
   *
   * Returns:
   *   Promise<void>: settles once their files are read ; a failure is said.
   */
  async function ensureFormsRead(ids) {
    const keys = [
      ...new Set(ids.filter((id) => id && forms.value[id] === null).map((id) => formsFileKey(formMeta.value[id]))),
    ];
    await Promise.all(keys.map((key) => readFormsFile(key)));
  }

  /**
   * Reads the forms files of a form and of the subforms it uses, the ones not read yet : the
   * form's preview and its visual editor show its subforms' fields.
   *
   * Args:
   *   id (string): the form's id.
   *
   * Returns:
   *   Promise<void>: settles once read.
   */
  async function ensureFormOpened(id) {
    const seen = new Set();
    let todo = [id];
    while (todo.length) {
      await ensureFormsRead(todo);
      const next = [];
      for (const x of todo) {
        if (!x || seen.has(x)) continue;
        seen.add(x);
        const value = readForm(x).value;
        const names = subformNamesIn(value?.fields);
        // a wizard's steps name their subforms too
        if (Array.isArray(value?.wizard))
          for (const step of value.wizard) if (typeof step?.subform === 'string') names.add(step.subform);
        for (const name of names) {
          const sub = idmapping.value.find((m) => m.name === name && !seen.has(m.id));
          if (sub) next.push(sub.id);
        }
      }
      todo = next;
    }
  }

  /**
   * The subforms the fields name (a list's or a yaml field's subform, a step's fields included).
   *
   * Args:
   *   fields (any): a form's fields.
   *   out (Set<string>): where the names go.
   *
   * Returns:
   *   Set<string>: the names.
   */
  function subformNamesIn(fields, out = new Set()) {
    if (!Array.isArray(fields)) return out;
    for (const field of fields) {
      if (field?.subform && typeof field.subform === 'string') out.add(field.subform);
      if (Array.isArray(field?.fields)) subformNamesIn(field.fields, out);
    }
    return out;
  }

  /**
   * Reads one forms file whole (Form.loadFile) : its forms take the place of their summaries.
   *
   * Args:
   *   key (string): the file's key (formsFileKey).
   *
   * Returns:
   *   Promise<void>: settles once read ; a failure is said, the summaries stay.
   */
  function readFormsFile(key) {
    if (loadedFiles.value.has(key)) return Promise.resolve();
    if (loadingFiles.has(key)) return loadingFiles.get(key);
    const generation = loadGeneration;
    const [repository, source] = key.split('\0');
    const read = (async () => {
      try {
        const result = await Form.loadFile(repository || null, source);
        // a reload meanwhile : its index is not the one this file was asked for
        if (generation !== loadGeneration) return;
        applyFormsFile(key, result?.forms || [], result?.hash);
      } catch (err) {
        toast.error(Helpers.parseAxiosResponseError(err, t('designer.loadFailed')));
      } finally {
        loadingFiles.delete(key);
      }
    })();
    loadingFiles.set(key, read);
    return read;
  }

  /**
   * Puts a forms file's forms, read whole, in the place of their summaries ; the baseline gets
   * them too, so reading a file is never a change.
   *
   * Args:
   *   key (string): the file's key (formsFileKey).
   *   list (object[]): its forms, as the server gives them (each with its source).
   *   hash (string|undefined): the file's hash, sent back with a save.
   */
  function applyFormsFile(key, list, hash) {
    const wasClean = !isDirty.value;
    const nextForms = { ...forms.value };
    const nextMeta = { ...formMeta.value };
    const nextBaseline = { ...baselineRaw.value.forms };
    // the summaries of this file, each to be filled by its form (by its name)
    const waiting = Object.keys(nextForms).filter((id) => nextForms[id] === null && formsFileKey(nextMeta[id]) === key);
    // the forms of this file read already : moved into it before it was read, kept as edited
    const here = new Set(
      Object.keys(nextForms)
        .filter((id) => nextForms[id] != null && formsFileKey(nextMeta[id]) === key)
        .map((id) => readForm(id).value?.name),
    );
    const filled = {};
    for (const f of list) {
      const { source, repository, readOnly, ...form } = f || {};
      const i = waiting.findIndex((id) => nextMeta[id]?.summary?.name === form.name);
      if (i < 0 && here.has(form.name)) continue;
      const id = i >= 0 ? waiting.splice(i, 1)[0] : nextFormId(nextForms);
      const text = YAML.stringify(form);
      nextForms[id] = text;
      nextMeta[id] = { source, repository, readOnly: !!readOnly };
      nextBaseline[id] = text;
      filled[id] = form.name;
    }
    // summaries whose form is no longer in the file (changed on disk since the index)
    for (const id of waiting) {
      delete nextForms[id];
      delete nextMeta[id];
    }
    const before = { snapshot: dirtyBaseline.value, combined: combinedBaseline.value };
    formMeta.value = nextMeta;
    forms.value = nextForms;
    baselineRaw.value = { ...baselineRaw.value, forms: nextBaseline };
    loadedFiles.value = new Set([...loadedFiles.value, key]);
    if (hash) formsFileHashes.value = { ...formsFileHashes.value, [key]: hash };
    if (wasClean) {
      setDirtyBaseline();
      return;
    }
    // unsaved changes elsewhere : the baseline's summaries of this file replaced by the forms read
    dirtyBaseline.value = withFormsRead(before.snapshot, key, filled);
    combinedBaseline.value = withFormsRead(before.combined, key, filled);
  }

  /**
   * A baseline snapshot with a file's summaries replaced by its forms, read whole.
   *
   * Args:
   *   snapshot (string|null): the snapshot (contentSnapshot or combinedSnapshot), JSON.
   *   key (string): the file's key.
   *   filled (object): { id: name } of the forms read.
   *
   * Returns:
   *   string|null: the snapshot with the forms read.
   */
  function withFormsRead(snapshot, key, filled) {
    if (!snapshot) return snapshot;
    const data = JSON.parse(snapshot);
    const byName = new Map(Object.entries(filled).map(([id, name]) => [name, formObjOf(id)]));
    const used = new Set();
    const out = [];
    let last = -1;
    for (const f of data.f || []) {
      if (f?.summary && formsFileKey(f) === key) {
        const full = byName.get(f.name);
        if (full) {
          out.push(full);
          used.add(f.name);
          last = out.length - 1;
        }
        continue;
      }
      out.push(f);
      if (formsFileKey(f) === key) last = out.length - 1;
    }
    // forms of the file the index did not have : after the file's others
    const added = [...byName.entries()].filter(([name]) => !used.has(name)).map(([, f]) => f);
    out.splice(last + 1, 0, ...added);
    data.f = out;
    return JSON.stringify(data);
  }

  /** An id no form has (form_<n>). */
  function nextFormId(map) {
    let n = Object.keys(map).length;
    while (`form_${n}` in map) n++;
    return `form_${n}`;
  }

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
        const read = readForm(x);
        if (read.error) throw read.error;
        const tmp = read.value;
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
      warnings.push(
        tabWarning(warning(t('designer.warnBadConstants'), t('designer.warnBadConstantsHint')), 'Constants'),
      );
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

  // the section open, when it is one of the two
  const keyTab = computed(() => KEY_SECTIONS[currentTab.value] || null);

  // the two sections read only : as their editors
  const keyReadOnly = computed(
    () => !(lock.value && lock.value.match) || configTemplated.value || !canDesignForms.value,
  );

  // methods

  // each forms file's hash as it was read (GET /api/v2/config fileHashes) : sent back with a save,
  // so a forms file changed meanwhile (another tab, a pull) is refused (server lib/fileHash.js)
  const formsFileHashes = ref({});

  // the forms files that are ytt templates, by their key (GET /api/v2/config templatedFiles) : the
  // designer has their result, so they are read only (the server refuses a change to one)
  const templatedFiles = ref(new Set());

  /** Whether a form is in a file that is a ytt template (its id). */
  function isFormTemplated(id) {
    return templatedFiles.value.has(formsFileKey(formMeta.value[id]));
  }

  async function loadForms() {
    loadFailed.value = false;
    try {
      // the index : each form's summary, its file read whole when one of its forms is opened
      // (readFormsFile) ; a file read that this load overtakes is dropped
      loadGeneration++;
      const formConfig = await Form.loadAll(true);
      formsFileHashes.value = formConfig.fileHashes || {};
      templatedFiles.value = new Set(formConfig.templatedFiles || []);
      loadedFiles.value = new Set();
      // the forms read anew : their ids (form_0, ...) are given again, none of the cache kept
      parsedForms.clear();
      canonicalTexts.clear();
      // the files of the categories and the constants of before forgotten : read again when their
      // section is entered (ensureKeyFiles), their texts the configuration's until then
      keyInfo.value = { categories: null, constants: null };
      keyRaw.value = { categories: false, constants: false };
      keyRead.value = { categories: {}, constants: {} };
      keyBuffers.value = { categories: {}, constants: {} };
      categories.value = YAML.stringify(formConfig.categories);
      roles.value = YAML.stringify(formConfig.roles);
      // none in the configuration : none here either (a reload keeps nothing of the text before)
      constants.value = formConfig.constants ? YAML.stringify(formConfig.constants) : '';
      // where the categories and the constants are, and each file's text : read when the Categories or
      // the Constants section is entered (ensureKeyFiles) ; until then their texts are the
      // configuration's, as the forms read them
      keyFilesRead.value = false;
      keyFilesReading = null;
      if (KEY_SECTIONS[currentTab.value]) await loadKeyFiles();
      keyFilesRead.value = !!KEY_SECTIONS[currentTab.value];
      // the forms, read whole before they take the place of the ones on screen : a reload keeps
      // those on screen while the files of the categories and the constants are read
      const nextForms = {};
      const nextMeta = {};
      formConfig.forms.forEach((f, i) => {
        const id = `form_${i}`;
        // readOnly : a subform a form of the user's uses, none of their roles in its own (the role
        // option designAllForms off) - shown, not saved (the server refuses it)
        nextMeta[id] = { source: f.source, repository: f.repository, readOnly: !!f.readOnly };
        delete f.source;
        delete f.repository;
        delete f.readOnly;
        // a summary (the index) : its text null until its file is read
        if (f.summary) nextMeta[id].summary = f;
        nextForms[id] = f.summary ? null : YAML.stringify(f);
      });
      // Drag order belongs to the document that was on screen, and form ids are POSITIONAL
      // (form_0, form_1, ...) so they are reused by the next load. Keeping the map across a
      // reload therefore applied one document's ordering to a different one - silently
      // rearranging forms the user never touched, including after a discard.
      formOrderMap.value = {};
      formMeta.value = nextMeta;
      forms.value = nextForms;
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
      // the form shown, read whole (and its subforms) : the others when they are opened
      await ensureFormOpened(currentForm.value);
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
    const slug = addressedForm();
    // its exact name first, then the first of that slug, then its 7.2 address (a bookmark)
    const f = slug ? findBySlug(slug, idmapping.value) : null;
    if (f) {
      currentForm.value = f.id;
    }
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
  const formOrderMap = ref({});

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
      forms: savedFormsObj.value,
    });
  }

  function assembleForms() {
    const plain = assembleFormsPlain();
    try {
      const sources = [];
      for (const m of idmapping.value) if (!sources.includes(m.source)) sources.push(m.source);
      // the forms read whole only : the files not read keep theirs (savedFiles)
      const orderedIds = sources.flatMap((s) => formIdsForSave(s)).filter(isFormRead);
      for (const id of Object.keys(forms.value)) if (!orderedIds.includes(id) && isFormRead(id)) orderedIds.push(id);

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
    return currentTab.value === 'Forms' && !!currentForm.value && forms.value[currentForm.value] != null;
  });
  // the text tools of the forms, the categories and the constants (useSectionTools) : Format and
  // Download once an editor shows content and nothing is in flight, Diff and Revert while the
  // configuration has changes too
  const textToolsOn = computed(() => !busy.value && !!editorTarget.value);
  const textChangesOn = computed(() => textToolsOn.value && isDirty.value);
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
  // or a form of a file that is a ytt template (isFormTemplated)
  const formReadOnly = computed(
    () => !!formMeta.value[currentForm.value]?.readOnly || isFormTemplated(currentForm.value),
  );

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
  // (what shows stays on screen until the new content takes its place : loadForms replaces every
  // text, none is emptied first)
  async function reloadFromDisk() {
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
      await pushRepository(`/api/v2/forms-repos/sync/${encodeURIComponent(name)}`, name);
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
    // what the save writes, named in its message
    const sections = changedSections();
    try {
      // the configuration's save is needed when the forms changed, or the categories or the
      // constants that have no files saved whole
      const combined = combinedSnapshot() !== combinedBaseline.value;
      // the roles are Settings' (Settings > Roles) : the ones stored now go back as they are, so
      // a role changed there while the designer was open is never written over with the copy it
      // read at its start
      if (combined) roles.value = YAML.stringify((await Form.loadAll(true)).roles);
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
      // the forms of the files read only, those files named : the others kept as they are on disk
      const { files, hashes } = savedFiles();
      if (combined) await Form.save(formConfig, savedHomes(), hashes, files);
      // the forms files' hashes as saved : the next save's (and which are ytt templates now)
      if (combined) {
        const stored = await Form.loadAll(true);
        formsFileHashes.value = stored.fileHashes || {};
        templatedFiles.value = new Set(stored.templatedFiles || []);
      }

      applyBaseline(baseline); // the content that was actually POSTED is the new baseline
      // where the categories and the constants are now (a first file of their own made), once read
      if (keyFilesRead.value) await loadKeyFiles(raw);
      // a section saved whole from now on (its first files made) : its files read as they are on
      // disk are the baseline
      if (Object.values(KEY_SECTIONS).some((key) => keyRaw.value[key] !== raw.includes(key))) setDirtyBaseline();
      // the sections saved by name (Constants saved), several in one message
      const names = sections.map((key) => t(`designer.saved.${key}`));
      toast.success(
        names.length === 1
          ? t('designer.savedOne', { what: names[0] })
          : t('designer.savedSome', { what: names.join(', ') }),
      );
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

  /**
   * The files a save names, and their hashes : the files read whole, and every file of forms read
   * whole with no summary left (a new file, a file emptied) ; the forms of the other files are kept
   * as they are on disk (a form moved into such a file is added to them).
   *
   * Returns:
   *   object: { files: [{ repository, source }], hashes: { key: hash } of those files }.
   */
  function savedFiles() {
    const keys = new Set(loadedFiles.value);
    const withSummaries = new Set(
      Object.keys(forms.value)
        .filter((id) => !isFormRead(id))
        .map((id) => formsFileKey(formMeta.value[id])),
    );
    for (const id of Object.keys(forms.value)) {
      const key = formsFileKey(formMeta.value[id]);
      if (isFormRead(id) && formMeta.value[id]?.source && !withSummaries.has(key)) keys.add(key);
    }
    const files = [...keys].map((key) => {
      const [repository, source] = key.split('\0');
      return repository ? { repository, source } : { source };
    });
    const hashes = Object.fromEntries(Object.entries(formsFileHashes.value).filter(([key]) => keys.has(key)));
    return { files, hashes };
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
  // the forms can be saved from here : the lock ours, forms designable, not a ytt template (the
  // designer's Unsaved changes dialog offers Save and leave only then, useUnsavedGuard)
  const canSaveForms = computed(() => canDesignForms.value && !!lock.value?.match && !configTemplated.value);

  return {
    ...keyFiles,
    categories,
    roles,
    constants,
    forms,
    formMeta,
    loaded,
    loadFailed,
    currentForm,
    backups,
    backupToRestore,
    backupBeforeRestore,
    configTemplated,
    isValid,
    dirtyBaseline,
    contentSnapshot,
    combinedSnapshot,
    combinedBaseline,
    baselineRaw,
    captureBaseline,
    applyBaseline,
    setDirtyBaseline,
    isDirty,
    parsedForm,
    isFormDirty,
    parsedOrNull,
    parseConstantsYaml,
    files,
    folders,
    formsObj,
    savedFormsObj,
    isFormRead,
    ensureFormsRead,
    ensureFormOpened,
    loadedFiles,
    ensureKeyFiles,
    keyFilesRead,
    categoriesObj,
    rolesObj,
    constantsObj,
    idmapping,
    versionOf,
    notCheckedHere,
    currentVersionNote,
    currentFormName,
    formsForPreview,
    escHtml,
    warning,
    formWarning,
    tabWarning,
    formIdByName,
    hasDefaultCategory,
    warnings,
    keyTab,
    keyReadOnly,
    loadForms,
    loadBackups,
    selectDefaultForm,
    formsExplorer,
    collapsedPaths,
    isCollapsed,
    toggleCollapse,
    treeFilter,
    keyExplorers,
    formOrderMap,
    canonicalJson,
    assembleFormsPlain,
    assembleForms,
    formsRepos,
    formsFolders,
    formsReposKnown,
    currentFormRepository,
    configRepo,
    stagedForms,
    configInDatabase,
    isConfigTab,
    editorTarget,
    textToolsOn,
    textChangesOn,
    repoConfigMode,
    canRestore,
    syncing,
    loadingRepos,
    showLoadModal,
    loadRepo,
    hasUnpushed,
    saving,
    busy,
    canDesignForms,
    busyOrTemplated,
    formReadOnly,
    isFormTemplated,
    loadFormsRepos,
    loadConfigMode,
    loadConfigTemplated,
    defaultRepo,
    reloadFromDisk,
    withReloadConfirm,
    loadRepoOptions,
    reloadConfig,
    loadRepository,
    pullAndReload,
    pushToRepo,
    localConfigTab,
    pushLocalConfig,
    pushLocalForms,
    pushLocalKey,
    syncRepos,
    validateSection,
    validateForms,
    saveForms,
    explicitOrder,
    byExplicitOrder,
    formIdsForSave,
    formnames,
    canSaveForms,
  };
}
