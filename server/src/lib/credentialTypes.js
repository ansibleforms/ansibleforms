'use strict';
/******************************************************************/
/*                                                                */
/*  The credential types : what a custom credential asks and      */
/*  gives a job (lib/credentialTypeDefs.js), kept in the          */
/*  repositories used for them (use_for_credential_types),        */
/*  entries of a controller_credential_types: list in any of      */
/*  their YAML files. Read from the files as they are, never      */
/*  copied into the database ; a save writes the entry back       */
/*  where it was (its comments and the rest of the file kept),    */
/*  a new one to a file of its own, and Push commits and pushes.  */
/*  A type's name is unique across the repositories : two of a    */
/*  name are both said, neither used.                             */
/*                                                                */
/*  The credentials made from them are in Settings > Access >     */
/*  Credentials (models/credential.model.v2.js) and name their    */
/*  type : one still used is neither renamed nor removed.         */
/*                                                                */
/******************************************************************/
import fs from "fs";
import path from "path";
import YAML from "yaml";
import mysql from "../models/db.model.js";
import Repo from "../models/repo.model.js";
import Repository from "../models/repository.model.js";
import Errors from "./errors.js";
import logger from "./logger.js";
import { scanRepository, forgetScans } from "./repoObjects/repoFiles.js";
import { fileKeyOf, fileKeyIn } from "./repoObjects/types.js";
import { editListEntry, appendListEntries, removeListEntry, applyEdits, fileInRepository } from "./repoObjects/yamlFile.js";
import { withWriteClaim } from "./repoObjects/engine.js";
import { gitVersions, gitVersion } from "./fileVersions.js";
import { ENABLED } from "./enabledRecords.js";
import { KEY_ORDER, normalizeType } from "./credentialTypeDefs.js";

// the usage they are read for, and the key its files give them by
const USAGE = "credential_types";
export const TYPES_KEY = fileKeyOf(USAGE);
// the folder of the repository a new one's file goes to
export const NEW_FOLDER = "credential_types";

// ===========================================================================
// READING THEM
// ===========================================================================

/**
 * The repositories used for credential types, by name.
 *
 * Returns:
 *   Promise<string[]>: their names.
 */
export async function typeRepositories() {
  const rows = await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_credential_types AND ${ENABLED} ORDER BY name`);
  return (rows || []).map((r) => r.name).filter((n) => Repo.isValidName(n));
}

/**
 * Every credential type of every repository used for them, each with where it is ; an entry that is
 * not valid is listed with its error, two of a name with theirs.
 *
 * Returns:
 *   Promise<object[]>: { name, repository, file, type (normalized ; the raw entry when not valid),
 *     error }, by name.
 */
export async function listTypes() {
  const found = [];
  for (const repository of await typeRepositories()) {
    for (const { file, value } of scanRepository(Repo.folderOf(repository)).holding(USAGE)) {
      for (const entry of value || []) {
        let type = entry;
        let error = "";
        try {
          type = normalizeType(entry);
        } catch (e) {
          error = e.message;
        }
        found.push({ name: String(entry?.name ?? "").trim(), repository, file, type, error });
      }
    }
  }
  for (const f of found) {
    const same = found.filter((o) => o.name === f.name);
    if (same.length > 1 && !f.error) {
      f.error = `the name is given ${same.length} times (${same.map((o) => `${o.repository}/${o.file}`).join(", ")}): rename all but one`;
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name) || a.repository.localeCompare(b.repository));
}

/**
 * One credential type.
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: as listTypes gives it.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 */
export async function getType(name) {
  const found = (await listTypes()).find((f) => f.name === name);
  if (!found) throw new Errors.NotFoundError(`There is no credential type named '${name}'`);
  return found;
}

/**
 * The definition of a credential type, for a credential made from it.
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: the definition (lib/credentialTypeDefs.js normalizeType).
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 *   BadRequestError: its definition is not valid, or its name is given twice.
 */
export async function definitionOf(name) {
  const found = await getType(name);
  if (found.error) throw new Errors.BadRequestError(`The credential type '${name}' cannot be used: ${found.error}`);
  return found.type;
}

/**
 * How many credentials are made from each type.
 *
 * Returns:
 *   Promise<Map<string, number>>: the count of each type used once at least.
 */
export async function typeUsage() {
  const rows = await mysql.do("SELECT custom_type AS name, COUNT(*) AS n FROM AnsibleForms.`credentials` WHERE credential_type = 'custom' AND custom_type IS NOT NULL GROUP BY custom_type");
  return new Map((rows || []).map((r) => [r.name, Number(r.n) || 0]));
}

/**
 * Refuses to take away types credentials are made from : they would no longer resolve.
 *
 * Args:
 *   names (string[]): the types that would go (removed, or renamed).
 *
 * Raises:
 *   ConflictError: one of them is used.
 */
export async function assertTypesUnused(names) {
  if (!names.length) return;
  const usage = await typeUsage();
  const used = names.find((n) => usage.get(n));
  if (used) throw new Errors.ConflictError(`The credential type '${used}' is used by ${usage.get(used)} credential(s): it cannot be renamed nor removed`);
}

/**
 * Refuses to take away a repository whose types credentials are made from (deleted, turned off, or
 * no longer used for them) : their jobs would stop.
 *
 * Args:
 *   repository (string): the repository.
 *
 * Raises:
 *   ConflictError: one of its types is used.
 */
export async function assertRepositoryUnused(repository) {
  const names = (await listTypes()).filter((f) => f.repository === repository).map((f) => f.name);
  if (!names.length) return;
  const usage = await typeUsage();
  const used = names.find((n) => usage.get(n));
  if (used) throw new Errors.ConflictError(`Repository '${repository}' gives the credential type '${used}', used by ${usage.get(used)} credential(s): remove them first`);
}

/**
 * The fields each type keeps secret, to show its credentials by (lib/credentialInputs.js showInputs).
 *
 * Returns:
 *   Promise<Map<string, string[]>>: the ids of its secret fields, by the type's name.
 */
export async function secretFields() {
  const valid = (await listTypes()).filter((f) => !f.error);
  return new Map(valid.map((f) => [f.name, f.type.inputs.fields.filter((x) => x.secret).map((x) => x.id)]));
}

// ===========================================================================
// ITS EARLIER VERSIONS (the designer's Restore : lib/fileVersions.js)
// ===========================================================================

/**
 * The earlier versions of a type : the git history of the file that holds its definition.
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: { name, repository, file, source ('git'), versions }.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 */
export async function typeVersions(name) {
  const { repository, file } = await getType(name);
  return { name, repository, file, source: "git", versions: await gitVersions(Repo.folderOf(repository), file) };
}

/**
 * One earlier version of a type : its entry in its file as that commit had it ; a file without an
 * entry of its name then is given whole, and said so.
 *
 * Args:
 *   name (string): its name.
 *   id (string): the commit, as typeVersions lists it.
 *
 * Returns:
 *   Promise<object>: { name, id, file, entry (true : content is the entry's YAML ; false : the whole
 *     file's text), content }.
 *
 * Raises:
 *   NotFoundError: no repository gives it, or its file has no such version.
 *   BadRequestError: the id is no commit id.
 */
export async function typeVersion(name, id) {
  const { repository, file } = await getType(name);
  const text = await gitVersion(Repo.folderOf(repository), file, id);
  try {
    const parsed = YAML.parse(text);
    const list = parsed?.[fileKeyIn(USAGE, parsed)];
    const entry = Array.isArray(list) ? list.find((e) => String(e?.name ?? "").trim() === name) : null;
    if (entry) return { name, id, file, entry: true, content: YAML.stringify(entry) };
  } catch (e) {
    logger.debug(`Version ${id} of ${repository}/${file} does not read as YAML: ${e.message}`);
  }
  return { name, id, file, entry: false, content: text };
}

// ===========================================================================
// WRITING THEM
// ===========================================================================

/**
 * The file a new type goes to : one of its name in the credential_types folder, not there yet.
 *
 * Args:
 *   repository (string): the repository.
 *   name (string): the type's name.
 *
 * Returns:
 *   string: the file, relative to the repository.
 */
function newFileOf(repository, name) {
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "credential_type";
  for (let n = 1; ; n++) {
    const file = `${NEW_FOLDER}/${slug}${n > 1 ? `_${n}` : ""}.yaml`;
    if (!fs.existsSync(fileInRepository(Repo.folderOf(repository), file))) return file;
  }
}

/**
 * Saves a type : over its entry where its old name is, else to a file of its own in the repository
 * given (the only one, when there is one).
 *
 * Args:
 *   input (object): the definition.
 *   opts (object): { original (its name before, for an existing one), repository (where a new one
 *     goes) }.
 *
 * Returns:
 *   Promise<object>: { name, repository, file }.
 *
 * Raises:
 *   BadRequestError: the definition is not valid, no repository is used for credential types, or
 *     which one a new type goes to is not said.
 *   ConflictError: another type has its name, or it is renamed while credentials use it.
 *   NotFoundError: the original is not there any more.
 */
export async function saveType(input, opts = {}) {
  const type = normalizeType(input);
  const all = await listTypes();
  const original = opts.original ? await getType(opts.original) : null;
  if (all.some((f) => f.name === type.name && f.name !== original?.name)) throw new Errors.ConflictError(`A credential type named '${type.name}' exists already`);
  if (original && original.name !== type.name) await assertTypesUnused([original.name]);
  let repository = original?.repository;
  if (!repository) {
    const repos = await typeRepositories();
    if (!repos.length) throw new Errors.BadRequestError("No repository is used for credential types: turn the usage on for one first");
    repository = opts.repository || (repos.length === 1 ? repos[0] : "");
    if (!repos.includes(repository)) throw new Errors.BadRequestError(`Say which repository the credential type goes to: ${repos.join(", ")}`);
    if (!fs.existsSync(Repo.folderOf(repository))) throw new Errors.ConflictError(`Repository '${repository}' is not cloned yet: pull it first`);
  }
  const file = await withWriteClaim(repository, async () => {
    const rel = original?.file || newFileOf(repository, type.name);
    const abs = fileInRepository(Repo.folderOf(repository), rel);
    const text = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
    const next = original
      ? editListEntry(text, TYPES_KEY, original.name, (doc, map) => applyEdits(doc, map, Object.fromEntries(KEY_ORDER.map((k) => [k, type[k]])), KEY_ORDER))
      : appendListEntries(text, TYPES_KEY, [type], KEY_ORDER);
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, next, "utf8");
    return rel;
  });
  forgetScans();
  logger.notice(`Saved credential type '${type.name}' in ${repository}/${file}`);
  return { name: type.name, repository, file };
}

/**
 * Removes a type's entry from its file (the file too, when nothing is left in it).
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: { name, repository, file }.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 *   ConflictError: credentials are made from it.
 */
export async function removeType(name) {
  const { repository, file } = await getType(name);
  await assertTypesUnused([name]);
  await withWriteClaim(repository, async () => {
    const abs = fileInRepository(Repo.folderOf(repository), file);
    const out = removeListEntry(fs.readFileSync(abs, "utf8"), TYPES_KEY, name);
    if (!out.empty) return fs.promises.writeFile(abs, out.text, "utf8");
    await fs.promises.unlink(abs);
    // its folder goes with it, when nothing else is left in it
    const dir = path.dirname(abs);
    if (file.includes("/") && !(await fs.promises.readdir(dir)).length) await fs.promises.rmdir(dir);
  });
  forgetScans();
  logger.notice(`Removed credential type '${name}' from ${repository}/${file}`);
  return { name, repository, file };
}

/**
 * Commits and pushes the credential types' repositories.
 *
 * Args:
 *   username (string): who pushes (in the commit message).
 *
 * Returns:
 *   Promise<object>: { repository (the names, comma separated), output }.
 *
 * Raises:
 *   BadRequestError: no repository is used for credential types.
 */
export async function pushTypes(username) {
  const names = await typeRepositories();
  if (!names.length) throw new Errors.BadRequestError("No repository is used for credential types");
  const outputs = [];
  for (const name of names) outputs.push(await Repository.sync(name, username, `Credential types sync by ${username || "AnsibleForms"}`));
  return { repository: names.join(", "), output: outputs.join("\n") };
}

export default { listTypes, getType, definitionOf, typeUsage, assertTypesUnused, assertRepositoryUnused, secretFields, typeVersions, typeVersion, saveType, removeType, pushTypes, typeRepositories };
