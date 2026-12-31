/******************************************************************/
/*                                                                */
/*  A credential type as the Designer edits it                    */
/*  (AppCredentialTypes) : the definition as its Visual tab's     */
/*  fields and back, the file holding it read and written entry   */
/*  by entry (its controller_credential_types: list, the rest of  */
/*  the file as it is), the types a picked file gives, and what a */
/*  job gets from one, for the Preview tab. The server checks a   */
/*  definition (server/src/lib/credentialTypeDefs.js).            */
/*                                                                */
/******************************************************************/

import YAML from 'yaml';

// the top key a file gives its types by
export const TYPES_KEY = 'controller_credential_types';

// what a field may be in the Visual tab : a line, several, one of a list, a yes or no
export const FIELD_KINDS = ['text', 'multiline', 'choice', 'boolean'];

// a field's id, an extra var's or an environment variable's name
export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// a secret's value wherever it is shown
export const MASK = '********';

/**
 * Whether a value is a map (an object, no list).
 *
 * Args:
 *   v (any): the value.
 *
 * Returns:
 *   boolean: true when it is.
 */
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A yes or no as a file says it.
 *
 * Args:
 *   v (any): the value.
 *
 * Returns:
 *   boolean: true for true, 1, "true", "yes", "on" and "1".
 */
const isOn = (v) => ['true', '1', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

/**
 * A map without some of its keys : what the Visual tab does not show, kept beside what it does.
 *
 * Args:
 *   map (object): the map.
 *   keys (string[]): the keys left out.
 *
 * Returns:
 *   object: the others.
 */
const without = (map, keys) => Object.fromEntries(Object.entries(map).filter(([k]) => !keys.includes(k)));

// ===========================================================================
// THE DEFINITION AND ITS DRAFT
// ===========================================================================

/**
 * The rows of a map of injectors, a value that is no text (a list, a map, a number) shown as YAML on
 * one line and kept as it is while its text is not changed.
 *
 * Args:
 *   map (object): the injectors' extra_vars or env.
 *
 * Returns:
 *   object[]: [{ key, value (text), shown, raw }], shown and raw only for a value that is no text.
 */
function rowsOf(map) {
  return Object.entries(isMap(map) ? map : {}).map(([key, v]) => {
    if (typeof v === 'string') return { key, value: v };
    if (v === null || v === undefined) return { key, value: '' };
    const shown = JSON.stringify(v);
    return { key, value: shown, shown, raw: v };
  });
}

/**
 * The map the rows of the Visual tab make, a row without a name left out.
 *
 * Args:
 *   rows (object[]): the rows (rowsOf).
 *
 * Returns:
 *   object: { name: value }.
 */
function mapOf(rows) {
  return Object.fromEntries(
    rows
      .filter((r) => r.key.trim())
      .map((r) => [r.key.trim(), r.shown !== undefined && r.shown === r.value ? r.raw : r.value]),
  );
}

/**
 * A field of a type as the Visual tab edits it.
 *
 * Args:
 *   raw (object): the field.
 *   required (string[]): the ids of the fields the type needs.
 *
 * Returns:
 *   object: { id, label, kind, secret, required, choices (one per line), default, help_text, rest }.
 */
export function fieldDraft(raw, required = []) {
  const f = isMap(raw) ? raw : {};
  const choices = Array.isArray(f.choices) ? f.choices : [];
  const multiline = isOn(f.multiline) || f.format === 'ssh_private_key';
  const kind = f.type === 'boolean' ? 'boolean' : choices.length ? 'choice' : multiline ? 'multiline' : 'text';
  return {
    id: String(f.id ?? ''),
    label: String(f.label ?? ''),
    kind,
    secret: isOn(f.secret),
    required: required.map(String).includes(String(f.id ?? '')),
    choices: choices.join('\n'),
    default: kind === 'boolean' ? isOn(f.default) : String(f.default ?? ''),
    help_text: String(f.help_text ?? ''),
    rest: without(f, ['id', 'label', 'type', 'secret', 'multiline', 'format', 'choices', 'default', 'help_text']),
  };
}

/**
 * A field of the Visual tab as the definition gives it : only what it has, a secret without a
 * default (it would be plain in git), a choice or a yes or no never secret.
 *
 * Args:
 *   f (object): the field (fieldDraft).
 *
 * Returns:
 *   object: the definition's field.
 */
function fieldOf(f) {
  const out = { id: f.id.trim() };
  if (f.label.trim()) out.label = f.label.trim();
  out.type = f.kind === 'boolean' ? 'boolean' : 'string';
  const secret = f.secret && ['text', 'multiline'].includes(f.kind);
  if (secret) out.secret = true;
  if (f.kind === 'multiline') out.multiline = true;
  if (f.kind === 'choice') {
    out.choices = f.choices
      .split(/\r?\n/)
      .map((c) => c.trim())
      .filter(Boolean);
  }
  if (f.kind === 'boolean') {
    if (f.default === true) out.default = true;
  } else if (!secret && String(f.default ?? '') !== '') out.default = f.default;
  if (f.help_text.trim()) out.help_text = f.help_text.trim();
  return { ...out, ...f.rest };
}

/**
 * A type as its fields are edited (the Visual tab).
 *
 * Args:
 *   type (object): the definition.
 *
 * Returns:
 *   object: { name, description, fields, extra_vars, env, files ([{ name, content }], '' the name of
 *     the only one), rest }.
 */
export function draftOf(type) {
  const def = isMap(type) ? type : {};
  const inputs = isMap(def.inputs) ? def.inputs : {};
  const injectors = isMap(def.injectors) ? def.injectors : {};
  const required = Array.isArray(inputs.required) ? inputs.required : [];
  return {
    name: String(def.name ?? ''),
    description: String(def.description ?? ''),
    fields: (Array.isArray(inputs.fields) ? inputs.fields : []).map((f) => fieldDraft(f, required)),
    extra_vars: rowsOf(injectors.extra_vars),
    env: rowsOf(injectors.env),
    files: Object.entries(isMap(injectors.file) ? injectors.file : {}).map(([key, text]) => ({
      name: key.replace(/^template\.?/, ''),
      content: String(text ?? ''),
    })),
    rest: without(def, ['name', 'description', 'inputs', 'injectors']),
  };
}

/**
 * A draft as the definition the server saves : empty parts left out.
 *
 * Args:
 *   d (object): the draft (draftOf).
 *
 * Returns:
 *   object: { name, description?, inputs, injectors? }.
 */
export function typeOf(d) {
  const type = { name: d.name.trim() };
  if (d.description.trim()) type.description = d.description.trim();
  type.inputs = { fields: d.fields.map(fieldOf) };
  const required = d.fields.filter((f) => f.required && f.id.trim()).map((f) => f.id.trim());
  if (required.length) type.inputs.required = required;
  const injectors = {};
  const extraVars = mapOf(d.extra_vars);
  const env = mapOf(d.env);
  const file = Object.fromEntries(
    d.files.map((f) => [f.name.trim() ? `template.${f.name.trim()}` : 'template', f.content]),
  );
  if (Object.keys(extraVars).length) injectors.extra_vars = extraVars;
  if (Object.keys(env).length) injectors.env = env;
  if (Object.keys(file).length) injectors.file = file;
  if (Object.keys(injectors).length) type.injectors = injectors;
  return { ...type, ...d.rest };
}

// ===========================================================================
// THE FILE OPEN : ITS controller_credential_types: LIST
// ===========================================================================

/**
 * The controller_credential_types: list of a file's text, parsed.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   object: { list (the entries, plain), doc (the document) } ; { error } when the text does not
 *     read (the parser's first line), { notList: true } when it gives no such list.
 */
export function typeListIn(text) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return { error: doc.errors[0].message.split('\n')[0] };
  const value = doc.toJS();
  const list = isMap(value) ? value[TYPES_KEY] : undefined;
  return Array.isArray(list) ? { list, doc } : { notList: true };
}

/**
 * The line an entry of a file's list starts on : the YAML tab's cursor put there.
 *
 * Args:
 *   text (string): the file's text.
 *   index (number): the entry's place in the list.
 *
 * Returns:
 *   number: its line (from 1) ; 0 when it is not found.
 */
export function typeEntryLine(text, index) {
  const offset = typeListIn(text).doc?.get(TYPES_KEY, true)?.items?.[index]?.range?.[0];
  return typeof offset === 'number' ? String(text).slice(0, offset).split('\n').length : 0;
}

/**
 * Sets a map of a document as it is now, key by key : what did not change stays as it is written,
 * its comments too.
 *
 * Args:
 *   doc (YAML.Document): the file's document.
 *   node (YAML.YAMLMap): the map.
 *   before (object): it as it was read.
 *   now (object): it now.
 */
function setMap(doc, node, before, now) {
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(now || {})])) {
    if (JSON.stringify(before?.[key]) === JSON.stringify(now?.[key])) continue;
    const child = node.get(key, true);
    if (now?.[key] === undefined) node.delete(key);
    else if (isMap(now[key]) && isMap(before?.[key]) && YAML.isMap(child)) setMap(doc, child, before[key], now[key]);
    else node.set(key, doc.createNode(now[key]));
  }
}

/**
 * A file's text with a type written back into its entry : only the parts that changed since it was
 * read, each set in its place ; the rest of the entry and of the file as they are.
 *
 * Args:
 *   text (string): the file's text.
 *   index (number): the entry's place in the list.
 *   before (object): the type as it was read (typeOf of its draft).
 *   now (object): the type now.
 *
 * Returns:
 *   string|null: the new text ; null when the text does not read or has no such entry.
 */
export function withTypeFields(text, index, before, now) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (doc.errors.length) return null;
  const item = YAML.isMap(doc.contents) ? doc.get(TYPES_KEY, true)?.items?.[index] : null;
  if (!YAML.isMap(item)) return null;
  // nothing changed : the text as it is ; no line folded : a long value stays on its line
  if (JSON.stringify(before) === JSON.stringify(now)) return String(text);
  setMap(doc, item, before, now);
  return doc.toString({ lineWidth: 0 });
}

/**
 * The credential types of a YAML file, whatever its shape : a controller_credential_types: list (or
 * one under credential_types:), a list, or a single definition. One without a name or a field, or
 * whose name was given already, is left out.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   object: { definitions, skipped (how many were left out) } ; { error: 'badYaml' } when the text is
 *     not valid YAML.
 */
export function typesFromYaml(text) {
  const docs = YAML.parseAllDocuments(String(text ?? ''));
  if (docs.some((d) => d.errors?.length)) return { error: 'badYaml' };
  const definitions = [];
  const seen = new Set();
  let skipped = 0;
  for (const doc of docs) {
    const value = doc.toJS();
    if (value === null || value === undefined) continue;
    const listed = isMap(value) ? [value[TYPES_KEY], value.credential_types].find(Array.isArray) : undefined;
    const items = Array.isArray(value) ? value : (listed ?? [value]);
    for (const item of items) {
      const name = isMap(item) && typeof item.name === 'string' ? item.name.trim() : '';
      if (!name || seen.has(name) || !Array.isArray(item.inputs?.fields)) {
        skipped++;
        continue;
      }
      seen.add(name);
      definitions.push({ ...item, name });
    }
  }
  return { definitions, skipped };
}

// ===========================================================================
// A CREDENTIAL'S VALUES
// ===========================================================================

/**
 * How a credential's field is asked (AppCredentialInputs).
 *
 * Args:
 *   f (object): the field.
 *
 * Returns:
 *   string: select, textarea, password or text (BsInput's types).
 */
export function inputTypeOf(f) {
  if (f.choices) return 'select';
  if (f.multiline) return 'textarea';
  return f.secret ? 'password' : 'text';
}

/**
 * A field's value as it is shown : the one given, else its default ; a secret's only as typed.
 *
 * Args:
 *   f (object): the field.
 *   inputs (object): the plain values, by the fields' ids.
 *   secrets (object): the secret values typed.
 *
 * Returns:
 *   string|boolean: the value.
 */
export function inputValueOf(f, inputs, secrets) {
  if (f.secret) return secrets?.[f.id] ?? '';
  const value = inputs?.[f.id] ?? f.default;
  return f.type === 'boolean' ? isOn(value) : (value ?? '');
}

// ===========================================================================
// THE PREVIEW : WHAT A JOB GETS
// ===========================================================================

/**
 * An injector's value with its fields replaced by the values typed in the preview : a secret masked,
 * a field left empty shown by its id between < and >, a file by a path of its name.
 *
 * Args:
 *   value (any): the injector's value.
 *   fields (object[]): the type's fields, as the definition gives them.
 *   values (object): the values typed, by the fields' ids.
 *
 * Returns:
 *   any: the value, its texts filled in.
 */
function filled(value, fields, values) {
  if (Array.isArray(value)) return value.map((v) => filled(v, fields, values));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, filled(v, fields, values)]));
  if (typeof value !== 'string') return value;
  return value.replace(/\{\{([^{}]*)\}\}/g, (whole, inside) => {
    const name = inside.trim();
    const file = /^tower\.filename(?:\.(\w+))?$/.exec(name);
    if (file) return `/tmp/…/${file[1] || 'template'}`;
    const field = fields.find((f) => f.id === name);
    if (!field) return whole;
    const given = values?.[name] ?? field.default;
    if (field.type === 'boolean') return isOn(given) ? 'True' : 'False';
    if (given === undefined || given === '') return `<${name}>`;
    return field.secret ? MASK : String(given);
  });
}

/**
 * What a job gets from a credential of a type, for the Preview tab.
 *
 * Args:
 *   type (object): the definition.
 *   values (object): the values typed, by the fields' ids.
 *
 * Returns:
 *   object: { extra_vars, env : [{ key, value (text) }], files : [{ key, value }] }.
 */
export function jobPreview(type, values) {
  const fields = type?.inputs?.fields || [];
  const rows = (map) =>
    Object.entries(isMap(map) ? map : {}).map(([key, v]) => {
      const value = filled(v, fields, values);
      return { key, value: typeof value === 'string' ? value : JSON.stringify(value) };
    });
  const injectors = type?.injectors || {};
  return { extra_vars: rows(injectors.extra_vars), env: rows(injectors.env), files: rows(injectors.file) };
}
