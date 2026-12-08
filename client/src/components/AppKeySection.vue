<script setup>
/******************************************************************/
/*                                                                */
/*  What the designer's Categories and Constants sections share : */
/*  the YAML of the file open, the explorer of their files on the */
/*  right (each file, the one clicked open), a new file, a file   */
/*  deleted with its entries, and entries imported from a YAML    */
/*  file into the file open. The Preview and the Visual tabs are  */
/*  each section's own (slots).                                   */
/*                                                                */
/*  @props:                                                       */
/*      sectionKey: String - 'categories' or 'constants'          */
/*                                                                */
/*  @slots:                                                       */
/*      preview: the section's Preview tab                        */
/*      visual: the section's Visual tab                          */
/*                                                                */
/******************************************************************/
import { ref, computed, inject } from 'vue';
import { explorerFolded } from '@/config/fileExplorer';
import { toast } from 'vue-sonner';
import { namesIn, withEntry, valueIn, entriesOf, textOf, isFileText } from '@/lib/keyFiles';
import { keyEntriesFromYaml, pickEntries } from '@/lib/importEntries';
import { editorStyle } from '@/config/editorStyle';
import { treeRows, treeFolders, explorerRoot, newItemFolder, SECTION_FOLDERS } from '@/lib/fileTree';
import { useI18n } from 'vue-i18n';
import { useImportPick } from '@/composables/useImportPick';
import { useSectionTools } from '@/composables/useSectionTools';

const { t } = useI18n();
// the YAML file an import picks, read (useImportPick)
const { readYamlFile } = useImportPick();
// what the designer gives its sections (pages/designer.vue, useDesignerConfig)
const {
  action,
  baselineRaw,
  busyOrTemplated,
  canDesignForms,
  configTemplated,
  dialogsTo,
  editorTheme,
  editorView,
  keyBuffers,
  keyEdits,
  keyExplorers,
  keyInfo,
  keyReadOnly,
  keySelected,
  keySplit,
  keyTab,
  keyText,
  loaded,
  lock,
  onEditorInit,
  resetAction,
  saveForms,
  startResize,
  textChangesOn,
  textToolsOn,
  treeFilter,
} = inject('designer');

const props = defineProps({
  sectionKey: { type: String, required: true },
});

// the text the YAML tab edits : the file open, or the section's one text
const editText = keyEdits[props.sectionKey];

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
  const key = keyTab.value;
  // Step 1 : a YAML file, read (useImportPick)
  const picked = await readYamlFile(event);
  if (!picked || !key) return;
  const { text } = picked;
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
        { roots: [own], localName: t('designer.localRoot') },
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

// ─── the New file dialog : a file of the section, its name checked on Create (AppNewFileDialog) ───
const showNewFile = ref(false);
const newFileName = ref('');

/**
 * Makes the file named in the New file dialog, a new entry in it, and closes the dialog.
 *
 * Args:
 *   name (string): the file, trimmed (a YAML file's name).
 */
function addFile(name) {
  if (!addKeyFile(keyTab.value, name)) return;
  showNewFile.value = false;
  newFileName.value = '';
}

// ─── the delete of a file, asked first ────────────────────────────────────────
const fileToDelete = ref(null);

/**
 * Deletes the file the dialog asked about, with its entries, and closes the dialog.
 */
function doDeleteFile() {
  if (keyFileToDelete.value) {
    deleteKeyFile(keyFileToDelete.value.key, keyFileToDelete.value.file);
    keyFileToDelete.value = null;
    fileToDelete.value = null;
  }
  action.value = null;
}

// ─── the toolbar ──────────────────────────────────────────────────────────────
// a new file of the section, and its entries imported from a YAML file into the file open
const actions = computed(() => [
  {
    key: 'newFile',
    run: () => openKeyNewFile(false),
    disabled: busyOrTemplated.value || keyReadOnly.value,
  },
  {
    key: 'import',
    run: openKeyImport,
    disabled: busyOrTemplated.value || keyReadOnly.value,
  },
]);

// ─── the text tools : Format, Diff, Download and Revert, as every section gives them ───
// the designer's toolbar calls them (useSectionTools). Format lays out the file open (or the one
// text) ; Diff compares the file open as read and now, the section's whole text when it is not
// over files ; Download saves the section's whole text ; Revert puts back its files as they were
// read (the open one again when it is still there), else its one text.
const tools = useSectionTools({
  getText: () => editText.value,
  setText: (text) => (editText.value = text),
  diffTexts: () => {
    const key = props.sectionKey;
    const file = keySplit(key) ? keySelected.value[key] : '';
    if (isFileText(file))
      return { saved: baselineRaw.value.keyBuffers[key]?.[file] ?? '', current: keyBuffers.value[key][file] ?? '' };
    return { saved: baselineRaw.value[key] || '', current: keyText(key).value };
  },
  downloadFile: () => ({ text: keyText(props.sectionKey).value, name: `${props.sectionKey}.yaml` }),
  revert: () => {
    const key = props.sectionKey;
    if (keySplit(key)) {
      keyBuffers.value[key] = { ...baselineRaw.value.keyBuffers[key] };
      if (!(keySelected.value[key] in keyBuffers.value[key]))
        keySelected.value[key] = Object.keys(keyBuffers.value[key]).sort()[0] || '';
    } else {
      keyText(key).value = baselineRaw.value[key];
    }
  },
  canFormat: () => textToolsOn.value,
  canDiff: () => textChangesOn.value,
  canDownload: () => textToolsOn.value,
  canRevert: () => textChangesOn.value,
});

defineExpose({ actions, tools });
</script>
<template>
  <div class="designer-editor">
    <!-- the categories' and the constants' : openKeyImport() clicks it -->
    <input ref="keyImportInput" type="file" accept=".yaml,.yml,text/yaml" class="d-none" @change="onKeyImportFile" />
    <!-- Preview and Visual : the section's own (its slots) ; the YAML : the file open -->
    <slot v-if="loaded && editorView === 'preview'" name="preview" />
    <slot v-else-if="loaded && editorView === 'visual'" name="visual" />
    <div v-else-if="loaded">
      <BsInput
        type="editor"
        :readonly="!lock?.match || configTemplated || !canDesignForms"
        :isFloating="false"
        v-model="editText"
        @save="saveForms()"
        @init="onEditorInit"
        lang="yaml"
        :theme="editorTheme"
        :liveSync="true"
        :style="editorStyle('100%')"
      />
    </div>
  </div>
  <!-- the line to drag, or the chevron of the explorer folded away (AppExplorerHandle) -->
  <AppExplorerHandle @resize="startResize" />
  <!-- the categories' or the constants' files : each file, its entries under it ; the file
       clicked is the one the editors show (lib/keyFiles.js) -->
  <AppExplorerColumn v-if="!explorerFolded" class="designer-tree">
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
  <!-- the section's dialogs, where the designer's own are (pages/designer.vue) -->
  <Teleport defer :to="dialogsTo">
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
        keyFileToDelete = null;
      "
    />

    <!-- Modal - new file -->
    <AppNewFileDialog v-if="showNewFile" v-model="newFileName" @create="addFile" @close="showNewFile = false" />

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
  </Teleport>
</template>
<style lang="scss" scoped>
/* the editor, the line to drag and the explorer, as every section of the designer's (and the
   icon grids of its dialogs) */
@use '@/styles/designer';
</style>
