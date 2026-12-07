/******************************************************************/
/*                                                                */
/*  useKeyFiles : the categories and the constants over the files */
/*  of their repository (lib/keyFiles.js), for the designer's     */
/*  configuration (useDesignerConfig). Where they are, each       */
/*  file's text, the file open in each section ; a section saved  */
/*  whole read and written file by file, each with the hash it    */
/*  was read with ; its whole text joined from its files and      */
/*  split back into them.                                         */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import YAML from 'yaml';
import axios from 'axios';
import {
  KEY_SECTIONS,
  splitByFile,
  joinFiles,
  homesOf,
  namesIn,
  withEntries,
  valueIn,
  entriesOf,
  isFileText,
  fileKeyOf,
  namesGone,
  fileTextProblem,
} from '@/lib/keyFiles';
import { useSectionSave } from '@/composables/useSectionSave';
import { useWholeFileYaml, savedFile } from '@/composables/useWholeFileYaml';
import { useI18n } from 'vue-i18n';

/**
 * The categories' and the constants' files, over their whole texts.
 *
 * Args:
 *   texts (object): { categories, constants } : the refs of the two sections' whole texts (the
 *     configuration's), joined from their files and split into them.
 *
 * Returns:
 *   object: the files' state (keyInfo, keyBuffers, keySelected, keyRaw, keyRead ...), their reads
 *     and saves (loadKeyFiles, saveKeyTexts ...) and the texts the editors show (keyEdits,
 *     categoriesVisual, constantsVisual ...).
 */
export function useKeyFiles({ categories, constants }) {
  const { t } = useI18n();
  // the save of a file read whole, and the question before entries are taken out (useSectionSave)
  const { putHashed, confirmRemovals } = useSectionSave();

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
        const res = await putHashed(
          '/api/v2/config/keyfiles/file',
          { text: f.text, hash: f.was?.hash || '' },
          { key, repository: info?.repository || '', file: f.file },
          f.file,
        );
        const after = savedFile(f.text, keyBuffers.value[key][f.file], res.data);
        if (after.removed) {
          delete read[f.file];
          continue;
        }
        read[f.file] = after.read;
        // step 4 : the text written when the server changed it (the document start marker, ---) :
        // the baseline's, and the editor's while it still has the text sent, so the file shows it and
        // is not seen as changed (savedFile)
        if (after.rewritten) {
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
   * What is wrong with a file's text as a whole (lib/keyFiles.js fileTextProblem), as the user reads
   * it.
   *
   * Args:
   *   text (string): the file's text.
   *   fileKey (string|string[]): its one top key ; a list : its own first, then its keys of before.
   *
   * Returns:
   *   string: the message ; '' when the text is right.
   */
  function fileTextMessage(text, fileKey) {
    const problem = fileTextProblem(text, fileKey);
    if (!problem) return '';
    if (problem.error) return t('designer.yamlInvalid', { error: problem.error });
    const own = [].concat(fileKey)[0];
    if (problem.unknown) return t('designer.keyFiles.unknownKey', { key: problem.unknown, allowed: own });
    return t('designer.keyFiles.noKey', { key: own });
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
      if (!(await confirmRemovals(gone, question, t('common.remove')))) return false;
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
   * The file open of a section as a whole file's YAML (useWholeFileYaml) : its text the section's
   * buffer, its entries (the value under its top key) what the Visual tab reads and writes back.
   *
   * Args:
   *   key (string): categories or constants.
   *
   * Returns:
   *   object: the file's YAML (useWholeFileYaml).
   */
  const keyWholeFile = (key) =>
    useWholeFileYaml({
      text: keyEdits[key],
      read: computed(() => keyRead.value[key][keySelected.value[key]] || null),
      entryOf: (text) => valueIn(text, key, keySplit(key) ? keySelected.value[key] : ''),
      // written back with withEntries : its comments, its other entries as they are
      withEntry: (text, before, now) => withEntries(text, key, entriesOf(now, key)),
      // two values with the same entries read the same (an empty list, none at all)
      sameKey: (value) => JSON.stringify(entriesOf(value, key)),
    });
  const keyWholeFiles = { categories: keyWholeFile('categories'), constants: keyWholeFile('constants') };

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
        const read = keyWholeFiles[key].entry.value;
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
        keyWholeFiles[key].writeEntry(read.value);
      },
    });
  const categoriesVisual = keyVisual('categories');
  const constantsVisual = keyVisual('constants');

  return {
    keyInfo,
    keyBuffers,
    keySelected,
    keyRaw,
    keyRead,
    keyJoined,
    keyText,
    keySplit,
    rawOf,
    loadKeyFiles,
    readKeyTexts,
    saveKeyTexts,
    withWrittenTexts,
    fileTextMessage,
    confirmKeyRemovals,
    splitKey,
    keyHomes,
    keyFileTexts,
    savedHomes,
    keyEdit,
    categoriesEdit,
    constantsEdit,
    keyEdits,
    keyVisual,
    categoriesVisual,
    constantsVisual,
  };
}
