'use strict';
/******************************************************************/
/*                                                                */
/*  The files of a usage key, read and written whole : the        */
/*  categories' (controller_categories:), the constants'          */
/*  (controller_constants:), the execution environments'          */
/*  (runner_execution_environments:) and the credential types'    */
/*  (controller_credential_types:). The Designer's YAML tab of    */
/*  these sections is the file as it is on disk, its top key, every entry, its      */
/*  comments and its blank lines ; a save writes the text as it   */
/*  is sent, once it is checked :                                 */
/*                                                                */
/*    - the file did not change since it was read (its hash),     */
/*    - the text is valid YAML, a map of the section's key only,  */
/*    - its entries pass the checks the section's other saves     */
/*      run (the base schema's for the categories and the         */
/*      constants, each name given once over their files ; each   */
/*      execution environment and each credential type            */
/*      normalized, its name unique over every repository used    */
/*      for them ; a credential type still used not taken away).  */
/*                                                                */
/*  The write runs under the repository's write claim ; a file    */
/*  of a local folder (CATEGORIES_PATH, CONSTANTS_PATH) keeps a   */
/*  snapshot of the text it replaces (lib/fileVersions.js).       */
/*                                                                */
/******************************************************************/
import fs from "fs";
import path from "path";
import YAML from "yaml";
import Ajv from "ajv";
import { fileURLToPath } from "url";
import Errors from "./errors.js";
import { hashOf, assertUnchanged } from "./fileHash.js";
import logger from "./logger.js";
import Repo from "../models/repo.model.js";
import AJVErrorParser from "../models/ajvErrorParser.model.js";
import { keySources, filesOf, homeFile, rootOf, isTemplate, entriesOf, CONFIG_KEYS } from "./configKeys.js";
import { listImages, normalizeImage, rteRepositories } from "./eeImages.js";
import { listTypes, typeRepositories, assertTypesUnused } from "./credentialTypes.js";
import { normalizeType } from "./credentialTypeDefs.js";
import { fileKeyOf, fileKeysOf, fileKeyIn } from "./repoObjects/types.js";
import { fileInRepository, savedYamlText } from "./repoObjects/yamlFile.js";
import { scanRepository, forgetScans } from "./repoObjects/repoFiles.js";
import { withWriteClaim } from "./repoObjects/engine.js";
import { keepSnapshot } from "./fileVersions.js";

// ===========================================================================
// THE USAGES
// ===========================================================================

// the usages whose files are read and written whole : the two keys of the base configuration a
// repository (or their local folder) may hold, and the execution environments
export const KEYED_USAGES = ["categories", "constants", "rte", "credential_types"];

// the largest file read or written whole : the same bound as the Designer's other files
const MAX_BYTES = 2 * 1024 * 1024;

// the hash a file's text is known by (lib/fileHash.js), given with it to its callers
export { hashOf };

// ===========================================================================
// WHERE A FILE IS
// ===========================================================================

/**
 * A file of the categories or the constants, located : the source holding the key (its
 * repository, or its local folder), the file checked to be one it may read or write.
 *
 * Args:
 *   usage (string): 'categories' or 'constants'.
 *   repository (string|undefined): the repository the caller read it from ('' or none : its local
 *     folder).
 *   file (string): the file, relative to its folder.
 *   writing (boolean): true : a file not there yet may be named (a new one).
 *
 * Returns:
 *   Promise<object>: { usage, fileKey, repository (null : local), local, rel, abs, label, source }.
 *
 * Raises:
 *   Errors.BadRequestError: no file holds the key (the base configuration's), or only config.yaml
 *     of before, or the file is not one of the key's.
 *   Errors.ConflictError: another repository holds the key now, or its repository is not cloned.
 *   Errors.NotFoundError: the file read is not there.
 */
async function locateConfigKey(usage, repository, file, writing) {
  // step 1 : the source holding the key, as every read of it finds it
  const source = (await keySources()).find((s) => s.key === usage);
  if (!source) throw new Errors.BadRequestError(`No file holds the ${usage}: they are in the base configuration`);
  if (source.deprecated) throw new Errors.BadRequestError(`The ${usage} are read from config.yaml of before: move them to a file of their own first`);
  if (source.missing) throw new Errors.ConflictError(`The ${usage} are held by repository '${source.repository}', which is not cloned: pull it first`);
  const asked = String(repository ?? "") || null;
  if (asked !== (source.repository || null)) {
    throw new Errors.ConflictError(`The ${usage} are held by ${source.repository ? `repository '${source.repository}'` : `the local ${usage} folder`} now: reload`);
  }
  // step 2 : the file, one giving the key (or, for a write, one not there yet)
  const giving = new Set(source.exists ? filesOf(source).map((f) => f.file) : []);
  const rel = homeFile(source, file, giving);
  if (!writing && !giving.has(rel)) throw new Errors.NotFoundError(`${rel} does not give the ${usage}`);
  let abs;
  try {
    abs = fileInRepository(rootOf(source), rel);
  } catch (e) {
    throw new Errors.BadRequestError(e.message);
  }
  const label = source.local ? `the local ${usage} folder/${rel}` : `${source.repository}/${rel}`;
  return { usage, fileKey: fileKeyOf(usage), repository: source.repository || null, local: !!source.local, rel, abs, label, source };
}

// the usages read from the files of any number of repositories : which ones, and how the messages
// name what they hold
const FILE_USAGES = {
  rte: { repositories: rteRepositories, noun: "execution environments" },
  credential_types: { repositories: typeRepositories, noun: "credential types" },
};

/**
 * A file of the execution environments or the credential types, located : a YAML file of a
 * repository used for them, one giving their key (or seeming to, when it cannot be read) or, for a
 * write, one not there yet.
 *
 * Args:
 *   usage (string): 'rte' or 'credential_types'.
 *   repository (string): the repository.
 *   file (string): the file, relative to it.
 *   writing (boolean): true : a file not there yet may be named.
 *
 * Returns:
 *   Promise<object>: { usage, fileKey, repository, local (false), rel, abs, label }.
 *
 * Raises:
 *   Errors.BadRequestError: no repository used for them of that name, or no YAML file of it.
 *   Errors.NotFoundError: the file is not one giving their key.
 */
async function locateInRepository(usage, repository, file, writing) {
  const { repositories, noun } = FILE_USAGES[usage];
  const name = String(repository ?? "");
  if (!(await repositories()).includes(name)) throw new Errors.BadRequestError(`'${name}' is no repository used for ${noun}`);
  const dir = Repo.folderOf(name);
  let abs;
  try {
    abs = fileInRepository(dir, String(file ?? "").replace(/\\/g, "/"));
  } catch (e) {
    throw new Errors.BadRequestError(e.message);
  }
  const rel = path.relative(dir, abs).split(path.sep).join("/");
  // the files giving the key, and those that seem to while they cannot be read (to be fixed here)
  const scan = scanRepository(dir);
  const giving = new Set([...scan.holding(usage).map((f) => f.file), ...scan.hinted(usage).map((u) => u.file)]);
  if (!giving.has(rel) && (!writing || fs.existsSync(abs))) throw new Errors.NotFoundError(`${name}/${rel} does not give the ${noun}`);
  return { usage, fileKey: fileKeyOf(usage), repository: name, local: false, rel, abs, label: `${name}/${rel}` };
}

/**
 * A keyed file, located (locateConfigKey, locateInRepository).
 *
 * Args:
 *   where (object): { usage, repository, file }.
 *   writing (boolean): true for a write.
 *
 * Returns:
 *   Promise<object>: the file's place.
 *
 * Raises:
 *   Errors.BadRequestError: an unknown usage, or a file named wrong.
 */
async function locate(where, writing) {
  const usage = String(where?.usage ?? "");
  if (!KEYED_USAGES.includes(usage)) throw new Errors.BadRequestError(`'${usage}' is none of ${KEYED_USAGES.join(", ")}`);
  if (!where?.file || typeof where.file !== "string") throw new Errors.BadRequestError("A file is required");
  return FILE_USAGES[usage] ? locateInRepository(usage, where.repository, where.file, writing) : locateConfigKey(usage, where.repository, where.file, writing);
}

/**
 * A file's text, or null when it is not there.
 *
 * Args:
 *   abs (string): the file.
 *
 * Returns:
 *   string|null: its text.
 */
const textAt = (abs) => (fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null);

// ===========================================================================
// READ
// ===========================================================================

/**
 * A keyed file as it is on disk, and the hash its save sends back.
 *
 * Args:
 *   where (object): { usage ('categories', 'constants' or 'rte'), repository ('' : the local forms
 *     folder, for the categories and the constants), file (relative to its folder) }.
 *
 * Returns:
 *   Promise<object>: { usage, repository, file, text, hash }.
 *
 * Raises:
 *   Errors.BadRequestError: a usage or a file it does not read.
 *   Errors.NotFoundError: the file is not there, or does not give the key.
 *   Errors.ConflictError: the key is held elsewhere now (locateConfigKey).
 */
export async function readKeyedFile(where) {
  const at = await locate(where, false);
  const text = textAt(at.abs);
  if (text === null) throw new Errors.NotFoundError(`${at.label} is not there`);
  return { usage: at.usage, repository: at.repository, file: at.rel, text, hash: hashOf(text) };
}

// ===========================================================================
// THE CHECKS OF A TEXT
// ===========================================================================

/**
 * A text read as a document, refused with the line and the column of its first error.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   object: its value (a map ; {} for an empty text).
 *
 * Raises:
 *   Errors.BadRequestError: it is not valid YAML, or not a map.
 */
function parsedMap(text) {
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) {
    // the message alone (the parser adds its place and the lines around it), its place said first
    const e = doc.errors[0];
    const pos = e.linePos?.[0];
    const where = pos ? ` at line ${pos.line}, column ${pos.col}` : "";
    const reason = String(e.message).split("\n")[0].replace(/ at line \d+, column \d+:?$/, "");
    throw new Errors.BadRequestError(`Not valid YAML${where}: ${reason}`);
  }
  const value = doc.toJS();
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Errors.BadRequestError("The file must be a map of its top key");
  return value;
}

/**
 * The file's top keys checked : the section's key, given, and no other.
 *
 * Args:
 *   value (object): the parsed text.
 *   fileKey (string): the key it gives its entries by.
 *
 * Raises:
 *   Errors.BadRequestError: another top key (named), or none of the section's.
 */
function assertTopKeys(value, fileKey, usage) {
  // a key the section had before (runner_rte:) is still taken, one of them only
  const allowed = usage ? fileKeysOf(usage) : [fileKey];
  const other = Object.keys(value).filter((k) => !allowed.includes(k));
  if (other.length) throw new Errors.BadRequestError(`Unknown top key ${other.map((k) => `'${k}'`).join(", ")}: only '${fileKey}' is allowed`);
  const given = allowed.filter((k) => k in value);
  if (!given.length) throw new Errors.BadRequestError(`The file does not give '${fileKey}:'`);
  if (given.length > 1) throw new Errors.BadRequestError(`The file gives ${given.map((k) => `'${k}:'`).join(" and ")}: keep '${fileKey}:' only`);
}

// the base schema's parts the categories and the constants are checked with, compiled once
const here = path.dirname(fileURLToPath(import.meta.url));
let keySchemas = null;
/**
 * The validators of the categories and the constants : their parts of the base schema, as
 * Form.validate checks them with the whole configuration.
 *
 * Returns:
 *   object: { categories, constants } : ajv validators of { <key>: value }.
 */
function schemasOfKeys() {
  if (keySchemas) return keySchemas;
  const base = JSON.parse(fs.readFileSync(path.join(here, "../../schema/base_schema.json"), "utf8"));
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false });
  const one = (key) => ajv.compile({ type: "object", required: [key], properties: { [key]: base.properties[key] } });
  keySchemas = { categories: one("categories"), constants: one("constants") };
  return keySchemas;
}

/**
 * The categories or the constants of a file checked with those of the key's other files : each name
 * given once over the files, the whole passing the base schema (the Default category among them).
 *
 * Args:
 *   at (object): the file's place (locateConfigKey).
 *   value (any): the key's value in the text saved ; undefined for a file removed.
 *
 * Raises:
 *   Errors.BadRequestError: a value of the wrong shape, a name given twice, the schema refusing.
 *   Errors.ConflictError: another file of the key is a ytt template, or is not read.
 */
function assertConfigEntries(at, value) {
  const k = CONFIG_KEYS.find((x) => x.key === at.usage);
  // step 1 : the shape of the key's value in this file
  const own = value === null || value === undefined ? (k.list ? [] : {}) : value;
  if (k.list && !Array.isArray(own)) throw new Errors.BadRequestError(`'${at.fileKey}' must be a list`);
  if (!k.list && (typeof own !== "object" || Array.isArray(own))) throw new Errors.BadRequestError(`'${at.fileKey}' must be a map`);
  // step 2 : the key's other files, as they are on disk
  const all = [];
  const seen = new Map();
  const add = (file, entries) => {
    for (const [name, entry] of entries) {
      if (seen.has(name)) throw new Errors.BadRequestError(`'${name}' is given twice (${seen.get(name)} and ${file}): give each of the ${at.usage} once`);
      seen.set(name, file);
      all.push([name, entry]);
    }
  };
  const others = at.source.exists ? filesOf(at.source).filter((f) => f.file !== at.rel) : [];
  for (const f of others) {
    const text = fs.readFileSync(f.path, "utf8");
    if (isTemplate(text)) throw new Errors.ConflictError(`${f.file} is a ytt template: change the ${at.usage} in git`);
    let read;
    try {
      read = YAML.parse(text) || {};
    } catch (e) {
      throw new Errors.ConflictError(`${f.file} is not read (${e.message.split("\n")[0]}): fix it first`);
    }
    add(f.file, entriesOf(read[fileKeyIn(at.usage, read)], k.list));
  }
  if (value !== undefined) add(at.rel, entriesOf(own, k.list));
  // step 3 : the whole, as the base schema wants it
  const joined = k.list ? all.map(([, e]) => e) : Object.fromEntries(all);
  const validate = schemasOfKeys()[at.usage];
  if (!validate({ [at.usage]: joined })) {
    throw new Errors.BadRequestError(AJVErrorParser.parseErrors(validate.errors).join("; ") || `The ${at.usage} are not valid`);
  }
}

/**
 * The execution environments of a file checked : each a valid definition, each name given once in
 * the file and over every repository used for them.
 *
 * Args:
 *   at (object): the file's place (locateRte).
 *   value (any): the runner_execution_environments: value of the text saved ; undefined for a file removed.
 *
 * Raises:
 *   Errors.BadRequestError: a value that is no list, a definition that is not valid (its place said).
 *   Errors.ConflictError: a name given twice, or given by another file.
 */
async function assertRteEntries(at, value) {
  if (value === undefined) return;
  const list = value === null ? [] : value;
  if (!Array.isArray(list)) throw new Errors.BadRequestError(`'${at.fileKey}' must be a list`);
  const names = new Set();
  list.forEach((entry, i) => {
    let image;
    try {
      image = normalizeImage(entry);
    } catch (e) {
      const name = entry && typeof entry === "object" && entry.name ? `'${entry.name}'` : `#${i + 1}`;
      throw new Errors.BadRequestError(`Execution environment ${name}: ${e.message}`);
    }
    if (names.has(image.name)) throw new Errors.ConflictError(`An execution environment named '${image.name}' is given twice in the file`);
    names.add(image.name);
  });
  // the other files' images, by their name
  for (const f of await listImages()) {
    if (f.repository === at.repository && f.file === at.rel) continue;
    if (names.has(f.name)) throw new Errors.ConflictError(`An execution environment named '${f.name}' exists already (${f.repository}/${f.file})`);
  }
}

/**
 * The credential types of a file checked : each a valid definition, each name given once in the file
 * and over every repository used for them, and none taken away that a credential is made from.
 *
 * Args:
 *   at (object): the file's place (locateInRepository).
 *   value (any): the controller_credential_types: value of the text saved ; undefined for a file
 *     removed.
 *
 * Raises:
 *   Errors.BadRequestError: a value that is no list, a definition that is not valid (its place said).
 *   Errors.ConflictError: a name given twice, or given by another file, or a type still used that
 *     the text no longer gives.
 */
async function assertTypeEntries(at, value) {
  const list = value ?? [];
  if (!Array.isArray(list)) throw new Errors.BadRequestError(`'${at.fileKey}' must be a list`);
  const names = new Set();
  list.forEach((entry, i) => {
    let type;
    try {
      type = normalizeType(entry);
    } catch (e) {
      throw new Errors.BadRequestError(`Credential type ${entry?.name ? `'${entry.name}'` : `#${i + 1}`}: ${e.message}`);
    }
    if (names.has(type.name)) throw new Errors.ConflictError(`A credential type named '${type.name}' is given twice in the file`);
    names.add(type.name);
  });
  const all = await listTypes();
  const own = (f) => f.repository === at.repository && f.file === at.rel;
  const elsewhere = all.find((f) => !own(f) && names.has(f.name));
  if (elsewhere) throw new Errors.ConflictError(`A credential type named '${elsewhere.name}' exists already (${elsewhere.repository}/${elsewhere.file})`);
  await assertTypesUnused(all.filter((f) => own(f) && f.name && !names.has(f.name)).map((f) => f.name));
}

// ===========================================================================
// WRITE
// ===========================================================================

/**
 * Writes a keyed file whole, as the text is sent, once it is checked : the file not changed since
 * it was read (the hash its read gave ; '' for a new file), valid YAML, a map of the section's key
 * only, its entries valid. A text that changes the file starts with the document start marker
 * (---), given it when it has none (savedYamlText) : the answer gives the text written and its
 * hash. An empty text removes the file (its entries with it), the checks of the entries left run
 * first.
 *
 * Args:
 *   where (object): { usage, repository, file } (readKeyedFile).
 *   text (string): the file's new text.
 *   baseHash (string): the hash of the text it replaces ; '' for a file not there yet.
 *
 * Returns:
 *   Promise<object>: { usage, repository, file, text (the text written, '' when removed), hash (of
 *     the text written ; '' when removed), removed (boolean) }.
 *
 * Raises:
 *   Errors.BadRequestError: no text or hash sent, a text that is not valid (its reason said).
 *   Errors.ConflictError: the file changed since it was read, a name taken, a ytt template.
 *   Errors.NotFoundError: the file is not one of the key's.
 *   Errors.PayloadTooLargeError: a text over the size the Designer edits.
 */
export async function writeKeyedFile(where, text, baseHash) {
  if (typeof text !== "string") throw new Errors.BadRequestError("The file's text is required");
  if (typeof baseHash !== "string") throw new Errors.BadRequestError("The hash of the text it replaces is required ('' for a new file)");
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new Errors.PayloadTooLargeError("The file is too large to save here");
  const at = await locate(where, true);
  const remove = !text.trim();
  // step 1 : the text's own checks, before anything is read under the claim
  let value;
  if (!remove) {
    if (isTemplate(text)) throw new Errors.BadRequestError("A ytt template is not saved here: change it in git");
    const map = parsedMap(text);
    assertTopKeys(map, at.fileKey, at.usage);
    value = map[fileKeyIn(at.usage, map)];
  }
  // the text written : the one sent, the document start marker (---) given it when it changes the
  // file (savedYamlText, step 2) ; the one the answer gives back, with its hash
  let written = text;
  const write = async () => {
    // step 2 : the file as it is now : the one the caller read, never a template
    const current = textAt(at.abs);
    assertUnchanged(current, baseHash, at.label);
    if (current !== null && isTemplate(current)) throw new Errors.ConflictError(`${at.label} is a ytt template: change it in git`);
    if (remove && current === null) throw new Errors.NotFoundError(`${at.label} is not there`);
    if (!remove) written = savedYamlText(text, current);
    // step 3 : the entries, with those of the other files
    if (at.usage === "rte") await assertRteEntries(at, value);
    else if (at.usage === "credential_types") await assertTypeEntries(at, value);
    else assertConfigEntries(at, value);
    // step 4 : written (or removed), a local file's text before kept as a snapshot
    if (remove) {
      await fs.promises.unlink(at.abs);
      // its own folder goes with it, when nothing else is left in it
      const dir = path.dirname(at.abs);
      if (at.rel.includes("/") && !(await fs.promises.readdir(dir)).length) await fs.promises.rmdir(dir);
    } else {
      await fs.promises.mkdir(path.dirname(at.abs), { recursive: true });
      await fs.promises.writeFile(at.abs, written, "utf8");
    }
    if (at.local) await keepSnapshot(at.usage, at.rel, current, remove ? "" : written);
  };
  if (at.repository) await withWriteClaim(at.repository, write);
  else await write();
  // the scans read the files again : the explorer, the image list and the key reads see the change
  forgetScans();
  logger.notice(`${remove ? "Removed" : "Saved"} ${at.label} (${at.usage}), as written in the designer`);
  return { usage: at.usage, repository: at.repository, file: at.rel, text: remove ? "" : written, hash: remove ? "" : hashOf(written), removed: remove };
}

export default { KEYED_USAGES, hashOf, readKeyedFile, writeKeyedFile };
