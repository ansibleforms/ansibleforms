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

/**
 * Whether a text can be a part of a pattern.
 *
 * Args:
 *   text (string): what was typed.
 *
 * Returns:
 *   boolean: false for nothing, or a regular expression that does not compile.
 */
export function isPart(text) {
  try {
    return !!partsOf(text).length && !!new RegExp(text);
  } catch {
    return false;
  }
}
