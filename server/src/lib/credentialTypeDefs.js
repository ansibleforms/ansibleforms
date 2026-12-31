'use strict';
/******************************************************************/
/*                                                                */
/*  A credential type : the definition a custom credential is     */
/*  made from, in the shape AWX gives its credential types :      */
/*                                                                */
/*    inputs     the fields a credential of the type is asked     */
/*               (fields:, each a string or a boolean, a secret   */
/*               one or not) and those it needs (required:)       */
/*    injectors  what a job gets from them : extra vars, the      */
/*               environment of the playbook, files               */
/*                                                                */
/*  An injector's text names an input as {{ id }}, and the path   */
/*  of a file as {{ tower.filename }} (or tower.filename.x for    */
/*  template.x), as on AWX. They are replaced, never run as a     */
/*  template : a Jinja filter, test or block is refused.          */
/*                                                                */
/*  Pure : the files the types are kept in are read and written   */
/*  by lib/credentialTypes.js.                                    */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";
import { isServerOwnVariable } from "./envSettings.js";
import { normalizeKey } from "../rte/sshKey.js";

// the order an entry's keys are written in
export const KEY_ORDER = ["name", "description", "inputs", "injectors"];

// what a field's value may be
export const FIELD_TYPES = ["string", "boolean"];

// a field's id, an extra var's name : a variable's name
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
// the name under which the paths of the files are given (tower.filename) : never a field's
const RESERVED_IDS = ["tower"];
// {{ something }}, without a brace in it
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
// the path of the file of file.template, or of file.template.<name>
const FILE_REFERENCE = /^tower\.filename(?:\.([A-Za-z0-9_]+))?$/;
// file.template, or file.template.<name>
const FILE_KEY = /^template(?:\.([A-Za-z0-9_]+))?$/;
const MAX_NAME = 100;

// environment variables a type never sets : they change what runs (the loader, the shell, python,
// node), where Ansible reads its configuration, or the app's own
const REFUSED_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "ENV", "BASH_ENV", "IFS", "TMPDIR", "NODE_OPTIONS", "SSH_AUTH_SOCK", "SSH_ASKPASS", "VIRTUAL_ENV", "GCONV_PATH"];
const REFUSED_ENV_PREFIXES = ["ANSIBLE_", "LD_", "DYLD_", "PYTHON", "PERL5", "BASH_FUNC_", "AF_", "RTE_"];

/**
 * Refuses a definition.
 *
 * Args:
 *   message (string): why.
 *
 * Raises:
 *   BadRequestError: always.
 */
function bad(message) {
  throw new Errors.BadRequestError(message);
}

/**
 * Whether a value is a map (an object, no list).
 *
 * Args:
 *   v (any): the value.
 *
 * Returns:
 *   boolean: true when it is.
 */
const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A yes or no as a file or an API body says it.
 *
 * Args:
 *   v (any): the value.
 *
 * Returns:
 *   boolean: true for true, 1, "true", "yes", "on" and "1".
 */
const isOn = (v) => v === true || v === 1 || ["true", "yes", "on", "1"].includes(String(v ?? "").trim().toLowerCase());

// ===========================================================================
// THE DEFINITION
// ===========================================================================

/**
 * A field of a type checked and in its canonical shape.
 *
 * Args:
 *   raw (object): the field as given.
 *   index (number): its place in the list, for the message of one without an id.
 *
 * Returns:
 *   object: { id, label, type, secret?, multiline?, choices?, default?, help_text? }.
 *
 * Raises:
 *   BadRequestError: an id, a type, a choice or a default that is not valid.
 */
function normalizeField(raw, index) {
  if (!isMap(raw)) bad(`Field ${index + 1} must be a map with its id`);
  const id = String(raw.id ?? "").trim();
  if (!IDENTIFIER.test(id)) bad(`Field ${index + 1}: '${id}' is no valid id (letters, digits and underscores, no digit first)`);
  if (RESERVED_IDS.includes(id)) bad(`'${id}' cannot be a field's id: {{ ${id}.filename }} is the path of a file`);
  const type = String(raw.type ?? "string").trim() || "string";
  if (!FIELD_TYPES.includes(type)) bad(`Field '${id}': its type is one of ${FIELD_TYPES.join(", ")}`);
  const field = { id, label: String(raw.label ?? "").trim() || id, type };
  if (isOn(raw.secret)) {
    if (type === "boolean") bad(`Field '${id}': a boolean cannot be secret`);
    field.secret = true;
  }
  // format: ssh_private_key (AWX's) : a text of several lines
  if (type === "string" && (isOn(raw.multiline) || raw.format === "ssh_private_key")) field.multiline = true;
  if (raw.choices !== undefined && raw.choices !== null) {
    if (type !== "string" || !Array.isArray(raw.choices)) bad(`Field '${id}': choices is a list, of a string field`);
    const choices = [...new Set(raw.choices.map((c) => String(c ?? "").trim()).filter(Boolean))];
    if (choices.length) {
      if (field.secret) bad(`Field '${id}': a secret has no choices`);
      field.choices = choices;
      delete field.multiline;
    }
  }
  if (raw.default !== undefined && raw.default !== null && raw.default !== "") {
    // it would be a secret written plain in git
    if (field.secret) bad(`Field '${id}': a secret has no default`);
    field.default = type === "boolean" ? isOn(raw.default) : String(raw.default);
    if (field.choices && !field.choices.includes(field.default)) bad(`Field '${id}': its default is none of its choices`);
  }
  if (raw.help_text) field.help_text = String(raw.help_text).trim();
  return field;
}

/**
 * Checks the {{ ... }} of an injector's text : each a field's id or a file's path, nothing else.
 *
 * Args:
 *   text (string): the text.
 *   where (string): where it is, for the message.
 *   known (object): { ids (Set: the fields), files (Set: the files' names, '' for template) ; none :
 *     its fields only }.
 *
 * Raises:
 *   BadRequestError: a block, a filter, or a name that is neither.
 */
function checkText(text, where, known) {
  if (/\{%|\{#/.test(text)) bad(`${where}: {% %} and {# #} are not supported, only {{ field }}`);
  for (const [, inside] of text.matchAll(PLACEHOLDER)) {
    const name = inside.trim();
    if (known.ids.has(name)) continue;
    const file = FILE_REFERENCE.exec(name);
    if (file && known.files?.has(file[1] || "")) continue;
    bad(`${where}: {{ ${name} }} is none of its fields${known.files ? " nor files" : ""} (a filter or an expression is not supported)`);
  }
}

/**
 * An injected extra var's value checked, a text, a number, a yes or no, a list or a map of them.
 *
 * Args:
 *   value (any): the value.
 *   where (string): where it is, for the message.
 *   known (object): what its texts may name (checkText).
 *
 * Returns:
 *   any: the value.
 *
 * Raises:
 *   BadRequestError: a text naming something else, a key that is reserved.
 */
function checkVar(value, where, known) {
  if (typeof value === "string") checkText(value, where, known);
  else if (Array.isArray(value)) value.forEach((v, i) => checkVar(v, `${where}[${i}]`, known));
  else if (isMap(value)) {
    for (const [k, v] of Object.entries(value)) {
      // the runner's own mark of a value holding a file's path (partsOf)
      if (k.startsWith("$")) bad(`${where}: a key cannot start with $`);
      checkVar(v, `${where}.${k}`, known);
    }
  } else if (value === null || value === undefined) return "";
  return value;
}

/**
 * Why an environment variable is not one a type may set, or none.
 *
 * Args:
 *   name (string): the variable.
 *
 * Returns:
 *   string: the reason ; '' when it may.
 */
export function envRefusal(name) {
  if (!IDENTIFIER.test(name)) return "it is no variable's name";
  const upper = name.toUpperCase();
  if (REFUSED_ENV.includes(upper) || REFUSED_ENV_PREFIXES.some((p) => upper.startsWith(p)) || isServerOwnVariable(upper)) {
    return "it changes how the playbook or the app itself runs";
  }
  return "";
}

/**
 * The injectors of a type checked and in their canonical shape.
 *
 * Args:
 *   raw (object): the injectors as given.
 *   ids (Set<string>): the type's fields.
 *
 * Returns:
 *   object: { extra_vars?, env?, file? }, those with something in them.
 *
 * Raises:
 *   BadRequestError: a part that is no map, a name refused, a text naming something unknown.
 */
function normalizeInjectors(raw, ids) {
  if (raw === undefined || raw === null) return {};
  if (!isMap(raw)) bad("injectors is a map of extra_vars, env and file");
  const other = Object.keys(raw).filter((k) => !["extra_vars", "env", "file"].includes(k));
  if (other.length) bad(`injectors: '${other[0]}' is none of extra_vars, env and file`);
  const part = (key) => {
    const v = raw[key];
    if (v === undefined || v === null) return [];
    if (!isMap(v)) bad(`injectors.${key} is a map`);
    return Object.entries(v);
  };
  const out = {};
  // step 1 : the files, named by the others and by each other (a configuration naming its certificate)
  const files = {};
  const names = new Set();
  for (const [key, text] of part("file")) {
    const m = FILE_KEY.exec(key);
    if (!m) bad(`injectors.file: '${key}' is neither template nor template.<name>`);
    names.add(m[1] || "");
    files[key] = String(text ?? "");
  }
  if (names.has("") && names.size > 1) bad("injectors.file: either one template, or a template.<name> for each file");
  const known = { ids, files: names };
  for (const [key, text] of Object.entries(files)) checkText(text, `injectors.file.${key}`, known);
  // step 2 : the extra vars
  const vars = {};
  for (const [key, value] of part("extra_vars")) {
    if (!IDENTIFIER.test(key)) bad(`injectors.extra_vars: '${key}' is no variable's name`);
    // the app's own of a job (__playbook__, __allowJinjaInExtravars__ ...)
    if (key.startsWith("__")) bad(`injectors.extra_vars: '${key}' starts with __, which the app keeps for itself`);
    vars[key] = checkVar(value, `injectors.extra_vars.${key}`, known);
  }
  // step 3 : the environment
  const env = {};
  for (const [key, value] of part("env")) {
    const refusal = envRefusal(key);
    if (refusal) bad(`injectors.env: '${key}' cannot be set: ${refusal}`);
    if (value !== null && typeof value === "object") bad(`injectors.env.${key} is a text`);
    env[key] = String(value ?? "");
    checkText(env[key], `injectors.env.${key}`, known);
  }
  if (Object.keys(vars).length) out.extra_vars = vars;
  if (Object.keys(env).length) out.env = env;
  if (Object.keys(files).length) out.file = files;
  return out;
}

/**
 * A credential type checked and in its canonical shape : what is saved, shown and used.
 *
 * Args:
 *   input (object): the definition as given (a file's entry, an API body).
 *
 * Returns:
 *   object: { name, description?, inputs: { fields, required? }, injectors? }.
 *
 * Raises:
 *   BadRequestError: a part of it is missing or not valid.
 */
export function normalizeType(input) {
  if (!isMap(input)) bad("A credential type is a map of its name, inputs and injectors");
  const name = String(input.name ?? "").trim();
  if (!name) bad("A credential type needs its name");
  // eslint-disable-next-line no-control-regex
  if (name.length > MAX_NAME || /[\u0000-\u001f]/.test(name)) bad(`A credential type's name is one line of ${MAX_NAME} characters at most`);
  const type = { name };
  if (input.description) type.description = String(input.description).trim();
  // its fields, each id once
  if (input.inputs !== undefined && input.inputs !== null && !isMap(input.inputs)) bad("inputs is a map of fields and required");
  const given = input.inputs?.fields;
  if (!Array.isArray(given) || !given.length) bad("inputs.fields is a list of one field at least");
  const fields = given.map(normalizeField);
  const ids = new Set();
  for (const f of fields) {
    if (ids.has(f.id)) bad(`Two fields have the id '${f.id}'`);
    ids.add(f.id);
  }
  type.inputs = { fields };
  // those it needs, in the fields' order
  const wanted = input.inputs.required;
  if (wanted !== undefined && wanted !== null) {
    if (!Array.isArray(wanted)) bad("inputs.required is a list of the fields' ids");
    const unknown = wanted.map((r) => String(r)).filter((r) => !ids.has(r));
    if (unknown.length) bad(`inputs.required: '${unknown[0]}' is none of its fields`);
    const required = fields.map((f) => f.id).filter((id) => wanted.map(String).includes(id));
    if (required.length) type.inputs.required = required;
  }
  const injectors = normalizeInjectors(input.injectors, ids);
  if (Object.keys(injectors).length) type.injectors = injectors;
  return type;
}

// ===========================================================================
// A CREDENTIAL'S VALUES
// ===========================================================================

/**
 * A value of a credential as its field takes it.
 *
 * Args:
 *   field (object): the field (normalizeField).
 *   value (any): the value given ; empty : none.
 *
 * Returns:
 *   string|boolean|undefined: the value ; undefined for none.
 *
 * Raises:
 *   BadRequestError: a value that is none of its choices, a map or a list.
 */
export function fieldValue(field, value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "object") bad(`'${field.label}' is a text`);
  if (field.type === "boolean") return isOn(value);
  const text = String(value);
  if (field.choices && !field.choices.includes(text)) bad(`'${field.label}' is one of ${field.choices.join(", ")}`);
  return text;
}

/**
 * Whether a value is a private key in its text form (PEM, OpenSSH), whole.
 *
 * Args:
 *   v (any): the value.
 *
 * Returns:
 *   boolean: true when it is.
 */
function isPrivateKey(v) {
  if (typeof v !== "string") return false;
  const text = v.trim();
  return text.startsWith("-----BEGIN ") && text.endsWith(" PRIVATE KEY-----");
}

/**
 * The values of a credential as a job gets them : every field of its type, the one not given its
 * default, else empty (false for a boolean). A private key is given as ssh reads it from a file, with
 * the line ends it needs (rte/sshKey.js normalizeKey).
 *
 * Args:
 *   type (object): the type (normalizeType).
 *   stored (object): the credential's values, by the fields' ids.
 *
 * Returns:
 *   object: { id: value }.
 */
export function valuesOf(type, stored) {
  return Object.fromEntries(
    type.inputs.fields.map((f) => {
      const value = stored?.[f.id] ?? f.default ?? (f.type === "boolean" ? false : "");
      return [f.id, isPrivateKey(value) ? normalizeKey(value) : value];
    }),
  );
}

/**
 * A text with its fields replaced by their values ; one that names a file's path, only known where
 * the job runs, is given as its parts.
 *
 * Args:
 *   text (string): the injector's text.
 *   values (object): the values (valuesOf).
 *   owner (string): the credential's place among the job's, which tells its files apart.
 *
 * Returns:
 *   string|object: the text, or { $parts: [text | { file }] }.
 */
function partsOf(text, values, owner) {
  const parts = [];
  let last = 0;
  // a value is put in once and never read again : a {{ }} in a secret stays as it is
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1].trim();
    parts.push(text.slice(last, m.index));
    const file = FILE_REFERENCE.exec(name);
    if (file) parts.push({ file: `${owner}/${file[1] || "template"}` });
    else parts.push(typeof values[name] === "boolean" ? (values[name] ? "True" : "False") : values[name]);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  if (parts.every((p) => typeof p === "string")) return parts.join("");
  return { $parts: parts.filter((p) => p !== "") };
}

/**
 * Whether a value holds the path of a file (partsOf).
 *
 * Args:
 *   value (any): an extra var's value.
 *
 * Returns:
 *   boolean: true when the runner has to finish it.
 */
function namesFile(value) {
  if (Array.isArray(value)) return value.some(namesFile);
  if (!isMap(value)) return false;
  return Array.isArray(value.$parts) || Object.values(value).some(namesFile);
}

/**
 * What a job gets from a credential of a type : its extra vars, and what only the runner can give,
 * the environment, the files and the extra vars naming one.
 *
 * Args:
 *   type (object): the type (normalizeType).
 *   values (object): the credential's values (valuesOf).
 *   owner (string): the credential's place among the job's (a plain name : 0, 1 ...).
 *
 * Returns:
 *   object: { extraVars, inject: { vars, env, files: [{ name, content }] } } ; name is the owner and the
 *     file's (0/template).
 */
export function injectionsOf(type, values, owner) {
  const { extra_vars: vars = {}, env = {}, file = {} } = type.injectors || {};
  const fill = (v) => {
    if (typeof v === "string") {
      // a boolean alone stays one : {{ verify }} is true, not "True"
      const alone = /^\{\{([^{}]*)\}\}$/.exec(v.trim());
      if (alone && typeof values[alone[1].trim()] === "boolean") return values[alone[1].trim()];
      return partsOf(v, values, owner);
    }
    if (Array.isArray(v)) return v.map(fill);
    if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  const out = { extraVars: {}, inject: { vars: {}, env: {}, files: [] } };
  for (const [key, value] of Object.entries(vars)) {
    const filled = fill(value);
    if (namesFile(filled)) out.inject.vars[key] = filled;
    else out.extraVars[key] = filled;
  }
  for (const [key, text] of Object.entries(env)) out.inject.env[key] = partsOf(text, values, owner);
  for (const [key, text] of Object.entries(file)) {
    out.inject.files.push({ name: `${owner}/${FILE_KEY.exec(key)[1] || "template"}`, content: partsOf(text, values, owner) });
  }
  return out;
}

export default { KEY_ORDER, FIELD_TYPES, normalizeType, fieldValue, valuesOf, injectionsOf, envRefusal };
