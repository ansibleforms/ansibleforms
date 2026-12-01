/******************************************************************/
/*                                                                */
/*  The text tools of a designer section : Format, Diff, Download */
/*  and Revert of what it has open. Every section component       */
/*  (AppFormsSection, AppKeySection for the categories and the    */
/*  constants, AppProjectFiles, AppRteImages) exposes them the    */
/*  same way (tools), and the designer's toolbar calls the ones   */
/*  of the section shown without asking which section it is.     */
/*                                                                */
/******************************************************************/
import { reactive, computed } from 'vue';
import YAML from 'yaml';

/**
 * Hands a text to the browser as a YAML file to save.
 *
 * Args:
 *   text (string): the file's text ; nothing is saved without one.
 *   name (string): the file's name.
 */
export function downloadText(text, name) {
  if (!text) return;
  const blob = new Blob([text], { type: 'text/yaml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * A YAML text laid out the yaml library's way (Format).
 *
 * Args:
 *   text (string): the YAML.
 *
 * Returns:
 *   string|null: the text laid out ; null when it does not read.
 */
export function formatYaml(text) {
  try {
    return YAML.stringify(YAML.parse(text));
  } catch {
    return null;
  }
}

/**
 * The text tools of a section, as the designer's toolbar calls them : each handler, and whether
 * its button is on.
 *
 * Args:
 *   options (object):
 *     getText (function): the text Format lays out.
 *     setText (function, optional): writes the text laid out ; none : Format leaves the text as
 *       it is.
 *     diffTexts (function): { saved, current } of what is open, as read and as it is now ; null
 *       for nothing to compare.
 *     downloadFile (function): { text, name } of what Download saves ; null for nothing.
 *     revert (function): puts back what is open as it was read.
 *     canFormat, canDiff, canDownload, canRevert (function): whether each button is on.
 *
 * Returns:
 *   object: reactive { format, diff, download, revert, canFormat, canDiff, canDownload,
 *     canRevert } ; diff() gives the texts to compare (the designer's Diff dialog shows them).
 */
export function useSectionTools({
  getText,
  setText = null,
  diffTexts,
  downloadFile,
  revert,
  canFormat,
  canDiff,
  canDownload,
  canRevert,
}) {
  /** Lays out the text open (a text that does not read stays as it is). */
  function format() {
    if (!setText) return;
    const laidOut = formatYaml(getText());
    if (laidOut) setText(laidOut);
  }

  /** Saves what is open as a file on the user's computer. */
  function download() {
    const file = downloadFile();
    if (file) downloadText(file.text, file.name);
  }

  return reactive({
    format,
    diff: () => diffTexts(),
    download,
    revert: () => revert(),
    canFormat: computed(() => !!canFormat()),
    canDiff: computed(() => !!canDiff()),
    canDownload: computed(() => !!canDownload()),
    canRevert: computed(() => !!canRevert()),
  });
}

export default useSectionTools;
