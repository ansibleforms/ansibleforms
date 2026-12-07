/******************************************************************/
/*                                                                */
/*  useWholeFileYaml : a YAML file edited whole, its Visual tab   */
/*  in sync with it. The file's text is the one source of truth : */
/*  the YAML tab edits it, the Visual tab reads its entry (or     */
/*  entries) from it and writes them back into it through the     */
/*  yaml Document, its comments and the rest of the file as they  */
/*  are. Changed : its text since it was read or saved. Saved :   */
/*  the text the server wrote is the file's from then on          */
/*  (savedFile). Used by the categories' and the constants' files */
/*  (useKeyFiles) and by the execution environments (AppRteImages). */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import YAML from 'yaml';
import { savedTexts } from '@/lib/newYamlText';

/**
 * A file's texts once its save went through : as the server wrote it (the document start marker,
 * ---, given a YAML file without it), the saved text from then on ; the editor's, which shows it
 * while it still has the text sent (lib/newYamlText.js savedTexts).
 *
 * Args:
 *   sent (string): the text the save sent.
 *   shown (string): the editor's text now (what was typed during the save kept).
 *   data (object): the server's answer : { text, hash } as written, or { removed } for a file
 *     emptied and taken away.
 *
 * Returns:
 *   object: { removed: true } ; else { read: { text, hash } (as read from now on), saved (the
 *     file's text), shown (the editor's), rewritten (the server wrote otherwise than sent) }.
 */
export function savedFile(sent, shown, data) {
  if (data?.removed) return { removed: true };
  const after = savedTexts(sent, shown, data?.text);
  return {
    read: { text: after.saved, hash: data?.hash },
    saved: after.saved,
    shown: after.shown,
    rewritten: after.saved !== sent,
  };
}

/**
 * A YAML file edited whole, the entry its Visual tab edits read from it and written back into it.
 *
 * Args:
 *   options (object):
 *     text (Ref<string>, optional): the file's text now, writable (a section's buffer) ; none : its
 *       own.
 *     read (Ref<object|null>, optional): { text, hash } as the file was read or last saved, what
 *       a save sends back ; none : its own.
 *     entryOf (function): (text) => { value } of the entry the Visual tab edits, or { error } when
 *       the text holds none that reads.
 *     withEntry (function): (text, before, now) => the text with the entry written back (only
 *       what changed from before, comments kept) ; null when it cannot be written into.
 *     sameKey (function, optional): (value) => a string two entries that read the same share ;
 *       JSON by default.
 *     onRead (function, optional): (text) => called when the text changed otherwise than by
 *       writeEntry (typed in the YAML tab, a restore, the text saved) : the Visual tab reads it.
 *
 * Returns:
 *   object: { text, read, doc, dirty, entry, load, setText, writeEntry, applySaved, revert }.
 */
export function useWholeFileYaml({
  text = ref(''),
  read = ref(null),
  entryOf,
  withEntry,
  sameKey = (value) => JSON.stringify(value),
  onRead = null,
}) {
  // the text this composable last set itself (written back, read, reverted) : not read again
  let lastWritten = null;
  // the entry as last read from the text or written into it, and the text it was read from : a
  // Visual edit is a change from it, and only a change is written
  let shown;
  let shownFor = null;

  // the file's yaml Document, read once per text ; its entry as the Visual tab shows it
  const doc = computed(() => YAML.parseDocument(String(text.value ?? '')));
  const entry = computed(() => entryOf(text.value));
  // changed : the text since it was read or saved
  const dirty = computed(() => text.value !== read.value?.text);

  /**
   * The entry as last read or written : read again from the text when the text changed since.
   *
   * Returns:
   *   object: { value } or { error }.
   */
  function current() {
    if (text.value !== shownFor) {
      shown = entryOf(text.value);
      shownFor = text.value;
    }
    return shown;
  }

  /**
   * Sets the text without the Visual tab reading it through onRead (the caller reads it itself).
   *
   * Args:
   *   value (string): the text.
   */
  function setText(value) {
    lastWritten = value;
    text.value = value;
  }

  /**
   * A file read : its text as read (and its hash) and as edited.
   *
   * Args:
   *   file (object): { text, hash }.
   */
  function load(file) {
    read.value = { text: file.text, hash: file.hash };
    setText(file.text);
  }

  /**
   * Writes the Visual tab's entry back into the text, when it changed from the entry as last read
   * or written and the text reads.
   *
   * Args:
   *   now (any): the entry now.
   *
   * Returns:
   *   boolean: true when the text was written.
   */
  function writeEntry(now) {
    const was = current();
    if (was.error || doc.value.errors.length) return false;
    if (sameKey(was.value) === sameKey(now)) return false;
    const next = withEntry(text.value, was.value, now);
    if (next === null) return false;
    // what it is now, written or not : the next edit is a change from it
    shown = { value: now };
    shownFor = next;
    if (next === text.value) return false;
    setText(next);
    return true;
  }

  /**
   * The file saved : the text the server wrote is the one read from now on, and the editor's while
   * it still has the text sent (savedFile).
   *
   * Args:
   *   sent (string): the text the save sent.
   *   data (object): the server's answer ({ text, hash } or { removed }).
   *
   * Returns:
   *   object: savedFile's answer.
   */
  function applySaved(sent, data) {
    const after = savedFile(sent, text.value, data);
    if (after.removed) return after;
    read.value = after.read;
    text.value = after.shown;
    return after;
  }

  /** Puts back the text as it was read or saved (the caller reads its entry again). */
  function revert() {
    if (read.value) setText(read.value.text);
  }

  // the text changed otherwise (typed in the YAML tab, a restore, the text saved) : read again
  if (onRead) {
    watch(text, (value) => {
      if (value === lastWritten) return;
      lastWritten = value;
      onRead(value);
    });
  }

  return { text, read, doc, dirty, entry, load, setText, writeEntry, applySaved, revert };
}

export default useWholeFileYaml;
