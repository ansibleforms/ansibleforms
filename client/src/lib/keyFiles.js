/******************************************************************/
/*                                                                */
/*  The categories and the constants over the files of their      */
/*  repository, as the designer edits them : one text a file,     */
/*  joined into the section's whole text for everything else      */
/*  (the menu preview, the warnings, the save), and the file      */
/*  each entry goes to sent with the save (homes). The server     */
/*  writes each entry to its file (lib/configKeys.js).            */
/*                                                                */
/******************************************************************/
import YAML from 'yaml';

// the two sections and their key : the categories a list (named by name), the constants a map
export const KEY_SECTIONS = Object.freeze({ Categories: 'categories', Constants: 'constants' });
export const isList = (key) => key === 'categories';

/**
 * A key's entries by name, from its value.
 *
 * Args:
 *   value (any): the parsed value (a list of categories, a map of constants).
 *   key (string): categories or constants.
 *
 * Returns:
 *   Array<[string, any]>: [name, entry] in their order ; none for a value of another shape.
 */
export function entriesOf(value, key) {
  if (isList(key)) return Array.isArray(value) ? value.map((e) => [String(e?.name ?? ''), e]) : [];
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
}

/**
 * A text's parsed value, or the reason it is not read.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   object: { value } ; { error } when it is not valid YAML.
 */
function parsed(text) {
  try {
    const doc = YAML.parseDocument(String(text ?? ''));
    if (doc.errors.length) return { error: doc.errors[0].message };
    return { value: doc.toJS() };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * The text of some entries, as the section writes them.
 *
 * Args:
 *   entries (Array<[string, any]>): [name, entry].
 *   key (string): categories or constants.
 *
 * Returns:
 *   string: the YAML text ; '' for none.
 */
export function textOf(entries, key) {
  if (!entries.length) return '';
  const value = isList(key) ? entries.map(([, e]) => e) : Object.fromEntries(entries);
  return YAML.stringify(value);
}

/**
 * A section's whole text split by file : each entry to the file homes gives it, else to the
 * fallback file. Files homes names that get no entry are kept, empty.
 *
 * Args:
 *   text (string): the section's whole text.
 *   key (string): categories or constants.
 *   homes (object): { name: file }.
 *   fallback (string): the file an entry without a home goes to.
 *   files (string[]): files to keep even when empty (the repository's own, new ones).
 *
 * Returns:
 *   object|null: { file: text } ; null when the text is not read (it stays as it is).
 */
export function splitByFile(text, key, homes, fallback, files = []) {
  const read = parsed(text);
  if (read.error) return null;
  const byFile = new Map(files.map((f) => [f, []]));
  for (const [name, entry] of entriesOf(read.value, key)) {
    const file = homes?.[name] || fallback;
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push([name, entry]);
  }
  return Object.fromEntries([...byFile].map(([file, entries]) => [file, textOf(entries, key)]));
}

/**
 * The files' texts joined into the section's whole text, in the files' order.
 *
 * Args:
 *   buffers (object): { file: text }.
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: { text } ; { error, file } when a file's text is not read (the section's text stays
 *     that file's, so the warnings name its error).
 */
export function joinFiles(buffers, key) {
  const all = [];
  for (const file of Object.keys(buffers).sort()) {
    const read = parsed(buffers[file]);
    if (read.error) return { error: read.error, file };
    all.push(...entriesOf(read.value, key));
  }
  return { text: isList(key) ? YAML.stringify(all.map(([, e]) => e)) : YAML.stringify(Object.fromEntries(all)) };
}

/**
 * The file each entry is in, as the files have them : what the save sends.
 *
 * Args:
 *   buffers (object): { file: text }.
 *   key (string): categories or constants.
 *
 * Returns:
 *   object: { name: file } ; a file not read gives none.
 */
export function homesOf(buffers, key) {
  const out = {};
  for (const file of Object.keys(buffers).sort()) {
    const read = parsed(buffers[file]);
    if (read.error) continue;
    for (const [name] of entriesOf(read.value, key)) if (name && !out[name]) out[name] = file;
  }
  return out;
}

/**
 * The names of a file's entries, for its rows in the explorer.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *
 * Returns:
 *   string[]|null: the names ; null when the text is not read.
 */
export function namesIn(text, key) {
  const read = parsed(text);
  if (read.error) return null;
  return entriesOf(read.value, key).map(([name]) => name);
}

/**
 * A file's text with an entry added at its end : a new one (a name of its own), or one moved in.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *   taken (string[]): every name the section has.
 *   moved ([string, any]|undefined): the entry moved in ; none : a new one.
 *
 * Returns:
 *   string|null: the new text ; null when the text is not read.
 */
export function withEntry(text, key, taken, moved = undefined) {
  const read = parsed(text);
  if (read.error) return null;
  const entries = entriesOf(read.value, key);
  if (moved) entries.push(moved);
  else {
    const base = isList(key) ? 'New category' : 'new_constant';
    const sep = isList(key) ? ' ' : '_';
    let name = base;
    for (let i = 2; taken.includes(name); i++) name = `${base}${sep}${i}`;
    entries.push([name, isList(key) ? { name, icon: 'folder' } : '']);
  }
  return textOf(entries, key);
}

/**
 * A file's text without an entry.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): categories or constants.
 *   name (string): the entry's name.
 *
 * Returns:
 *   object|null: { text, entry ([name, entry] taken out, or undefined) } ; null when not read.
 */
export function withoutEntry(text, key, name) {
  const read = parsed(text);
  if (read.error) return null;
  const entries = entriesOf(read.value, key);
  const at = entries.findIndex(([n]) => n === name);
  const entry = at >= 0 ? entries.splice(at, 1)[0] : undefined;
  return { text: textOf(entries, key), entry };
}
