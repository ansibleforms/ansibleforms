/******************************************************************/
/*                                                                */
/*  A setting that is a list of names out of a few known ones, as */
/*  its dropdown of checkboxes shows it (BsPickList) : empty or   */
/*  'all' is every one of them, 'none' none, else the names with  */
/*  commas between (EXTRAVARS_USER_FIELDS, server                 */
/*  lib/common.js userForExtravars).                              */
/*                                                                */
/******************************************************************/

/**
 * The names of a list written with commas (or spaces) between, each once.
 *
 * Args:
 *   value (string): the list.
 *
 * Returns:
 *   string[]: its names.
 */
export function listOf(value) {
  return [
    ...new Set(
      String(value ?? '')
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ];
}

/**
 * The names a value holds.
 *
 * Args:
 *   value (string): the setting's value.
 *   options (string[]): the names offered.
 *
 * Returns:
 *   string[]: those picked ; every option for all of them, none for none. A name that is not offered
 *     (written by hand) is kept, last.
 */
export function pickedOf(value, options) {
  const names = String(value ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const word = names.length === 1 ? names[0].toLowerCase() : '';
  if (!names.length || word === 'all') return [...options];
  if (word === 'none') return [];
  return [...options.filter((o) => names.includes(o)), ...new Set(names.filter((name) => !options.includes(name)))];
}

/**
 * The value that holds some names.
 *
 * Args:
 *   picked (string[]): the names.
 *   options (string[]): the names offered.
 *
 * Returns:
 *   string: '' for all of them, 'none' for none, else the names with commas between.
 */
export function valueOfPicked(picked, options) {
  if (!picked.length) return 'none';
  return options.every((o) => picked.includes(o)) ? '' : picked.join(',');
}

/**
 * The parts of a pattern : its alternatives (password|secret|token), each once. A | inside
 * brackets, or escaped, does not split.
 *
 * Args:
 *   pattern (string): the regular expression.
 *
 * Returns:
 *   string[]: its parts, in their order.
 */
export function partsOf(pattern) {
  const parts = [''];
  let depth = 0;
  let inClass = false;
  // an escaped character goes as one
  for (const c of String(pattern ?? '').match(/\\[^]|[^]/g) || []) {
    if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === '|' && !depth && !inClass) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return [...new Set(parts.filter(Boolean))];
}

// what means something to a regular expression
const SPECIAL = /[\\^$.*+?()[\]{}|]/g;

/**
 * The part of a pattern that matches a text as it is written ([low], not any of its letters).
 *
 * Args:
 *   text (string): the text.
 *   words (boolean): as a word of its own (low, not allow), else anywhere.
 *
 * Returns:
 *   string: the part.
 */
export function partOfText(text, words = false) {
  const part = String(text).replace(SPECIAL, '\\$&');
  if (!words) return part;
  // a side that is no letter, number or _ has no word to end
  return `${/^\w/.test(text) ? '\\b' : ''}${part}${/\w$/.test(text) ? '\\b' : ''}`;
}

/**
 * A part of a pattern as it is shown : the text it matches ; one that is more than a text (written
 * by hand) as it is.
 *
 * Args:
 *   part (string): the part.
 *   words (boolean): the pattern holds words of their own.
 *
 * Returns:
 *   string: what to show.
 */
export function textOfPart(part, words = false) {
  const inner = words ? part.replace(/^\\b/, '').replace(/\\b$/, '') : part;
  const text = inner.replace(/\\([\\^$.*+?()[\]{}|])/g, '$1');
  return partOfText(text, words) === part ? text : part;
}

// ------------------------------------------------------------------
// one's own lists (BsPickList's own) : how each kind is read, written, shown and typed
// ------------------------------------------------------------------
const pattern = (words) => ({
  read: partsOf,
  write: (names) => names.join('|'),
  shown: (name) => textOfPart(name, words),
  typed: (text) => [partOfText(text, words)],
  // an empty regular expression is the default again : the last one stays
  keepsOne: true,
});
const KINDS = {
  // a regular expression, its alternatives (password|secret), anywhere or as words of their own
  pattern: pattern(false),
  words: pattern(true),
  // names with commas between
  list: {
    read: listOf,
    write: (names) => names.join(','),
    shown: (name) => name,
    typed: listOf,
  },
  // paths with a colon between, one in a path escaped (server form.model.js getYttEnvDataOpts)
  paths: {
    read: (value) => [...new Set(String(value ?? '').split(/(?<!\\):/))].filter(Boolean),
    write: (names) => names.join(':'),
    shown: (name) => name.replace(/\\(.)/g, '$1'),
    typed: (text) => [text.replace(/[\\:]/g, '\\$&')],
  },
};

/**
 * A kind of list of one's own.
 *
 * Args:
 *   kind (string): pattern, words, list or paths.
 *   none (string[]): the values that mean an empty one (0 : no proxy), the first the one written.
 *
 * Returns:
 *   object: { read (value) => the names, write (names) => the value, shown (name) => what is shown,
 *     typed (text) => the names a typed text adds, keepsOne }.
 */
export function ownList(kind, none = []) {
  const own = KINDS[kind];
  return {
    ...own,
    read: (value) =>
      none.includes(
        String(value ?? '')
          .trim()
          .toLowerCase(),
      )
        ? []
        : own.read(value),
    write: (names) => (names.length ? own.write(names) : (none[0] ?? '')),
  };
}
