/******************************************************************/
/*                                                                */
/*  useVersions : the designer's Restore of an earlier version of */
/*  what is open in a files section, the execution environments   */
/*  or the credential types :                                     */
/*  its versions (its git history in a repository, its snapshots  */
/*  in a local folder), read again when another one opens and     */
/*  after a save or a push ; one picked goes into the editor,     */
/*  unsaved (the shared dialog, AppRestoreVersionDialog).         */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';

// where the sections whose items are entries of a file (not files) read theirs, by their name
const ENTRY_APIS = { RteImages: '/api/v2/ee-images', CredentialTypes: '/api/v2/credential-types' };

/**
 * The versions of what is open, and their Restore.
 *
 * Args:
 *   deps (object): what it takes from the designer (pages/designer.vue) : {
 *     currentTab (Ref<string>): the section shown,
 *     lock (Ref<object>): the designer's lock (a file is restored only with it ours),
 *     projectFiles (Ref<object>): the files section shown (AppProjectFiles), if any,
 *     rteSection (Ref<object>): the execution environments (AppEeImages) or the credential types
 *       (AppCredentialTypes), if shown,
 *     FILE_SECTIONS (object): the files sections, by name : their kind of file,
 *     RTE_SECTIONS (string[]): the sections of those two,
 *     canDesignFiles (Function): whether the user may change a kind of file,
 *   }.
 *
 * Returns:
 *   object: { restoreVersions, showRestoreVersion, canRestoreVersion, openRestoreVersion,
 *     loadRestoreVersion, restoreCurrentText, restoreVersion }.
 */
export function useVersions({
  currentTab,
  lock,
  projectFiles,
  rteSection,
  FILE_SECTIONS,
  RTE_SECTIONS,
  canDesignFiles,
}) {
  const { t } = useI18n();

  // The file sections and the execution environments : the versions of the file open (its git history
  // in a repository, its snapshots in a local folder), read again when another one opens and after a
  // save or a push ; one picked goes into the editor, unsaved. The configuration's sections keep
  // their own Restore (the configuration backups : restore()).

  /**
   * What Restore works on in the section shown : the file or the execution environment open, with the
   * addresses its versions are read from.
   *
   * Returns:
   *   object|null: { key (what is open, as a watch compares it), versionsUrl, versionUrl (one
   *     version, its id added), params (the file's path), rte (an execution environment's) }, or null
   *     with nothing open (a new execution environment not saved yet included).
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
      const api = `${ENTRY_APIS[currentTab.value]}/${encodeURIComponent(name)}`;
      return {
        key: `${currentTab.value}:${name}`,
        versionsUrl: `${api}/versions`,
        versionUrl: `${api}/version`,
        params: {},
        rte: true,
      };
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
   * One version's text, as the dialog shows it : an execution environment's entry written as its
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
    // an execution environment : its entry, as its versions are given (its YAML tab shows its whole file)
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

  return {
    restoreVersions,
    showRestoreVersion,
    canRestoreVersion,
    openRestoreVersion,
    loadRestoreVersion,
    restoreCurrentText,
    restoreVersion,
  };
}

export default useVersions;
