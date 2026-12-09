// ===========================================================================
// WHERE THE DESIGNER'S VARS FILES, INVENTORIES AND WORKFLOWS ARE (in the database)
// ===========================================================================
// Each kind has roots, as its section lists them : a local one (the kind's local files,
// lib/contentStore.js) and the repositories' (their files, read into the database after each git
// operation, lib/repoContent.js) :
//   - the vars files : the vars/ folder of the first forms repository that has one, else the local
//     ones ;
//   - the inventories : the local ones (a folder each), then each repository used for them, an
//     inventory of its own named after it ;
//   - the workflows : the local ones, then each repository used for them, under its name.
// A root : { prefix (what its paths start with in the explorer : '' for the kind's own root, a
// repository's name for the others), repository (or null), store ({ repository } or { kind }, the
// contentStore root), sub (its folder in the store root : 'vars' for a repository's vars files, ''
// otherwise), root (its path, /@content/..., what the designer's visibility compares), disk (the
// working tree folder of a repository's root ; null for a local one) }.
//
// The absolute paths into the old folders (VARS_FILES_PATH, INVENTORY_PATH, WORKFLOWS_PATH and the
// repositories' working trees) are mapped to their files until 8.0 (contentOfDiskPath).

import path from "path";
import appConfig from "../../config/app.config.js";
import logger from "./logger.js";
import mysql from "../models/db.model.js";
import { ENABLED } from "./enabledRecords.js";
import contentStore from "./contentStore.js";
import { rootPath } from "./contentFs.js";
import Repo from "../models/repo.model.js";

// the kinds whose files these roots hold
export const CONTENT_KINDS = ["vars", "inventories", "workflows"];

// the usage flag of the repositories each kind reads
const USAGE = { inventories: "use_for_inventories", workflows: "use_for_workflows" };

/**
 * A root of a kind.
 *
 * Args:
 *   prefix (string): what its paths start with in the explorer.
 *   store (object): { repository } or { kind }.
 *   sub (string): its folder in the store root ('' for the whole root).
 *
 * Returns:
 *   object: the root (see the header).
 */
function rootOfStore(prefix, store, sub = "") {
  const base = rootPath(store);
  const repository = store.repository || null;
  return {
    prefix,
    repository,
    store,
    sub,
    root: sub ? `${base}/${sub}` : base,
    disk: repository ? path.resolve(Repo.folderOf(repository), sub) : null,
  };
}

/**
 * The repositories a kind reads, by their usage flag : enabled, valid names, sorted by name.
 *
 * Args:
 *   kind (string): 'inventories' or 'workflows'.
 *
 * Returns:
 *   Promise<string[]>: their names.
 */
async function repositoriesOf(kind) {
  try {
    const rows = await mysql.do(
      `SELECT name FROM AnsibleForms.\`repositories\` WHERE ${USAGE[kind]} AND ${ENABLED} ORDER BY name`,
    );
    return (rows || [])
      .map((r) => r.name)
      .filter((n) => Repo.isValidName(n))
      .sort((a, b) => a.localeCompare(b));
  } catch (e) {
    logger.error(`Failed to get the repositories used for ${kind}: ${e.message}`);
    return [];
  }
}

/**
 * The root of the vars files : the vars/ folder of the first forms repository that has files
 * there, else the local vars files.
 *
 * Returns:
 *   Promise<object>: the root.
 */
export async function varsRoot() {
  const { default: Repository } = await import("../models/repository.model.js");
  for (const repo of await Repository.findFormsRepositories()) {
    if (!Repo.isValidName(repo.name)) continue;
    const files = await contentStore.list({ repository: repo.name }, { prefix: "vars" });
    if (files.length) return rootOfStore("", { repository: repo.name }, "vars");
  }
  return rootOfStore("", { kind: "vars" });
}

/**
 * The roots of a kind.
 *
 * Args:
 *   kind (string): 'vars', 'inventories' or 'workflows'.
 *
 * Returns:
 *   Promise<object[]>: the roots, the kind's own first.
 */
export async function contentRoots(kind) {
  if (kind === "vars") return [await varsRoot()];
  const local = rootOfStore("", { kind });
  return [local, ...(await repositoriesOf(kind)).map((name) => rootOfStore(name, { repository: name }))];
}

/**
 * The path of a file in its store root.
 *
 * Args:
 *   root (object): a root (contentRoots).
 *   inner (string): the file, relative to the root.
 *
 * Returns:
 *   string: its path in the store root.
 */
export function storePath(root, inner) {
  return root.sub ? `${root.sub}/${inner}` : inner;
}

/**
 * The files of a root, relative to it.
 *
 * Args:
 *   root (object): a root.
 *   opts (object): { content (true : with each file's content) }.
 *
 * Returns:
 *   Promise<object[]>: [{ rel, path (its path in the store root), sha256, size, mode, modifiedAt,
 *     content (a Buffer, when asked) }].
 */
export async function filesOf(root, opts = {}) {
  const rows = opts.content
    ? await contentStore.readAll(root.store, root.sub ? { prefix: root.sub } : {})
    : await contentStore.list(root.store, root.sub ? { prefix: root.sub } : {});
  const cut = root.sub ? root.sub.length + 1 : 0;
  return rows.map((f) => ({ ...f, rel: f.path.slice(cut) }));
}

/**
 * A file of the old folders, by its absolute path on disk : the file of the database it is now.
 * Read for the absolute paths a form may still give (a varsFile, an inventory), deprecated.
 *
 * Args:
 *   abs (string): the absolute path.
 *
 * Returns:
 *   object|null: { store, path } ; null when it is in none of the old folders.
 */
export function contentOfDiskPath(abs) {
  const file = path.resolve(String(abs ?? ""));
  const inside = (folder) => {
    if (!folder) return null;
    const base = path.resolve(folder);
    return file.startsWith(base + path.sep) ? file.slice(base.length + 1).split(path.sep).join("/") : null;
  };
  for (const [kind, folder] of [
    ["vars", appConfig.varsFilesPath],
    ["inventories", appConfig.inventoryPath],
    ["workflows", appConfig.workflowsPath],
  ]) {
    const rel = inside(folder);
    if (rel) return { store: { kind }, path: rel };
  }
  const inRepos = inside(appConfig.repoPath);
  if (inRepos) {
    // <name>/<the repository's files> (Repo.folderOf : its folder in its checkout)
    const [name] = inRepos.split("/");
    if (!Repo.isValidName(name)) return null;
    const rel = inside(Repo.folderOf(name));
    if (rel) return { store: { repository: name }, path: rel };
  }
  return null;
}

/**
 * A file's text, by a path a form gives : relative to a root, or (deprecated) an absolute path
 * into the old folders.
 *
 * Args:
 *   root (object): the root a relative path is read in.
 *   file (string): the path.
 *
 * Returns:
 *   Promise<string|null>: the text ; null when there is no such file.
 */
export async function readIn(root, file) {
  const value = String(file ?? "");
  if (path.isAbsolute(value)) {
    const at = contentOfDiskPath(value);
    if (!at) return null;
    logger.warning(`The path '${value}' is deprecated since 7.11.0 and removed in 8: the files are in the database, name it relative to its section`);
    return contentStore.readText(at.store, at.path);
  }
  return contentStore.readText(root.store, storePath(root, value.replace(/^\.\//, "")));
}

export default { CONTENT_KINDS, varsRoot, contentRoots, storePath, filesOf, contentOfDiskPath, readIn };
