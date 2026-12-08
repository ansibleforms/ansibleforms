'use strict';
/******************************************************************/
/*                                                                */
/*  The EE images : the definitions a builder builds an RTE      */
/*  from, kept in the repositories used for them (use_for_rte),   */
/*  entries of a runner_execution_environments: list in any of their YAML files      */
/*  (lib/repoObjects/types.js), any name, any folder. Read from   */
/*  the files as they are, never copied into the database ; a     */
/*  save writes the entry back where it was (its comments and     */
/*  the rest of the file kept), a new one to rte.yaml in a folder */
/*  of its name, and Push commits and pushes. An image's          */
/*  name is unique across the repositories : two of a name are    */
/*  both said, neither built.                                     */
/*                                                                */
/******************************************************************/
import path from "path";
import mysql from "../models/db.model.js";
import Repo from "../models/repo.model.js";
import Repository from "../models/repository.model.js";
import Errors from "./errors.js";
import logger from "./logger.js";
import { scanTexts, forgetScans } from "./repoObjects/repoFiles.js";
import { ContentSnapshot, rootPath } from "./contentFs.js";
import { fileKeyOf, fileKeysOf, fileKeyIn } from "./repoObjects/types.js";
import { editListEntry, appendListEntries, removeListEntry, applyEdits, fileInRepository } from "./repoObjects/yamlFile.js";
import { withWriteClaim } from "./repoObjects/engine.js";
import { gitVersions, gitVersion } from "./fileVersions.js";
import YAML from "yaml";
import { pythonOf, newestAnsibleCore, ansibleCoreMisfit, PYTHONS, DEFAULT_PYTHON } from "./eeDockerfile.js";
import { ENABLED } from "./enabledRecords.js";

// the key its files give it by, and the file a new one goes to
export const RTE_KEY = fileKeyOf("rte");

// the keys a file gave its definitions by before 7.10.0 (runner_rte:), still read
const LEGACY_KEYS = fileKeysOf("rte").slice(1);

/**
 * A file's text with its definitions under RTE_KEY : a key it had before (runner_rte:) renamed on
 * its own line, everything else (comments, order, spacing) as it was.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   string: the text, its key renamed when it was an old one.
 */
export function withCurrentKey(text) {
  let out = String(text ?? "");
  for (const old of LEGACY_KEYS) out = out.replace(new RegExp(`^(["']?)${old}\\1([ \\t]*:)`, "m"), `$1${RTE_KEY}$1$2`);
  return out;
}
export const NEW_FILE = "rte.yaml";

/**
 * The file a new image goes to : rte.yaml of a folder of its name, the folder that holds the image
 * in its repository (its name is a valid folder name, NAME), at the repository's root or in the
 * folder given.
 *
 * Args:
 *   name (string): the image's name.
 *   folder (string, optional): the folder its own folder goes in ('' : the repository's root).
 *
 * Returns:
 *   string: its file's path in the repository.
 */
export const folderFileOf = (name, folder = "") => (folder ? `${folder}/${name}/${NEW_FILE}` : `${name}/${NEW_FILE}`);

// a folder's name, one part of the folder a new image goes in : no dot first (no hidden folder, no
// '.' nor '..'), no slash nor space
const FOLDER_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/**
 * The folder a new image goes in, as given (POST /api/v2/ee-images folder) : a path relative to the
 * repository's root, its parts folder names, never leading out of it. A slash at its end goes.
 *
 * Args:
 *   folder (string): the folder given ('' or nothing : the repository's root).
 *
 * Returns:
 *   string: the folder, normalized ('' for the root).
 *
 * Raises:
 *   BadRequestError: it is absolute, has '..', an empty part or a part that is no folder name.
 */
export function folderOfNew(folder) {
  if (folder === undefined || folder === null) return "";
  if (typeof folder !== "string") throw new Errors.BadRequestError("The folder must be a path");
  // the slashes at its end dropped one by one : a regular expression on a given text could be slow
  let f = folder.trim();
  while (f.endsWith("/")) f = f.slice(0, -1);
  if (!f) return "";
  if (f.startsWith("/") || !f.split("/").every((part) => FOLDER_PART.test(part))) {
    throw new Errors.BadRequestError(`'${folder}' is no folder of the repository: a relative path of folder names, without '..'`);
  }
  return f;
}

// the order an entry's keys are written in
export const KEY_ORDER = ["name", "description", "arch", "python", "ansible_core", "ansible_collections", "python_packages", "os_packages", "registry", "sbom", "sign"];


// ===========================================================================
// A DEFINITION
// ===========================================================================

// the architectures an image is built for : one, or all (one multi-architecture image, as the
// published EE images) ; the builder needs QEMU on its host for the one it is not
export const ARCHES = ["all", "amd64", "arm64"];
export const DEFAULT_ARCH = "all";
// an image's name : a registry repository's last part, lower case
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
// an OS package : a debian package name, never more (it goes on a RUN line)
const OS_PACKAGE = /^[a-z0-9][a-z0-9.+-]*$/;
// a collection : namespace.name
const COLLECTION = /^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/;
// a version : no spaces nor quotes (ansible-core goes on a RUN line, quoted)
const VERSION = /^[0-9][0-9A-Za-z.+-]*$/;
// a registry repository : lower case path parts
const REPOSITORY = /^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/;
// a tag : a registry tag
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/**
 * A definition checked and in its canonical shape : what is saved, shown and built.
 *
 * Args:
 *   input (object): the definition as given (a file's entry, an API body).
 *
 * Returns:
 *   object: the definition.
 *
 * Raises:
 *   BadRequestError: a field is missing or not valid ; ansible-core does not run on its python.
 */
export function normalizeImage(input) {
  const bad = (m) => {
    throw new Errors.BadRequestError(m);
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("An execution environment is a map of its fields");
  const name = String(input.name ?? "").trim();
  if (!NAME.test(name)) bad(`'${name}' is no valid image name: lower case letters, digits, dots, dashes and underscores`);
  const image = { name };
  if (input.description) image.description = String(input.description).trim();
  // what it is built for : both architectures when none is said
  const arch = String(input.arch ?? DEFAULT_ARCH).trim() || DEFAULT_ARCH;
  if (!ARCHES.includes(arch)) bad(`arch must be one of ${ARCHES.join(", ")}`);
  image.arch = arch;
  // its python (the newest when none is given) ; its ansible-core, the newest that runs on it when
  // none is given : every image is built from rte-base with both (lib/eeDockerfile.js)
  const python = String(input.python ?? DEFAULT_PYTHON).trim();
  if (!PYTHONS.includes(python)) bad(`python must be one of ${PYTHONS.join(", ")}`);
  image.python = python;
  const ansibleCore = String(input.ansible_core ?? "").trim() || newestAnsibleCore(python);
  if (ansibleCore) {
    if (!VERSION.test(ansibleCore)) bad(`'${ansibleCore}' is no valid ansible-core version`);
    image.ansible_core = ansibleCore;
    const misfit = ansibleCoreMisfit(ansibleCore, pythonOf(image));
    if (misfit) bad(misfit);
  }
  const list = (key) => {
    const v = input[key];
    if (v === undefined || v === null || v === "") return [];
    if (!Array.isArray(v)) bad(`${key} must be a list`);
    return v;
  };
  const collections = list("ansible_collections").map((c) => {
    const entry = typeof c === "string" ? { name: c } : c && typeof c === "object" ? { ...c } : bad("a collection is a name or a map with its name");
    entry.name = String(entry.name ?? "").trim();
    if (!COLLECTION.test(entry.name)) bad(`'${entry.name}' is no collection name (namespace.name)`);
    const out = { name: entry.name };
    if (entry.version !== undefined && entry.version !== null && String(entry.version).trim()) out.version = String(entry.version).trim();
    if (entry.source) out.source = String(entry.source).trim();
    return out;
  });
  if (collections.length) image.ansible_collections = collections;
  const packages = list("python_packages").map((p) => String(p ?? "").trim()).filter(Boolean);
  for (const p of packages) if (/[\r\n]/.test(p) || p.startsWith("-")) bad(`'${p}' is no python package requirement`);
  if (packages.length) image.python_packages = packages;
  const os = list("os_packages").map((p) => String(p ?? "").trim()).filter(Boolean);
  for (const p of os) if (!OS_PACKAGE.test(p)) bad(`'${p}' is no OS package name`);
  if (os.length) image.os_packages = os;
  // the registry it is pushed to and pulled from : its name (a registry of Connections >
  // Registries, which holds its address and names its login), the image's path in it and its tag
  // (app : the app's release) ; a repository: of before read as the path, a tag: beside the
  // registry too
  const reg = input.registry ?? {};
  if (typeof reg !== "object" || Array.isArray(reg)) bad("registry is a map: its name, the image's path in it and its tag");
  const registry = {};
  const registryName = String(reg.name ?? "").trim();
  if (registryName) registry.name = registryName;
  const p = String(reg.path ?? reg.repository ?? "").trim();
  if (p) {
    if (!REPOSITORY.test(p)) bad(`'${p}' is no registry path (lower case, parts separated by /)`);
    registry.path = p;
  }
  const tag = String(reg.tag ?? input.tag ?? "app").trim() || "app";
  if (tag !== "app" && !TAG.test(tag)) bad(`'${tag}' is no valid tag`);
  registry.tag = tag;
  image.registry = registry;
  image.sbom = input.sbom === undefined ? true : !!input.sbom && input.sbom !== "false";
  // signed : with the credential named (a signing key credential's name) ; a key: or a name: of
  // before read as it
  if (input.sign !== undefined && input.sign !== null && input.sign !== false) {
    if (typeof input.sign !== "object" || Array.isArray(input.sign)) bad("sign is a map: the credential it signs with");
    const credential = String(input.sign.credential ?? input.sign.key ?? input.sign.name ?? "").trim();
    if (credential) image.sign = { credential };
  }
  return image;
}

// ===========================================================================
// READING THEM
// ===========================================================================

/**
 * The repositories used for EE images, by name.
 *
 * Returns:
 *   Promise<string[]>: their names.
 */
export async function rteRepositories() {
  const rows = await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_rte AND ${ENABLED} ORDER BY name`);
  return rows.map((r) => r.name).filter((n) => Repo.isValidName(n));
}

/**
 * Every EE image of every repository used for them, each with where it is ; an entry that is not
 * valid is listed with its error, two of a name with theirs.
 *
 * Returns:
 *   Promise<object[]>: { name, repository, file, image (normalized ; the raw entry when not valid),
 *   error }, by name.
 */
export async function listImages() {
  const found = [];
  for (const repository of await rteRepositories()) {
    // its files as the database holds them (read in after each git operation)
    const { snap, root } = await snapshotOf(repository);
    const scan = scanTexts(Repo.folderOf(repository), snap.filesUnder(root));
    for (const { file, value } of scan.holding("rte")) {
      for (const entry of value || []) {
        let image = entry;
        let error = "";
        try {
          image = normalizeImage(entry);
        } catch (e) {
          error = e.message;
        }
        found.push({ name: String(entry?.name ?? ""), repository, file, image, error });
      }
    }
  }
  const count = new Map();
  for (const f of found) count.set(f.name, (count.get(f.name) || 0) + 1);
  for (const f of found) {
    if (count.get(f.name) > 1 && !f.error) {
      const where = found.filter((o) => o.name === f.name).map((o) => `${o.repository}/${o.file}`);
      f.error = `the name is given ${where.length} times (${where.join(", ")}): rename all but one`;
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name) || a.repository.localeCompare(b.repository));
}

/**
 * One image.
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: as listImages gives it.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 */
export async function getImage(name) {
  const found = (await listImages()).filter((f) => f.name === name);
  if (!found.length) throw new Errors.NotFoundError(`There is no execution environment named '${name}'`);
  return found[0];
}

// ===========================================================================
// ITS EARLIER VERSIONS (the designer's Restore : lib/fileVersions.js)
// ===========================================================================

/**
 * The earlier versions of an image : the git history of the file that holds its definition.
 *
 * Args:
 *   name (string): its name.
 *
 * Returns:
 *   Promise<object>: { name, repository, file, source ('git'), versions: [{ id, date, author,
 *     subject, current (the file's text is the one saved now) }] }.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 */
export async function imageVersions(name) {
  const { repository, file } = await getImage(name);
  const versions = await gitVersions(Repo.folderOf(repository), file);
  return { name, repository, file, source: "git", versions };
}

/**
 * One earlier version of an image : its entry in its file as that commit had it (normalized when
 * it is valid, as the editor shows it) ; a file without an entry of its name then (renamed since,
 * a key of before) is given whole, and said so.
 *
 * Args:
 *   name (string): its name.
 *   id (string): the commit, as imageVersions lists it.
 *
 * Returns:
 *   Promise<object>: { name, id, file, entry (true : content is the entry's YAML ; false : the
 *     whole file's text), content }.
 *
 * Raises:
 *   NotFoundError: no repository gives it, or its file has no such version.
 *   BadRequestError: the id is no commit id.
 */
export async function imageVersion(name, id) {
  const { repository, file } = await getImage(name);
  const text = await gitVersion(Repo.folderOf(repository), file, id);
  // step 1 : its entry then, by its name, among the file's runner_execution_environments: list
  let entry = null;
  try {
    const parsed = YAML.parse(text);
    const list = parsed?.[fileKeyIn("rte", parsed)];
    if (Array.isArray(list)) entry = list.find((e) => e && typeof e === "object" && String(e.name ?? "") === name) || null;
  } catch (e) {
    logger.debug(`Version ${id} of ${repository}/${file} does not read as YAML: ${e.message}`);
  }
  if (!entry) return { name, id, file, entry: false, content: text };
  // step 2 : in the shape the editor gives it, when it is valid
  let shaped = entry;
  try {
    shaped = normalizeImage(entry);
  } catch {
    // as it was written
  }
  return { name, id, file, entry: true, content: YAML.stringify(shaped) };
}

// ===========================================================================
// WRITING THEM
// ===========================================================================

/**
 * A repository's files, as the database holds them.
 *
 * Args:
 *   repository (string): the repository.
 *
 * Returns:
 *   Promise<object>: { snap (a ContentSnapshot of it), root (its path, /@content/repo/<name>) }.
 */
async function snapshotOf(repository) {
  const snap = await new ContentSnapshot().load([{ repository }]);
  return { snap, root: rootPath({ repository }) };
}

/**
 * A file of a repository, read ('' for a new one) : its path checked to stay in the repository.
 *
 * Args:
 *   snap (ContentSnapshot): the repository's files.
 *   repository (string): the repository.
 *   file (string): its path in it.
 *
 * Returns:
 *   object: { p (its path in the snapshot), text }.
 */
function fileOf(snap, repository, file) {
  // refused when it leaves the repository (the same check as on disk)
  fileInRepository(Repo.folderOf(repository), file);
  const p = `${rootPath({ repository })}/${file}`;
  return { p, text: snap.exists(p) ? snap.read(p) : "" };
}

/**
 * Saves an image : over its entry where its old name is (a rename included, its folder renamed with
 * it when the folder is its own), else as rte.yaml of a new folder of its name in the repository
 * given (the only one, when there is one), at its root or in the folder given.
 *
 * Args:
 *   input (object): the definition.
 *   opts (object): { original (its name before, for an existing one), user (who saves), repository (where a new one
 *     goes), folder (the folder of the repository a new one's own folder goes in, '' : its root) }.
 *
 * Returns:
 *   Promise<object>: { name, repository, file }.
 *
 * Raises:
 *   BadRequestError: the definition is not valid, no repository is used for EE images, which one
 *     a new image goes to is not said, or its folder is not one of the repository.
 *   ConflictError: another image has its name.
 *   NotFoundError: the original is not there any more.
 */
export async function saveImage(input, opts = {}) {
  const image = normalizeImage(input);
  const folder = folderOfNew(opts.folder);
  const all = await listImages();
  const original = opts.original ? all.find((f) => f.name === opts.original) : null;
  if (opts.original && !original) throw new Errors.NotFoundError(`There is no execution environment named '${opts.original}'`);
  if (all.some((f) => f.name === image.name && f !== original)) throw new Errors.ConflictError(`An execution environment named '${image.name}' exists already`);
  let repository = original?.repository;
  let file = original?.file;
  if (!repository) {
    const repos = await rteRepositories();
    if (!repos.length) throw new Errors.BadRequestError("No repository is used for execution environments: turn the usage on for one first");
    repository = opts.repository || (repos.length === 1 ? repos[0] : "");
    if (!repos.includes(repository)) throw new Errors.BadRequestError(`Say which repository the execution environment goes to: ${repos.join(", ")}`);
    // a folder of its own, named after it : the image's folder in the repository (in the folder
    // given, made with it)
    file = folderFileOf(image.name, folder);
  }
  await withWriteClaim(repository, async () => {
    const { snap } = await snapshotOf(repository);
    const { p, text } = fileOf(snap, repository, file);
    let next;
    if (original) {
      next = editListEntry(withCurrentKey(text), RTE_KEY, original.name, (doc, map) => {
        // every field set from the definition, one it no longer gives removed
        // the keys of before (base:, collections:, tag:) go : the python says the base now, the
        // collections are ansible_collections:, the tag is the registry's
        const edits = { base: undefined, collections: undefined, tag: undefined, ...Object.fromEntries(KEY_ORDER.map((k) => [k, image[k]])) };
        applyEdits(doc, map, edits, KEY_ORDER);
      });
    } else {
      next = appendListEntries(withCurrentKey(text), RTE_KEY, [image], KEY_ORDER);
    }
    snap.write(p, next);
    // renamed, in a folder of its own (its old name, holding only it, at the root or in a folder) :
    // the folder takes the new name (each of its files moved), unless one of that name is there
    const parent = path.posix.dirname(path.posix.dirname(file));
    const above = parent === "." ? "" : parent;
    if (original && original.name !== image.name && file === folderFileOf(original.name, above)) {
      const alone = all.filter((f) => f.repository === repository && f.file === file).length === 1;
      // its name is a plain folder name (NAME : no slash, no leading dot), so it stays in the repository
      const from = path.posix.dirname(p);
      const to = `${path.posix.dirname(from)}/${image.name}`;
      if (alone && !snap.exists(to)) {
        for (const f of snap.filesUnder(from)) {
          snap.write(`${to}/${f.file}`, f.text);
          snap.remove(`${from}/${f.file}`);
        }
        file = folderFileOf(image.name, above);
      }
    }
    // saved : the database, then the working tree for the Push
    await snap.save({ user: opts.user });
  });
  forgetScans();
  logger.notice(`Saved execution environment '${image.name}' in ${repository}/${file}`);
  return { name: image.name, repository, file };
}

/**
 * Removes an image's entry from its file (the file too, when nothing is left in it).
 *
 * Args:
 *   name (string): its name.
 *   user (string|null): who removes it.
 *
 * Returns:
 *   Promise<object>: { name, repository, file }.
 *
 * Raises:
 *   NotFoundError: no repository gives it.
 */
export async function removeImage(name, user = null) {
  const { repository, file } = await getImage(name);
  await withWriteClaim(repository, async () => {
    const { snap } = await snapshotOf(repository);
    const { p, text } = fileOf(snap, repository, file);
    const out = removeListEntry(withCurrentKey(text), RTE_KEY, name);
    // nothing left in it : the file goes (the folders it leaves empty with it, renderToTree)
    if (out.empty) snap.remove(p);
    else snap.write(p, out.text);
    await snap.save({ user });
  });
  forgetScans();
  logger.notice(`Removed execution environment '${name}' from ${repository}/${file}`);
  return { name, repository, file };
}

/**
 * Commits and pushes the EE images' repositories.
 *
 * Args:
 *   username (string): who pushes (in the commit message).
 *
 * Returns:
 *   Promise<object>: { repository (the names, comma separated), output }.
 *
 * Raises:
 *   BadRequestError: no repository is used for EE images.
 */
export async function pushImages(username) {
  const names = await rteRepositories();
  if (!names.length) throw new Errors.BadRequestError("No repository is used for execution environments");
  const outputs = [];
  for (const name of names) outputs.push(await Repository.sync(name, username, `Execution environments sync by ${username || "AnsibleForms"}`));
  return { repository: names.join(", "), output: outputs.join("\n") };
}

/**
 * A definition as one text whatever the order of its keys : two definitions that build the same
 * image read the same.
 *
 * Args:
 *   value (any): the definition, or a part of it.
 *
 * Returns:
 *   string: its canonical JSON.
 */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

/**
 * Whether an execution environment needs a build : it never built well, its definition changed since
 * its last good build (both read the same way, keys of before included), or that build was for
 * another release of the app while it is tagged app.
 *
 * Args:
 *   found (object): the execution environment ({ name, image, error }), as listImages gives it.
 *   builds (object[]): the builds, newest first (eeBuilds.listBuilds).
 *   appVersion (string): the app's release.
 *
 * Returns:
 *   boolean: true when it should be built again.
 */
export function needsBuild(found, builds, appVersion) {
  if (found?.error) return false;
  const last = (builds || []).find((b) => b.image === found.name && b.status === "success");
  if (!last?.definition) return true;
  let then;
  try {
    then = normalizeImage(last.definition);
  } catch {
    return true;
  }
  if (canonical(then) !== canonical(found.image)) return true;
  return (found.image?.registry?.tag || "app") === "app" && !!last.appVersion && last.appVersion !== appVersion;
}

export default { needsBuild, normalizeImage, listImages, getImage, imageVersions, imageVersion, saveImage, removeImage, pushImages, rteRepositories };
