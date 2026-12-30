'use strict';
// The YAML files of the repository-backed objects (lib/repoObjects/engine.js) : the types' keys of
// a file (a list of objects under each, or one map), an entry of a list or a type's map written
// back with only the fields the app changed - the keys it does not know, the other entries and
// keys of the file, their comments and their order kept as the file has them, a new key put at
// its place in the type's key order. Every list and map the app writes is in block style ("- "
// items, one key a line), never flow ([a, b], {a: 1}) ; a flow one of the file the edit leaves as
// it is stays as written. Pure, no database : the schedules (lib/scheduleFiles.js), the roles,
// categories and constants (lib/configKeys.js) and every other object type write through these.
import fs from "fs";
import path from "path";
import { AsyncLocalStorage } from "async_hooks";
import YAML from "yaml";

// ===========================================================================
// CONSTANTS
// ===========================================================================

// an object's file : yaml
export const YAML_FILE = /\.(yaml|yml)$/i;

// the flow collections ([a, b], {a: 1}) of the documents parsed by parseDocument, each with its
// value as it was parsed (as JSON) : one still holding that value is the file's own, written as the
// file has it ; any other the app wrote, written in block style (blockWhereWritten)
const PARSED_FLOW = new WeakMap();

// the documents parsed by parseDocument whose flow collections are written padded ([ a, b ]) or
// not ([a, b]) : a flow collection kept on a line the edit rewrites is written as the file writes
// them
const FLOW_PADDING = new WeakMap();

// a document start marker (---) on its own or followed by a space, a tab or a comment, after the
// byte order mark, the empty lines, the comments and the directives (%YAML 1.2) above it ; a
// line's text never takes its \r, so each line is matched one way only (no slow backtracking)
const DOC_START = /^\uFEFF?(?:[ \t]*(?:#[^\r\n]*)?\r?\n|%[^\r\n]*\r?\n)*---(?:[ \t]|\r?\n|$)/;

// the writes made in withoutSaveMarker : no user's save (a backup restored), their files keep the
// start they have (yamlTextLike), never given the document start marker for it (savedYamlText)
const NOT_SAVED = new AsyncLocalStorage();

// a ytt template : a line starting (after spaces) with #@, the test the settings pages, the
// designer and the health page use
const YTT_DIRECTIVE = /^\s*#@/m;

// ===========================================================================
// THE FILE : ITS START (---)
// ===========================================================================

/**
 * Whether a configuration's text is a ytt template.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   boolean: true when a line of it is a ytt directive.
 */
export const isTemplate = (text) => YTT_DIRECTIVE.test(String(text ?? ""));

/**
 * Whether a YAML text starts its document with the start marker (---), as Ansible and yamllint
 * want it : comments, empty lines and directives may come before it.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function hasYamlStart(text) {
  return DOC_START.test(String(text ?? ""));
}

/**
 * The text of a YAML file the app creates : it starts with the document start marker (---), as
 * Ansible and yamllint want it ; a text that has one already is left as it is. Never the end
 * marker (...). An existing file a user's save changes gets it as well (savedYamlText).
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   string: the text, starting with '---'.
 */
export function newYamlText(text) {
  const body = String(text ?? "");
  return hasYamlStart(body) ? body : `---\n${body}`;
}

/**
 * The text of a YAML file a user's save writes (a file saved whole in the Designer, an entry edited
 * in a Visual tab or a settings page, the forms of a file changed) : a text that changes the file
 * starts with the document start marker (---), added on the first line when it has none, after its
 * byte order mark, with its own line end (CRLF kept) ; never the end marker (...). A text the same
 * as the file's is the file's, byte for byte (the caller writes nothing then), and a ytt template
 * is left as written. Writes that are no user's save (withoutSaveMarker) keep the file's start.
 *
 * Args:
 *   text (string): the file's new text.
 *   before (string|null|undefined): the file's text before ; null or undefined : a new file.
 *
 * Returns:
 *   string: the text to write.
 */
export function savedYamlText(text, before = null) {
  const next = String(text ?? "");
  // no user's save (withoutSaveMarker) : the start the file has kept, a new file given it
  if (NOT_SAVED.getStore()) return yamlTextLike(next, before);
  // step 1 : nothing changed, or a ytt template (before or now) : as it is
  if (before !== null && before !== undefined && next === String(before)) return next;
  if (isTemplate(next) || isTemplate(before)) return next;
  if (hasYamlStart(next)) return next;
  // step 2 : the marker on the first line, after the byte order mark, with the text's line end
  const bom = next.startsWith("\uFEFF") ? "\uFEFF" : "";
  const eol = /\r\n/.test(next) ? "\r\n" : "\n";
  return `${bom}---${eol}${next.slice(bom.length)}`;
}

/**
 * Runs writes that are no user's save (a backup restored : the files as the backup has them) : the
 * files they change keep the start they have, with or without the document start marker, a new
 * one given it (savedYamlText answers as yamlTextLike while it runs).
 *
 * Args:
 *   fn (function): the writes ; sync or async, what it gives back given back.
 *
 * Returns:
 *   any: what fn gives back (its promise for an async one).
 */
export function withoutSaveMarker(fn) {
  return NOT_SAVED.run(true, fn);
}

/**
 * The text of a YAML file the app rewrites whole (not entry by entry) : a new file (none before)
 * starts with the document start marker (newYamlText), an existing one keeps the start it had,
 * the marker when it had it, none when it had none.
 *
 * Args:
 *   text (string): the file's new text.
 *   before (string|null|undefined): the file's text before ; null, undefined or empty : a new
 *     file.
 *
 * Returns:
 *   string: the text to write.
 */
export function yamlTextLike(text, before) {
  // none before, or an empty one : a new file
  if (before === null || before === undefined || !String(before).trim() || hasYamlStart(before)) return newYamlText(text);
  return String(text ?? "");
}

// ===========================================================================
// THE FILE : PARSED
// ===========================================================================

/**
 * A collection's value, as JSON : what tells a flow collection the app changed from one it left as
 * it was.
 *
 * Args:
 *   doc (YAML.Document): the document, its aliases resolved in.
 *   node (YAMLMap|YAMLSeq): the collection.
 *
 * Returns:
 *   string|null: its value as JSON ; null when it cannot be resolved (too many aliases).
 */
function valueJson(doc, node) {
  try {
    return JSON.stringify(node.toJS(doc));
  } catch {
    return null;
  }
}

/**
 * A file's text parsed as the app edits it : each of its flow collections remembered with its
 * value, so that the text written (editedText) keeps the ones the edit leaves as they are and writes
 * every other list and map in block style.
 *
 * Args:
 *   text (string): the file's text.
 *   options (object): the YAML parser's options.
 *
 * Returns:
 *   YAML.Document: the document.
 */
export function parseDocument(text, options = undefined) {
  const source = String(text ?? "");
  const doc = YAML.parseDocument(source, options);
  if (!doc.errors.length) {
    YAML.visit(doc, {
      Collection(_, node) {
        if (!node.flow) return;
        PARSED_FLOW.set(node, valueJson(doc, node));
        // the first one holding something tells how the file pads them
        if (!FLOW_PADDING.has(doc) && node.items.length && node.range) FLOW_PADDING.set(doc, /^[[{][ \t]/.test(source.slice(node.range[0])));
      },
    });
  }
  return doc;
}

/**
 * A node put into a document as another text writes it (a key the configuration shows as its file
 * has it) : its flow collections taken as parsed (parseDocument), kept as they are written.
 *
 * Args:
 *   doc (YAML.Document): the document it is in now.
 *   node (YAML.Node): the node.
 *
 * Returns:
 *   YAML.Node: the same node.
 */
export function keptAsParsed(doc, node) {
  if (YAML.isNode(node)) {
    YAML.visit(node, {
      Collection(_, n) {
        if (n.flow) PARSED_FLOW.set(n, valueJson(doc, n));
      },
    });
  }
  return node;
}

/**
 * The lists and maps the app writes, in block style ("- " items, one key a line), never as flow
 * ([a, b], {a: 1}) : a flow collection of the file the edit left as it was (its value the one
 * parsed, parseDocument) is kept as the file has it ; one the edit changed, one holding a node the
 * app wrote, and one the app made, are written in block style (an empty one is [] or {}, the only
 * way YAML writes it, on its key's line).
 *
 * Args:
 *   doc (YAML.Document): the document, edited.
 *
 * Returns:
 *   YAML.Document: the same document.
 */
function blockWhereWritten(doc) {
  YAML.visit(doc, {
    Collection(_, node) {
      // an empty one : [] or {} whatever its style, on its key's line (its comment after it)
      if (!node.items.length) {
        node.flow = true;
        return;
      }
      if (!node.flow) return;
      if (PARSED_FLOW.has(node) && PARSED_FLOW.get(node) === valueJson(doc, node)) return;
      node.flow = false;
    },
  });
  return doc;
}

/**
 * The text of a document the app wrote : its lists and maps in block style (blockWhereWritten), no
 * line folded, a flow collection of the file it keeps padded as the file pads them.
 *
 * Args:
 *   doc (YAML.Document): the document.
 *
 * Returns:
 *   string: its text.
 */
export function writtenText(doc) {
  return blockWhereWritten(doc).toString({ lineWidth: 0, flowCollectionPadding: FLOW_PADDING.get(doc) ?? true });
}

// ===========================================================================
// THE FILE : WRITTEN
// ===========================================================================

/**
 * The plain key of a map's pair.
 *
 * Args:
 *   pair (Pair): the pair.
 *
 * Returns:
 *   any: its key.
 */
const keyOf = (pair) => (YAML.isScalar(pair.key) ? pair.key.value : pair.key);

/**
 * Sets a key of a map, a key that is not there yet put at its place in a key order among the keys
 * there ; whatever else the map holds (and its comments) left as it is.
 *
 * Args:
 *   doc (YAML.Document): the document.
 *   map (YAMLMap): the map.
 *   key (string): the key.
 *   value (any): the value.
 *   keyOrder (string[]): the order a new key is put in (none : at the end).
 */
export function setKey(doc, map, key, value, keyOrder = []) {
  if (map.has(key)) {
    const pair = map.items.find((p) => keyOf(p) === key);
    const node = doc.createNode(value);
    // the comment before the old value stays with the key
    if (pair?.value?.commentBefore) node.commentBefore = pair.value.commentBefore;
    if (pair?.value?.comment) node.comment = pair.value.comment;
    pair.value = node;
    return;
  }
  const pair = doc.createPair(key, value);
  const rank = keyOrder.indexOf(key);
  let at = map.items.length;
  if (rank >= 0) {
    // after the last key ranked before it, else before the first ranked after it
    let lastBefore = -1;
    let firstAfter = -1;
    map.items.forEach((p, i) => {
      const r = keyOrder.indexOf(keyOf(p));
      if (r < 0) return;
      if (r < rank) lastBefore = i;
      else if (r > rank && firstAfter < 0) firstAfter = i;
    });
    if (lastBefore >= 0) at = lastBefore + 1;
    else if (firstAfter >= 0) at = firstAfter;
  }
  // first in its map : below the map's leading comment, which the writer gives the key it was above
  if (at === 0 && YAML.isNode(map.items[0]?.key) && map.items[0].key.commentBefore) {
    pair.key = YAML.isNode(pair.key) ? pair.key : doc.createNode(pair.key);
    pair.key.commentBefore = map.items[0].key.commentBefore;
    pair.key.spaceBefore = map.items[0].key.spaceBefore;
    map.items[0].key.commentBefore = undefined;
    map.items[0].key.spaceBefore = undefined;
  }
  map.items.splice(at, 0, pair);
}

/**
 * A line as two are compared to tell an untouched line : its trailing spaces left out, and the
 * spaces before its inline comment as one (the YAML writer re-spaces them) - those inside a quoted
 * value kept, a value changed only there is a changed line.
 *
 * Args:
 *   line (string): the line.
 *
 * Returns:
 *   string: the line compared.
 */
function comparedLine(line) {
  const text = line.replace(/\s+$/, "");
  const at = commentAt(text);
  return at < 0 ? flowUnpadded(text) : `${flowUnpadded(text.slice(0, at).replace(/[ \t]+$/, ""))} ${text.slice(at)}`;
}

/**
 * A line's flow collections without their spacing, outside its quoted values : the writer pads
 * them ([ops@x] written [ ops@x ], [a,b] written [ a, b ]), a line changed only there is untouched.
 *
 * Args:
 *   text (string): the line, without its inline comment.
 *
 * Returns:
 *   string: the line, no space after [ { or a comma, none before ] }.
 */
function flowUnpadded(text) {
  if (!/[[{]/.test(text)) return text;
  let out = "";
  let quote = null;
  let last = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (quote === '"' && c === "\\") out += text[++i] ?? "";
      else if (quote === "'" && c === "'" && text[i + 1] === "'") out += text[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if ((c === '"' || c === "'") && (last === "" || /[:\-[{,]/.test(last))) quote = c;
    // a space after an opening bracket or a comma, or before a closing one : left out
    if (/[ \t]/.test(c) && (/[[{,]/.test(last) && /[[{,]/.test(out.slice(-1)) || /^[ \t]*[\]}]/.test(text.slice(i)))) continue;
    out += c;
    if (!/[ \t]/.test(c)) last = c;
  }
  return out;
}

/**
 * Where a line's inline comment starts : a # after a space, outside a quoted value (a quote opens
 * a value only where a value starts : the line's start, after a colon, a dash, a bracket or a
 * comma) - a # inside "a  #b" is the value's, its spaces never taken for the comment's.
 *
 * Args:
 *   line (string): the line.
 *
 * Returns:
 *   number: the index of its #, -1 when it has no comment.
 */
function commentAt(line) {
  let quote = null;
  let last = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (c === "'" && line[i + 1] === "'") i++;
      else if (c === "'") quote = null;
      continue;
    }
    if ((c === '"' || c === "'") && (last === "" || /[:\-[{,]/.test(last))) quote = c;
    else if (c === "#" && (i === 0 || /[ \t]/.test(line[i - 1]))) return i;
    if (!/[ \t]/.test(c)) last = c;
  }
  return -1;
}

/**
 * A changed line given the spacing of its inline comment as the line it replaces had it : the
 * same comment after the new value, as far from it as before.
 *
 * Args:
 *   line (string): the line as written now.
 *   old (string): the line it replaces.
 *
 * Returns:
 *   string: the line, its comment spaced as before (as it is when the comment is not the same).
 */
function withCommentSpacing(line, old) {
  const was = commentAt(old);
  const now = commentAt(line);
  if (was < 1 || now < 1) return line;
  const comment = old.slice(was).replace(/\s+$/, "");
  if (line.slice(now).replace(/\s+$/, "") !== comment) return line;
  const gap = old.slice(0, was).match(/[ \t]+$/)[0];
  return line.slice(0, now).replace(/[ \t]+$/, "") + gap + comment;
}

/**
 * The text the YAML writer gives a file, with every line it did not change as the file had it,
 * byte for byte (the writer re-spaces inline comments and drops trailing spaces on every line),
 * and a changed line keeping the spacing of its comment. The lines are matched as a diff matches
 * them (the longest common sequence of lines compared by comparedLine) ; a changed line takes the
 * comment spacing of the line it replaces : the one of the same key, else the one at its place.
 *
 * Args:
 *   original (string): the file's text before the edit.
 *   rendered (string): the text the writer gives it after the edit.
 *
 * Returns:
 *   string: the text to write.
 */
export function keepUntouchedLines(original, rendered) {
  const a = String(original ?? "").split("\n");
  const b = String(rendered ?? "").split("\n");
  const ka = a.map(comparedLine);
  const kb = b.map(comparedLine);
  // the lines kept, as the longest common sequence pairs them
  const pairs = commonLines(ka, kb);
  const out = [];
  let i = 0;
  let j = 0;
  // the lines replaced and their replacements, since the last line kept
  let gone = [];
  let added = [];
  // a changed line paired with the line it replaces : the one of the same key, else the one at
  // its place when as many lines are replaced as written
  const keyOfLine = (line) => (line.match(/^\s*(?:-\s+)?[^\s:#][^:#]*:(?=\s|$)/) || [null])[0];
  const flush = () => {
    const free = gone.map(() => true);
    added.forEach((line, k) => {
      let at = keyOfLine(line) === null ? -1 : gone.findIndex((g, x) => free[x] && keyOfLine(g) === keyOfLine(line));
      if (at < 0 && added.length === gone.length && free[k]) at = k;
      if (at >= 0) free[at] = false;
      out.push(at >= 0 ? withCommentSpacing(line, gone[at]) : line);
    });
    gone = [];
    added = [];
  };
  for (const [pi, pj] of [...pairs, [a.length, b.length]]) {
    while (i < pi) gone.push(a[i++]);
    while (j < pj) added.push(b[j++]);
    flush();
    if (pi < a.length) {
      out.push(a[i++]);
      j++;
    }
  }
  return out.join("\n");
}

/**
 * The longest common sequence of two lists of lines, as the pairs of the lines it keeps, in order -
 * in memory linear in their length (Hirschberg : each half's lengths, one row at a time), the
 * lines the two share at their start and their end paired first.
 *
 * Args:
 *   ka (string[]): the lines of one, as compared.
 *   kb (string[]): the lines of the other.
 *
 * Returns:
 *   number[][]: [index in ka, index in kb] for each line kept.
 */
function commonLines(ka, kb) {
  const pairs = [];
  // the lengths of the common sequences of ka[a0..a1) with each kb[b0..b0+k), one row kept
  const forward = (a0, a1, b0, b1) => {
    let row = new Int32Array(b1 - b0 + 1);
    let next = new Int32Array(b1 - b0 + 1);
    for (let i = a0; i < a1; i++) {
      for (let j = b0; j < b1; j++) next[j - b0 + 1] = ka[i] === kb[j] ? row[j - b0] + 1 : Math.max(row[j - b0 + 1], next[j - b0]);
      [row, next] = [next, row];
    }
    return row;
  };
  // the same from the ends : with each kb[b0+k..b1)
  const backward = (a0, a1, b0, b1) => {
    let row = new Int32Array(b1 - b0 + 1);
    let next = new Int32Array(b1 - b0 + 1);
    for (let i = a1 - 1; i >= a0; i--) {
      for (let j = b1 - 1; j >= b0; j--) next[j - b0] = ka[i] === kb[j] ? row[j - b0 + 1] + 1 : Math.max(row[j - b0], next[j - b0 + 1]);
      [row, next] = [next, row];
    }
    return row;
  };
  const walk = (a0, a1, b0, b1) => {
    const tail = [];
    while (a0 < a1 && b0 < b1 && ka[a0] === kb[b0]) pairs.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && ka[a1 - 1] === kb[b1 - 1]) tail.unshift([--a1, --b1]);
    if (a1 - a0 === 1) {
      for (let j = b0; j < b1; j++) {
        if (ka[a0] === kb[j]) {
          pairs.push([a0, j]);
          break;
        }
      }
    } else if (a0 < a1 && b0 < b1) {
      const mid = (a0 + a1) >> 1;
      const left = forward(a0, mid, b0, b1);
      const right = backward(mid, a1, b0, b1);
      let cut = b0;
      for (let k = b0; k <= b1; k++) if (left[k - b0] + right[k - b0] > left[cut - b0] + right[cut - b0]) cut = k;
      walk(a0, mid, b0, cut);
      walk(mid, a1, cut, b1);
    }
    pairs.push(...tail);
  };
  walk(0, ka.length, 0, kb.length);
  return pairs;
}

/**
 * A document edited in place, as its file's new text : the writer's text (writtenText : what the
 * edit wrote in block style), every line the edit did not change kept as the file had it
 * (keepUntouchedLines), its byte order mark and its CRLF line ends kept.
 *
 * Args:
 *   doc (YAML.Document): the document, edited.
 *   original (string): the file's text before the edit.
 *   saved (boolean): the text is written (a user's save) : when it changes the file, it starts
 *     with the document start marker (savedYamlText) ; false : only shown, as the file starts.
 *
 * Returns:
 *   string: the text to write.
 */
export function editedText(doc, original, saved = true) {
  // step 1 : its byte order mark and its line ends (CRLF) as the file has them, every line alike
  const text = String(original ?? "");
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = /\r\n/.test(text);
  const lines = keepUntouchedLines(text.slice(bom.length).replace(/\r\n/g, "\n"), writtenText(doc));
  const edited = bom + (crlf ? lines.replace(/\n/g, "\r\n") : lines);
  // step 2 : a file the edit changes is saved by the user : it starts with the document start
  // marker (savedYamlText) ; a text only shown stays as the file has it
  return saved ? savedYamlText(edited, text) : edited;
}

/**
 * Whether two plain values are the same (a changed field only is written, so a file the app
 * saves with nothing changed stays byte for byte).
 *
 * Args:
 *   a (any): one.
 *   b (any): the other.
 *
 * Returns:
 *   boolean: true when they are.
 */
export function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Writes the fields an app edit changed into a map file : each key of `edits` set (a new one at
 * its place in the key order), a key whose edit is undefined removed ; the rest of the file - the
 * keys the app does not know, its comments, its order - kept.
 *
 * Args:
 *   text (string): the file's text.
 *   edits (object): { key: value } ; undefined removes the key.
 *   keyOrder (string[]): the type's key order.
 *
 * Returns:
 *   string: the file's new text.
 *
 * Raises:
 *   Error: the file is not valid YAML, or not a map.
 */
export function updateMapFile(text, edits, keyOrder = []) {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`not valid YAML: ${doc.errors[0].message}`);
  if (!YAML.isMap(doc.contents)) throw new Error("the file is not a YAML dictionary");
  const map = doc.contents;
  // an empty map ({}) : its keys written one below the other, never all on one line
  if (!map.items.length) map.flow = false;
  for (const [key, value] of Object.entries(edits)) {
    if (value === undefined) map.delete(key);
    else setKey(doc, map, key, value, keyOrder);
  }
  return editedText(doc, text);
}

/**
 * A new map file : its keys in the type's key order, the others after them as given, the file
 * starting with the document start marker (newYamlText).
 *
 * Args:
 *   obj (object): the fields.
 *   keyOrder (string[]): the type's key order.
 *
 * Returns:
 *   string: the file's text.
 */
export function newMapFile(obj, keyOrder = []) {
  const rank = (k) => (keyOrder.includes(k) ? keyOrder.indexOf(k) : keyOrder.length);
  const sorted = Object.fromEntries(Object.entries(obj).sort(([a], [b]) => rank(a) - rank(b)));
  return newYamlText(YAML.stringify(sorted, { lineWidth: 0 }));
}

/**
 * Reads a map file as a plain object.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   object: { errors (string[]), object (the map, null when refused) }.
 */
export function parseMapFile(text) {
  const doc = YAML.parseDocument(String(text ?? ""), { prettyErrors: false });
  if (doc.errors.length) return { errors: [`not valid YAML: ${doc.errors[0].message}`], object: null };
  if (!YAML.isMap(doc.contents)) return { errors: ["the file is not a YAML dictionary"], object: null };
  // its aliases expanded : too many (an alias bomb) is refused, said, never thrown
  try {
    return { errors: [], object: doc.contents.toJS(doc) || {} };
  } catch (e) {
    return { errors: [`not valid YAML: ${e.message || e}`], object: null };
  }
}

// ===========================================================================
// THE PATHS OF A REPOSITORY
// ===========================================================================

/**
 * The absolute path of a file a file names beside it (a logo or icon image : logo.png,
 * images/logo.png, ../images/logo.png), relative to the folder it is named from, checked to be
 * inside a root - that folder itself (the seed file's folder), or the repository the file is in -
 * and to stay in it once its links are followed (staysIn) : a link in a repository never reads nor
 * writes the server's files.
 *
 * Args:
 *   dir (string): the folder it is named from (the folder of the file naming it).
 *   name (string): its path, relative to it.
 *   root (string|null): the repository's working tree it must be in ; none : inside dir.
 *
 * Returns:
 *   string: the path.
 *
 * Raises:
 *   Error: a path that leads outside the root, a link too.
 */
export function fileBeside(dir, name, root = null) {
  const base = path.resolve(root || dir || ".");
  const abs = path.resolve(dir || ".", String(name));
  if (!abs.startsWith(base + path.sep) || !staysIn(base, abs)) throw new Error(root ? `'${name}' is not a file of the repository` : `'${name}' is not a file beside it`);
  return abs;
}

/**
 * The absolute path of a YAML file of a repository, checked to be inside it and to stay in it once
 * its links are followed (staysIn), and to be no hidden one (its .git folder).
 *
 * Args:
 *   repoDir (string): the repository's working tree.
 *   repoFile (string): the file, relative to it (credentials.yaml, settings/app.yml).
 *
 * Returns:
 *   string: the path.
 *
 * Raises:
 *   Error: a file outside the repository, a hidden one, or no YAML file.
 */
export function fileInRepository(repoDir, repoFile) {
  const rel = String(repoFile || "");
  const abs = path.resolve(repoDir, rel);
  const parts = path.relative(repoDir, abs).split(path.sep);
  if (!rel || !abs.startsWith(path.resolve(repoDir) + path.sep) || parts.some((p) => p.startsWith(".")) || !YAML_FILE.test(abs) || !staysIn(repoDir, abs)) {
    throw new Error(`'${repoFile}' is not a YAML file of the repository`);
  }
  return abs;
}

/**
 * Whether a path stays in a folder once its links are followed : the path itself when it is there
 * (a link that leads nowhere does not), else the nearest folder above it that is (the file will be
 * made there). A link in a repository - its folder, or its file - that leads outside it is never
 * read nor written through.
 *
 * Args:
 *   root (string): the folder (a repository's working tree).
 *   abs (string): the path, inside it as written.
 *
 * Returns:
 *   boolean: true when it stays in it.
 */
export function staysIn(root, abs) {
  try {
    const base = fs.realpathSync(root);
    let probe = abs;
    for (;;) {
      let there = true;
      try {
        fs.lstatSync(probe);
      } catch {
        there = false;
      }
      if (there) break;
      const up = path.dirname(probe);
      if (up === probe) return false;
      probe = up;
    }
    const real = fs.realpathSync(probe);
    return real === base || real.startsWith(base + path.sep);
  } catch {
    return false;
  }
}

/**
 * Whether a path is one of a repository's own files once its links are followed : in its checkout
 * (staysIn), and never in its .git folder. git runs what that folder says (its config names
 * commands, its hooks are commands), so a file written there would run on the server.
 *
 * Args:
 *   checkout (string): the repository's checkout (Repo.checkoutOf).
 *   abs (string): the path, inside it as written ; it need not be there yet.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function isRepositoryFile(checkout, abs) {
  if (!staysIn(checkout, abs)) return false;
  // the part of the path that is there, as the disk has it, then the rest as it is written
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const real = path.join(fs.realpathSync(probe), path.relative(probe, abs));
  return !path.relative(fs.realpathSync(checkout), real).split(path.sep).includes(".git");
}

// ===========================================================================
// A TYPE'S KEY IN A FILE
// ===========================================================================
// A file holds a type under its key : a list of objects, each found by its name (credentials:), or
// one map (defaults:). An entry is read, edited field by field, added and removed, the key's map
// edited, the rest of the file - the other keys and entries, their comments - kept.

/**
 * A file's document, its contents a map : an empty text (or one of comments only) an empty map.
 *
 * Args:
 *   text (string): the file's text ('' for a new one).
 *
 * Returns:
 *   YAML.Document: the document.
 *
 * Raises:
 *   Error: not valid YAML, or not a map.
 */
function mapDocument(text) {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`not valid YAML: ${doc.errors[0].message}`);
  if (doc.contents === null || doc.contents === undefined || (YAML.isScalar(doc.contents) && (doc.contents.value === null || doc.contents.value === undefined))) {
    doc.contents = doc.createNode({});
  }
  if (!YAML.isMap(doc.contents)) throw new Error("the file is not a YAML dictionary");
  // an empty map ({}) : its keys written one below the other, never all on one line
  if (!doc.contents.items.length) doc.contents.flow = false;
  return doc;
}

/**
 * The list of a type's key in a file, made when the file has none (or the key with nothing after
 * it : credentials:).
 *
 * Args:
 *   doc (YAML.Document): the file's document (mapDocument).
 *   key (string): the type's key.
 *
 * Returns:
 *   YAMLSeq: the list.
 *
 * Raises:
 *   Error: the key holds no list.
 */
function listOf(doc, key) {
  const value = doc.contents.get(key, true);
  if (!doc.contents.has(key) || (YAML.isScalar(value) && (value.value === null || value.value === undefined))) doc.contents.set(key, doc.createNode([]));
  const seq = doc.contents.get(key, true);
  if (!YAML.isSeq(seq)) throw new Error(`'${key}' must be a list`);
  // an empty list ([]) : its entries written one below the other, never all on one line
  if (!seq.items.length) seq.flow = false;
  return seq;
}

/**
 * The entry of a name in a list : its map, or none ; names compared as the tables compare them
 * (case does not count), a name given by an alias (name: *n) compared by the value it stands for.
 *
 * Args:
 *   seq (YAMLSeq): the list.
 *   name (string): the entry's name.
 *   nameField (string): the field an entry is named by (a disclaimer version's : version).
 *   doc (YAML.Document): the document, its aliases resolved in.
 *
 * Returns:
 *   YAMLMap|undefined: the entry.
 */
function entryOf(seq, name, nameField = "name", doc = null) {
  const key = String(name ?? "").trim().toLowerCase();
  // a field of an entry's map, its alias resolved
  const fieldOf = (item, field) => {
    let node = item.get(field, true);
    if (YAML.isAlias(node)) node = doc ? node.resolve(doc) : undefined;
    return YAML.isScalar(node) ? node.value : node;
  };
  // its name : a field's value, or what the type's function makes of its fields (a user's type
  // and username)
  const nameOf = (item) => (typeof nameField === "function" ? nameField((field) => fieldOf(item, field)) : fieldOf(item, nameField));
  return seq.items.find((item) => YAML.isMap(item) && String(nameOf(item) ?? "").trim().toLowerCase() === key);
}

/**
 * The anchors set in a node and inside it (&u), each with the value it stands for now : what the
 * aliases to them (*u) elsewhere in the file must keep once that node is changed or removed
 * (keepAliases).
 *
 * Args:
 *   doc (YAML.Document): the document.
 *   node (YAML.Node): the node (an entry about to be edited or removed).
 *
 * Returns:
 *   Map: anchor name -> { value (its value, aliases resolved), json (that value as JSON) } ; one
 *     whose value cannot be resolved (too many aliases) left out.
 */
function anchorsIn(doc, node) {
  const out = new Map();
  YAML.visit(node, {
    Node(_, n) {
      if (!n.anchor || YAML.isAlias(n)) return;
      try {
        const value = n.toJS(doc);
        out.set(n.anchor, { value, json: JSON.stringify(value) });
      } catch {
        // an alias bomb : never copied
      }
    },
  });
  return out;
}

/**
 * Keeps the aliases to the anchors of a node changed or removed (anchorsIn, read before) : each
 * alias whose anchor is gone, or stands for another value now, made a copy of the value it stood
 * for - the entries that used it keep their values, the file stays valid YAML (no alias left
 * without its anchor).
 *
 * Args:
 *   doc (YAML.Document): the document, changed.
 *   anchors (Map): anchorsIn's, read before the change.
 */
function keepAliases(doc, anchors) {
  if (!anchors.size) return;
  const now = new Map();
  YAML.visit(doc, {
    Node(_, n) {
      if (n.anchor && !YAML.isAlias(n) && anchors.has(n.anchor)) now.set(n.anchor, n);
    },
  });
  const changed = new Set();
  for (const [name, { json }] of anchors) {
    const node = now.get(name);
    let same;
    try {
      same = !!node && JSON.stringify(node.toJS(doc)) === json;
    } catch {
      same = false;
    }
    if (!same) changed.add(name);
  }
  if (!changed.size) return;
  YAML.visit(doc, {
    Alias(_, alias) {
      if (changed.has(alias.source)) return doc.createNode(anchors.get(alias.source).value);
    },
  });
}

/**
 * Applies edits to a map : each key set (a new one at its place in the key order), a key whose edit
 * is undefined removed.
 *
 * Args:
 *   doc (YAML.Document): the document.
 *   map (YAMLMap): the map.
 *   edits (object): { key: value } ; undefined removes the key.
 *   keyOrder (string[]): the order a new key is put in.
 */
export function applyEdits(doc, map, edits, keyOrder = []) {
  if (!map.items.length) map.flow = false;
  for (const [k, value] of Object.entries(edits)) {
    if (value === undefined) map.delete(k);
    else setKey(doc, map, k, value, keyOrder);
  }
}

/**
 * Whether a file holds an entry of a name under a type's key.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): the type's key.
 *   name (string): the entry's name.
 *   nameField (string): the field an entry is named by.
 *
 * Returns:
 *   boolean: true when it does (false for a file that cannot be read).
 */
export function hasListEntry(text, key, name, nameField = "name") {
  try {
    const doc = mapDocument(text);
    const seq = doc.contents.get(key, true);
    return YAML.isSeq(seq) && !!entryOf(seq, name, nameField, doc);
  } catch {
    return false;
  }
}

/**
 * Edits an entry of a type's list in a file : mutate changes its map in place ; an entry not there
 * is added whole when `whole` is given.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): the type's key.
 *   name (string): the entry's name (before the edit).
 *   mutate (function): (doc, map) => changes the entry's map.
 *   opts (object): { nameField (the field an entry is named by), whole (the entry, added at the
 *     list's end when it is not there), keyOrder (its keys' order) }.
 *
 * Returns:
 *   string: the file's new text (the same text when nothing changed).
 *
 * Raises:
 *   Error: the file is not a map of valid YAML, or its key no list.
 */
export function editListEntry(text, key, name, mutate, opts = {}) {
  const doc = mapDocument(text);
  const seq = listOf(doc, key);
  const entry = entryOf(seq, name, opts.nameField, doc);
  if (entry) {
    // what another entry takes from it by an alias : kept as it was
    const anchors = anchorsIn(doc, entry);
    mutate(doc, entry);
    keepAliases(doc, anchors);
  } else if (opts.whole) seq.items.push(doc.createNode(sortedByOrder(opts.whole, opts.keyOrder || [])));
  else return text;
  // a new file (none, or an empty one) : it starts with the document start marker (newYamlText)
  return String(text ?? "").trim() ? editedText(doc, text) : newYamlText(writtenText(doc));
}

/**
 * Adds entries to a type's list in a file, at its end (the key made at the file's end when the
 * file has none) ; one whose name is there already left as it is, its name put in skipped for the
 * caller to say.
 *
 * Args:
 *   text (string): the file's text ('' for a new one).
 *   key (string): the type's key.
 *   entries (object[]): the entries.
 *   keyOrder (string[]): the type's key order.
 *   nameField (string): the field an entry is named by.
 *   skipped (string[]): filled with the names of the entries not added (an entry of that name is
 *     there already).
 *
 * Returns:
 *   string: the file's new text.
 *
 * Raises:
 *   Error: the file is not a map of valid YAML, or its key no list.
 */
/**
 * The name an entry gives (a plain map, as read or about to be written) : its name field's value,
 * or what a type's function makes of its fields - a user is named by its type and its username
 * (lib/repoObjects/users.js).
 *
 * Args:
 *   entry (object): the entry.
 *   nameField (string|function): the field an entry is named by, or (get) => its name, get(field)
 *     giving a field's value.
 *
 * Returns:
 *   any: the name (undefined when the entry gives none).
 */
export function entryName(entry, nameField = "name") {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  return typeof nameField === "function" ? nameField((field) => entry[field]) : entry[nameField];
}

export function appendListEntries(text, key, entries, keyOrder = [], nameField = "name", skipped = []) {
  const doc = mapDocument(text);
  const seq = listOf(doc, key);
  for (const entry of entries) {
    const name = entryName(entry, nameField);
    if (!entryOf(seq, name, nameField, doc)) seq.items.push(doc.createNode(sortedByOrder(entry, keyOrder)));
    else skipped.push(name);
  }
  // a new file (none, or an empty one) : it starts with the document start marker (newYamlText)
  return String(text ?? "").trim() ? editedText(doc, text) : newYamlText(writtenText(doc));
}

/**
 * Removes an entry of a type's list in a file, the comment right above it with it ; the key goes
 * when its list is left empty.
 *
 * Args:
 *   text (string): the file's text.
 *   key (string): the type's key.
 *   name (string): the entry's name.
 *   nameField (string): the field an entry is named by.
 *
 * Returns:
 *   object: { text (the file's new text ; the same when the entry is not there), empty (true : the
 *     file holds no key any more - it is removed) }.
 */
export function removeListEntry(text, key, name, nameField = "name") {
  let doc;
  try {
    doc = mapDocument(text);
  } catch {
    return { text, empty: false };
  }
  const seq = doc.contents.get(key, true);
  const entry = YAML.isSeq(seq) ? entryOf(seq, name, nameField, doc) : null;
  if (!entry) return { text, empty: false };
  // what another entry takes from it by an alias : a copy of it left there
  const anchors = anchorsIn(doc, entry);
  const at = seq.items.indexOf(entry);
  // the comment right above the first entry is the list's to the writer : it goes with the entry
  // (one apart from it by an empty line is the list's own, and stays)
  if (at === 0 && seq.commentBefore && !entry.spaceBefore) seq.commentBefore = undefined;
  seq.items.splice(at, 1);
  keepAliases(doc, anchors);
  // its last entry : the key goes too
  if (!seq.items.length) doc.contents.delete(key);
  if (!doc.contents.items.length) return { text: "", empty: true };
  return { text: editedText(doc, text), empty: false };
}

/**
 * Edits a type's map in a file (a type the app has one of : defaults:) : mutate changes it in place
 * ; the key is made at the file's end when the file has none.
 *
 * Args:
 *   text (string): the file's text ('' for a new one).
 *   key (string): the type's key.
 *   mutate (function): (doc, map) => changes the map.
 *
 * Returns:
 *   string: the file's new text.
 *
 * Raises:
 *   Error: the file is not a map of valid YAML, or its key holds no map.
 */
export function editMapEntry(text, key, mutate) {
  const doc = mapDocument(text);
  const value = doc.contents.get(key, true);
  if (!doc.contents.has(key) || (YAML.isScalar(value) && (value.value === null || value.value === undefined))) doc.contents.set(key, doc.createNode({}));
  const map = doc.contents.get(key, true);
  if (!YAML.isMap(map)) throw new Error(`'${key}' must be a dictionary`);
  if (!map.items.length) map.flow = false;
  mutate(doc, map);
  // a new file (none, or an empty one) : it starts with the document start marker (newYamlText)
  return String(text ?? "").trim() ? editedText(doc, text) : newYamlText(writtenText(doc));
}

/**
 * An object's keys in a key order, the others after them.
 *
 * Args:
 *   obj (object): the object.
 *   keyOrder (string[]): the order.
 *
 * Returns:
 *   object: a copy, its keys in that order.
 */
export function sortedByOrder(obj, keyOrder = []) {
  const rank = (k) => (keyOrder.includes(k) ? keyOrder.indexOf(k) : keyOrder.length);
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => rank(a) - rank(b)));
}
