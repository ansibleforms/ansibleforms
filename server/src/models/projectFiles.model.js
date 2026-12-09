'use strict';
// The designer's Playbooks, Vars files, Inventories and Workflows sections. The playbooks are files :
// the playbooks repository's (use_for_playbooks) or the local folder (ANSIBLE_PATH). The vars files,
// the inventories and the workflows are in the database (lib/contentStore.js, their roots
// lib/contentRoots.js) : the local ones, and the repositories' (read in after each git operation) ;
// a save of a repository's file writes it into the working tree too. Listed, read, written and
// deleted here ; a repository's are then pushed to its remote (Push, as the forms' Save to repo).
//
// A kind has one root ; the playbooks the first repository used for them, then each other one under
// its name (a form names it with playbookRepository) ; the inventories have the local folder (one folder per inventory) and
// a root per inventories repository, each an inventory of its own : its paths start with its name
// (production/inventory.yaml), as a local inventory's start with its folder's.
//
// A repository's files its usage types own (each YAML file giving the key of a type the repository
// holds : roles:, credentials:, general: ... ; the images those name : lib/repoObjects/ownedPaths.js)
// are never listed, read, written nor deleted here, in a repository used for these files as well ;
// nor is a file written whose content would give such a key. A form file (Form.formsFileTest : a forms folder's, every yaml file
// of a forms repository serving its forms from its root) is never written nor deleted here : the
// designer's forms write it, checked.
import fs from "fs";
import path from "path";
import YAML from "yaml";
import logger from "../lib/logger.js";
import Errors from "../lib/errors.js";
import appConfig from "../../config/app.config.js";
import ansibleConfig from "../../config/ansible.config.js";
import Repository from "./repository.model.js";
import Repo from "./repo.model.js";
import { configRepoFromPath } from "../lib/forms-git.js";
import contentStore from "../lib/contentStore.js";
import { isContentPath, renderToTree, rootPath } from "../lib/contentFs.js";
import { CONTENT_KINDS, contentRoots, storePath, filesOf } from "../lib/contentRoots.js";
import { workflowsKeyOf } from "../lib/workflowDefs.js";
import { FILE_KINDS, MAX_FILE_BYTES, MAX_LISTED_FILES, safeRelativePath, isInside, isTextBuffer } from "../lib/projectFiles.js";
import { ownerTest, assertNotOwned, assertContentNotOwned } from "../lib/repoObjects/ownedPaths.js";
import Form from "./form.model.js";
import { gitVersions, gitVersion, keepSnapshot, snapshotVersions, snapshotVersion } from "../lib/fileVersions.js";
import { YAML_FILE, savedYamlText } from "../lib/repoObjects/yamlFile.js";

const ProjectFiles = {};

// what a push of each kind says in its commit
const PUSH_LABEL = { playbooks: "Playbooks", vars: "Vars files", inventories: "Inventories", workflows: "Workflows" };

/**
 * The folders of a kind of files and the repository each belongs to.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *
 * Returns:
 *   object[]: { prefix (the name a path starts with : '' for a folder whose paths are its own,
 *     an inventories repository's name), root (absolute folder), repository (its name, or null
 *     for a local folder) }.
 *
 * Raises:
 *   BadRequestError: the kind is not one of FILE_KINDS.
 */
ProjectFiles.roots = async function (kind) {
  if (!FILE_KINDS.includes(kind)) throw new Errors.BadRequestError(`Unknown kind of files '${kind}'`);
  // the vars files, the inventories and the workflows : in the database (their root a /@content
  // path, lib/contentRoots.js)
  if (CONTENT_KINDS.includes(kind)) return contentRoots(kind);
  const root = path.resolve((await Repository.getAnsiblePath()) || ansibleConfig.path);
  const roots = [{ prefix: "", root, repository: configRepoFromPath(root, path.resolve(appConfig.repoPath)) }];
  // the other repositories used for playbooks, each under its name and whole : a form names one
  // with playbookRepository and its playbook runs from that repository's root
  for (const r of (await Repository.playbooksRepositories()).slice(1)) {
    roots.push({ prefix: r.name, root: path.resolve(Repo.folderOf(r.name)), repository: r.name });
  }
  return roots;
};

/**
 * The root a path of a kind is in, and the path inside it : a repository's when its first part
 * names one, else the folder whose paths are its own.
 *
 * Args:
 *   kind (string): the kind.
 *   rel (string): the path, as the explorer shows it.
 *
 * Returns:
 *   object: { root, repository, prefix, inner (the path inside the root) }.
 *
 * Raises:
 *   BadRequestError: the path names no root of the kind.
 */
async function rootOf(kind, rel) {
  return rootIn(await ProjectFiles.roots(kind), rel);
}

/**
 * The root a path is in, among a kind's roots already read (rootOf's rule).
 *
 * Args:
 *   roots (object[]): the kind's roots (ProjectFiles.roots).
 *   rel (string): the path, as the explorer shows it.
 *
 * Returns:
 *   object: { root, repository, prefix, inner }.
 *
 * Raises:
 *   BadRequestError: the path names no root of the kind.
 */
function rootIn(roots, rel) {
  const parts = String(rel ?? "").replace(/^\/+/, "").split("/");
  const repo = roots.find((r) => r.prefix && r.prefix === parts[0]);
  if (repo) return { ...repo, inner: parts.slice(1).join("/") };
  const own = roots.find((r) => !r.prefix);
  if (!own) throw new Errors.BadRequestError(`'${rel}' is in none of the folders`);
  return { ...own, inner: rel };
}

/**
 * The absolute path of a file of a kind, refused when it would leave its folder (a '..' or a
 * link pointing out of it).
 *
 * Args:
 *   root (string): the kind's folder.
 *   rel (string): the file's path, relative to it.
 *
 * Returns:
 *   object: { rel (normalized), abs (absolute) }.
 *
 * Raises:
 *   BadRequestError: the path is not valid, or leads out of the folder.
 */
async function resolveIn(root, rel) {
  let safe;
  try {
    safe = safeRelativePath(rel);
  } catch (e) {
    throw new Errors.BadRequestError(e.message);
  }
  const abs = path.resolve(root, safe);
  if (!isInside(root, abs)) throw new Errors.BadRequestError(`'${rel}' is not a valid file path`);
  // a root of the database : no hidden part (a dot file is never read in), nothing on disk
  if (isContentPath(root)) {
    if (safe.split("/").some((x) => x.startsWith("."))) throw new Errors.BadRequestError(`'${rel}' is not a valid file path`);
    return { rel: safe, abs };
  }
  // the deepest part that exists, as the disk resolves it (links followed), stays inside too
  const realRoot = await fs.promises.realpath(root).catch(() => root);
  let probe = abs;
  while (probe !== root && !fs.existsSync(probe)) probe = path.dirname(probe);
  if (probe !== root) {
    const real = await fs.promises.realpath(probe);
    if (real !== realRoot && !isInside(realRoot, real)) throw new Errors.BadRequestError(`'${rel}' is not a valid file path`);
  }
  return { rel: safe, abs };
}

/**
 * The absolute paths of files of a kind, as the explorer shows them : what the designer's
 * visibility of the playbooks and the workflows compares (lib/designerForms.js).
 *
 * Args:
 *   kind (string): the kind.
 *   rels (string[]): the paths.
 *
 * Returns:
 *   Promise<Map<string, string>>: each path's absolute one (a path naming no root left out).
 */
ProjectFiles.absolutes = async function (kind, rels) {
  const roots = await ProjectFiles.roots(kind);
  const out = new Map();
  for (const rel of rels || []) {
    try {
      // a repository's file of the database : its working tree's path, the one its playbooks and
      // its forms are compared by
      const { root, inner, disk } = rootIn(roots, rel);
      out.set(rel, path.resolve(disk || root, String(inner).replace(/^\/+/, "")));
    } catch {
      // a path of no folder : nothing to compare
    }
  }
  return out;
};

/**
 * A file of a kind as a read, a save or a delete resolves it : its absolute path, and its path as
 * those name it in what they answer. A request refused for a file hidden from the user answers in
 * the same words (lib/designerForms.js).
 *
 * Args:
 *   kind (string): the kind.
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   Promise<object>: { abs, name }.
 *
 * Raises:
 *   BadRequestError: the path names no root of the kind, is not valid, or leads out of it.
 */
ProjectFiles.locate = async function (kind, rel) {
  const { root, prefix, inner, disk } = await rootOf(kind, rel);
  const file = await resolveIn(root, inner);
  // a repository's file of the database : its working tree's path (ProjectFiles.absolutes)
  return { abs: disk ? path.join(disk, file.rel) : file.abs, name: shown(prefix, file.rel) };
};

/**
 * Refuses a write of a form file (Form.formsFileTest) : the designer's forms write them, checked
 * (their names, their roles, their validation, the forms hidden from a designer) ; here none of it
 * would apply.
 *
 * Args:
 *   abs (string): the path.
 *   name (string): the path as the request names it.
 *
 * Raises:
 *   Errors.AccessDeniedError: it is a form file.
 */
async function assertNotFormsFile(abs, name) {
  if ((await Form.formsFileTest())(abs)) {
    throw new Errors.AccessDeniedError(`'${name}' is a form file: it is written by the designer's forms, where it is checked`);
  }
}

/** A path as the explorer shows it : its root's prefix first, when the kind has several. */
const shown = (prefix, rel) => (prefix ? `${prefix}/${rel}` : rel);

/**
 * The files of a kind : every file below its folders (hidden ones and links left out), with
 * whether its repositories have changes not pushed yet.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *
 * Returns:
 *   object: { repository (the repositories' names, comma separated, or null), repositories
 *     ([{ name, prefix, dirty }]), exists (a folder is there), truncated (more than
 *     MAX_LISTED_FILES), dirty (a repository has changes to push), roots (the prefixes, '' for
 *     one root), path (the absolute folder of the kind's own root, prefix '' : the explorer's
 *     root row names a local one by it), files: [{ path, size, modified }] }.
 */
ProjectFiles.list = async function (kind) {
  const roots = await ProjectFiles.roots(kind);
  const files = [];
  let truncated = false;
  // what the repositories' usage types own, wherever a root is (a local folder may hold them)
  const owned = await ownerTest();
  // breadth first, one folder at a time, at most 12 deep
  // a local inventory's folder named as an inventories repository is hidden by it
  const repoNames = new Set(roots.map((r) => r.prefix).filter(Boolean));
  const walk = async (dir, rel, depth, prefix) => {
    if (depth > 12 || truncated) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      logger.warning(`Cannot list ${dir}: ${e.message}`);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!prefix && depth === 0 && repoNames.has(entry.name)) {
        logger.warning(`The folder ${entry.name} of ${dir} is hidden by the inventories repository of that name`);
        continue;
      }
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(childAbs, childRel, depth + 1, prefix);
      } else if (entry.isFile()) {
        // a file a usage type of the repository owns : not the designer's
        if (owned(childAbs)) continue;
        if (files.length >= MAX_LISTED_FILES) {
          truncated = true;
          return;
        }
        const stat = await fs.promises.stat(childAbs);
        files.push({ path: shown(prefix, childRel), size: stat.size, modified: stat.mtime });
      }
    }
  };
  // a root of the database : its files, as the walk would list them
  const listStored = async (r) => {
    for (const f of await filesOf(r)) {
      const parts = f.rel.split("/");
      if (parts.length > 13 || parts.some((x) => x.startsWith("."))) continue;
      if (!r.prefix && repoNames.has(parts[0])) continue;
      if (r.disk && owned(path.join(r.disk, f.rel))) continue;
      if (files.length >= MAX_LISTED_FILES) {
        truncated = true;
        return;
      }
      files.push({ path: shown(r.prefix, f.rel), size: f.size, modified: f.modifiedAt });
    }
  };
  // a local folder of the database's named as an inventories repository : hidden by it (said once)
  for (const r of roots.filter((x) => x.store && !x.prefix)) {
    const tops = new Set((await filesOf(r)).map((f) => f.rel.split("/")[0]));
    for (const name of tops) if (repoNames.has(name)) logger.warning(`The local inventory ${name} is hidden by the inventories repository of that name`);
  }
  let exists = false;
  const repositories = [];
  for (const r of roots) {
    // a root of the database is always there (empty, it lists nothing)
    const here = r.store ? true : fs.existsSync(r.root);
    exists = exists || here;
    if (r.store) await listStored(r);
    else if (here) await walk(r.root, "", 0, r.prefix);
    if (r.repository) {
      let dirty = false;
      if (r.store ? fs.existsSync(r.disk) : here) {
        try {
          dirty = await Repo.hasChanges(r.repository);
        } catch (e) {
          logger.warning(`Cannot tell whether '${r.repository}' has changes: ${e.message}`);
        }
      }
      // where its root is in the repository ('playbooks' for the first playbooks repository's
      // playbooks folder, '' for its root) : a form naming it with playbookRepository names its
      // playbook from the repository's root
      const folder = path.relative(path.resolve(Repo.folderOf(r.repository)), r.disk || r.root).split(path.sep).join("/");
      repositories.push({ name: r.repository, prefix: r.prefix, folder: folder.startsWith("..") ? "" : folder, dirty });
    }
  }
  return {
    repository: repositories.length ? repositories.map((r) => r.name).join(", ") : null,
    repositories,
    roots: roots.map((r) => r.prefix),
    // a local root of the database : its path /@content/local/<kind>, the explorer names it by its kind
    path: roots.find((r) => !r.prefix && !r.repository)?.root || null,
    local: roots.some((r) => !r.prefix && r.store && !r.repository),
    exists,
    truncated,
    dirty: repositories.some((r) => r.dirty),
    files,
  };
};

/**
 * A file's content.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   object: { path, content }.
 *
 * Raises:
 *   NotFoundError: there is no such file.
 *   AccessDeniedError: a usage type of its repository owns the file (lib/repoObjects/ownedPaths.js).
 *   BadRequestError: the path is not valid, the file is too big or not text.
 */
ProjectFiles.read = async function (kind, rel) {
  const r = await rootOf(kind, rel);
  const { root, repository, prefix, inner } = r;
  const file = await resolveIn(root, inner);
  if (r.store) {
    const name = shown(prefix, file.rel);
    if (r.disk) await assertNotOwned(repository, path.join(r.disk, file.rel), name);
    const stored = await contentStore.read(r.store, storePath(r, file.rel));
    if (!stored) throw new Errors.NotFoundError(`File '${name}' not found`);
    if (stored.size > MAX_FILE_BYTES) throw new Errors.BadRequestError(`File '${name}' is too big to edit here`);
    if (!isTextBuffer(stored.content)) throw new Errors.BadRequestError(`File '${name}' is not a text file`);
    return { path: name, content: stored.content.toString("utf8") };
  }
  await assertNotOwned(repository, file.abs, shown(prefix, file.rel));
  const stat = await fs.promises.stat(file.abs).catch(() => null);
  if (!stat || !stat.isFile()) throw new Errors.NotFoundError(`File '${shown(prefix, file.rel)}' not found`);
  if (stat.size > MAX_FILE_BYTES) throw new Errors.BadRequestError(`File '${shown(prefix, file.rel)}' is too big to edit here`);
  const buffer = await fs.promises.readFile(file.abs);
  if (!isTextBuffer(buffer)) throw new Errors.BadRequestError(`File '${shown(prefix, file.rel)}' is not a text file`);
  return { path: shown(prefix, file.rel), content: buffer.toString("utf8") };
};

// ===========================================================================
// ITS EARLIER VERSIONS (the designer's Restore : lib/fileVersions.js)
// ===========================================================================

/**
 * A file whose versions are asked for, resolved as a read resolves it : it must be there, and be
 * the designer's (no usage type of its repository owns it).
 *
 * Args:
 *   kind (string): the kind.
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   Promise<object>: { root, repository, name (as the explorer shows it), inner (its path in its
 *     root), abs }.
 *
 * Raises:
 *   NotFoundError: there is no such file.
 *   AccessDeniedError: a usage type of its repository owns the file.
 *   BadRequestError: the path is not valid.
 */
async function versionedFile(kind, rel) {
  const r = await rootOf(kind, rel);
  const { root, repository, prefix, inner } = r;
  const file = await resolveIn(root, inner);
  const name = shown(prefix, file.rel);
  if (r.store) {
    // its history : a repository's in git (its working tree), a local one's in the database
    if (r.disk) await assertNotOwned(repository, path.join(r.disk, file.rel), name);
    const stored = await contentStore.read(r.store, storePath(r, file.rel));
    if (!stored) throw new Errors.NotFoundError(`File '${name}' not found`);
    return { root: r.disk, repository, name, inner: file.rel, store: r.store, stored: storePath(r, file.rel), current: stored };
  }
  await assertNotOwned(repository, file.abs, name);
  const stat = await fs.promises.stat(file.abs).catch(() => null);
  if (!stat || !stat.isFile()) throw new Errors.NotFoundError(`File '${name}' not found`);
  return { root, repository, name, inner: file.rel, abs: file.abs };
}

/**
 * The earlier versions of a file : its git history in a repository, its snapshots in a local
 * folder (one taken on each save that changes it), newest first.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars', 'inventories' or 'workflows'.
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   Promise<object>: { path, repository (or null), source ('git' or 'local'), versions: [{ id,
 *     date, author (null for a snapshot), subject, current (its text is the one saved now) }] }.
 *
 * Raises:
 *   NotFoundError, AccessDeniedError, BadRequestError: as versionedFile.
 */
ProjectFiles.versions = async function (kind, rel) {
  const f = await versionedFile(kind, rel);
  if (f.repository) {
    return { path: f.name, repository: f.repository, source: "git", versions: await gitVersions(f.root, f.inner) };
  }
  // a local playbook's : its snapshots (one taken on each save that changes it)
  if (!f.store) {
    const current = await fs.promises.readFile(f.abs, "utf8");
    return { path: f.name, repository: null, source: "local", versions: await snapshotVersions(kind, f.name, current) };
  }
  // a local file of the database's : the versions it keeps (its last saves), newest first
  const versions = (await contentStore.versions(f.store, f.stored)).map((v) => ({
    id: String(v.id),
    date: v.savedAt,
    author: v.savedBy,
    subject: "",
    current: v.sha256 === f.current?.sha256,
  }));
  return { path: f.name, repository: null, source: "local", versions };
};

/**
 * One earlier version of a file : its text in a commit of its history, or in a snapshot.
 *
 * Args:
 *   kind (string): the kind.
 *   rel (string): the file's path, as the explorer shows it.
 *   id (string): the version (a commit id, a snapshot id), as ProjectFiles.versions lists it.
 *
 * Returns:
 *   Promise<object>: { path, id, content }.
 *
 * Raises:
 *   NotFoundError: no such file, or no such version of it.
 *   AccessDeniedError: a usage type of its repository owns the file.
 *   BadRequestError: the path or the id is not valid, or the version is not text.
 */
ProjectFiles.version = async function (kind, rel, id) {
  const f = await versionedFile(kind, rel);
  let content;
  if (f.repository) content = await gitVersion(f.root, f.inner, id);
  else if (!f.store) content = await snapshotVersion(kind, f.name, id);
  else {
    if (!/^\d{1,15}$/.test(String(id ?? ""))) throw new Errors.BadRequestError("The version is not a version id");
    const v = await contentStore.versionOf(f.store, f.stored, Number(id));
    if (!v) throw new Errors.NotFoundError(`'${f.name}' has no version ${id}`);
    if (!isTextBuffer(v.content)) throw new Errors.BadRequestError(`Version ${id} of '${f.name}' is not text`);
    content = v.content.toString("utf8");
  }
  return { path: f.name, id, content };
};

/**
 * Runs a write in a kind's folder : in a repository, while holding its claim (no pull, sync or
 * clone runs on the same working tree meanwhile).
 */
async function withWriteClaim(repository, write) {
  const prior = repository ? await Repository.claimForWrite(repository) : undefined;
  try {
    return await write();
  } finally {
    if (repository && prior !== undefined) await Repository.releaseWrite(repository, prior);
  }
}

/**
 * Refuses a workflow file whose workflows are listed under both top keys it may give
 * (controller_workflows and workflow_job_templates : lib/workflowDefs.js workflowsKeyOf) : which
 * one the app would run is not to be guessed. A text that is not YAML, or not a map, is let through
 * (the editor shows what is wrong in it).
 *
 * Args:
 *   abs (string): the path written.
 *   content (string): its text.
 *   name (string): the path as the request names it.
 *
 * Raises:
 *   Errors.BadRequestError: it gives both keys, the two named.
 */
function assertOneWorkflowsKey(abs, content, name) {
  if (!/\.(yaml|yml)$/i.test(String(abs))) return;
  let data;
  try {
    data = YAML.parse(content);
  } catch {
    // not YAML : nothing to tell apart
    return;
  }
  try {
    workflowsKeyOf(data);
  } catch (e) {
    throw new Errors.BadRequestError(`'${name}': ${e.message}`);
  }
}

/**
 * The local inventories and vars files written back to their folders (INVENTORY_PATH,
 * VARS_FILES_PATH) as the database holds them (lib/contentImport.js renderLocalFiles) : a runner
 * sharing the app's files reads the inventories there, and a playbook may read either by its path.
 * Nothing for another kind or a repository's file (its working tree is written already).
 *
 * Args:
 *   kind (string): the kind written.
 *   root (object): the root written in.
 *   removed (string[]): the paths removed, gone from the folder too.
 */
async function mirrorLocal(kind, root, removed = []) {
  if ((kind !== "inventories" && kind !== "vars") || root.repository) return;
  const { renderLocalFiles } = await import("../lib/contentImport.js");
  await renderLocalFiles(kind, { removed });
}

/**
 * Writes a file of the database (the vars files, the inventories, the workflows) : a compare and
 * set on what is there, a repository's also written into its working tree, while holding its
 * claim. A local file keeps its earlier text as a version (lib/contentStore.js).
 *
 * Args:
 *   kind (string): the kind.
 *   r (object): its root (contentRoots).
 *   file (object): { rel } - the file in the root.
 *   name (string): the file as the explorer shows it.
 *   content (string): its text.
 *   onlyNew (boolean): refuse when the file is there already.
 *   user (string|null): who saves.
 *
 * Returns:
 *   Promise<object>: { path, repository, content (the text written) }.
 *
 * Raises:
 *   AccessDeniedError, BadRequestError, ConflictError: as ProjectFiles.write.
 */
async function writeStored(kind, r, file, name, content, onlyNew, user) {
  const { repository } = r;
  const disk = r.disk ? path.join(r.disk, file.rel) : null;
  if (disk) await assertNotOwned(repository, disk, name);
  await assertContentNotOwned(file.rel, content, name);
  if (disk) await assertNotFormsFile(disk, name);
  if (kind === "workflows") assertOneWorkflowsKey(file.rel, content, name);
  const where = storePath(r, file.rel);
  return withWriteClaim(repository, async () => {
    // step 1 : the text it replaces (null : a new file)
    const before = await contentStore.read(r.store, where);
    if (before && onlyNew) throw new Errors.ConflictError(`File '${name}' exists already`);
    const previous = before ? before.content.toString("utf8") : null;
    // step 2 : a YAML file the save changes starts with the document start marker (savedYamlText)
    const written = !onlyNew && YAML_FILE.test(file.rel) ? savedYamlText(content, previous) : content;
    // step 3 : written as it was read (another save meanwhile : refused), a repository's into its
    // working tree too
    await contentStore.write(r.store, where, written, { baseHash: before ? before.sha256 : null, user });
    if (repository) renderToTree(repository, where, written);
    await mirrorLocal(kind, r);
    logger.notice(`Saved ${kind} file ${name}${repository ? ` in repository '${repository}'` : ""}`);
    return { path: name, repository, content: written };
  });
}

/**
 * Writes a file (a new one, or over the one there), its folders made as needed. A YAML file (.yml,
 * .yaml) a save changes starts with the document start marker (---), given it when it has none
 * (savedYamlText) ; the answer gives the text written.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *   rel (string): the file's path, as the explorer shows it.
 *   content (string): its text.
 *   onlyNew (boolean): refuse when the file is there already (a new file, not a save).
 *
 * Returns:
 *   object: { path, repository, content (the text written) }.
 *
 * Raises:
 *   BadRequestError: the path or the content is not valid ; a workflow file giving both
 *     controller_workflows and workflow_job_templates (assertOneWorkflowsKey).
 *   ConflictError: onlyNew and the file exists.
 *   AccessDeniedError: a usage type of its repository owns the file (lib/repoObjects/ownedPaths.js),
 *     its content would give a key of a type its repository holds (assertContentNotOwned), or it
 *     is a form file (Form.formsFileTest).
 */
ProjectFiles.write = async function (kind, rel, content, onlyNew = false, user = null) {
  if (typeof content !== "string") throw new Errors.BadRequestError("The content must be text");
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Errors.BadRequestError("The content is too big to save here");
  const r = await rootOf(kind, rel);
  const { root, repository, prefix, inner } = r;
  const file = await resolveIn(root, inner);
  const name = shown(prefix, file.rel);
  if (r.store) return writeStored(kind, r, file, name, content, onlyNew, user);
  await assertNotOwned(repository, file.abs, name);
  await assertContentNotOwned(file.abs, content, name);
  await assertNotFormsFile(file.abs, name);
  if (kind === "workflows") assertOneWorkflowsKey(file.abs, content, name);
  return withWriteClaim(repository, async () => {
    if (fs.existsSync(file.abs)) {
      if (onlyNew) throw new Errors.ConflictError(`File '${name}' exists already`);
      if (!(await fs.promises.stat(file.abs)).isFile()) throw new Errors.BadRequestError(`'${name}' is not a file`);
    }
    // step 1 : the text it replaces (null : a new file)
    const previous = fs.existsSync(file.abs) ? await fs.promises.readFile(file.abs, "utf8").catch(() => null) : null;
    // step 2 : a YAML file (.yml, .yaml) the save changes starts with the document start marker
    // (---), given it when it has none (savedYamlText : never a ytt template) ; a new file is
    // written as sent (the designer gives it the marker), any other file as sent
    const written = !onlyNew && YAML_FILE.test(file.abs) ? savedYamlText(content, previous) : content;
    // step 3 : a local file : the text it replaces kept as a snapshot (its Restore ; a
    // repository's are its git history)
    if (!repository && previous !== null) await keepSnapshot(kind, name, previous, written);
    await fs.promises.mkdir(path.dirname(file.abs), { recursive: true });
    await fs.promises.writeFile(file.abs, written, "utf8");
    logger.notice(`Saved ${kind} file ${name}${repository ? ` in repository '${repository}'` : ""}`);
    return { path: name, repository, content: written };
  });
};

/**
 * Deletes a file, and the folders it leaves empty.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   object: { path, repository }.
 *
 * Raises:
 *   NotFoundError: there is no such file.
 *   AccessDeniedError: a usage type of its repository owns the file (lib/repoObjects/ownedPaths.js),
 *     or it is a form file (Form.formsFileTest).
 */
ProjectFiles.remove = async function (kind, rel) {
  const r = await rootOf(kind, rel);
  const { root, repository, prefix, inner } = r;
  const file = await resolveIn(root, inner);
  const name = shown(prefix, file.rel);
  if (r.store) {
    if (r.disk) {
      await assertNotOwned(repository, path.join(r.disk, file.rel), name);
      await assertNotFormsFile(path.join(r.disk, file.rel), name);
    }
    return withWriteClaim(repository, async () => {
      if (!(await contentStore.remove(r.store, storePath(r, file.rel)))) throw new Errors.NotFoundError(`File '${name}' not found`);
      // a repository's : gone from its working tree too, for its Push
      if (repository) renderToTree(repository, storePath(r, file.rel), null);
      await mirrorLocal(kind, r, [storePath(r, file.rel)]);
      logger.notice(`Deleted ${kind} file ${name}${repository ? ` in repository '${repository}'` : ""}`);
      return { path: name, repository };
    });
  }
  await assertNotOwned(repository, file.abs, name);
  await assertNotFormsFile(file.abs, name);
  return withWriteClaim(repository, async () => {
    const stat = await fs.promises.lstat(file.abs).catch(() => null);
    if (!stat || !stat.isFile()) throw new Errors.NotFoundError(`File '${name}' not found`);
    await fs.promises.unlink(file.abs);
    let dir = path.dirname(file.abs);
    while (dir !== root && isInside(root, dir) && (await fs.promises.readdir(dir)).length === 0) {
      await fs.promises.rmdir(dir);
      dir = path.dirname(dir);
    }
    logger.notice(`Deleted ${kind} file ${name}${repository ? ` in repository '${repository}'` : ""}`);
    return { path: name, repository };
  });
};

/**
 * Moves a local inventory (its folder in INVENTORY_PATH) into a repository used for inventories,
 * cloned : its files laid over the repository's (the local ones kept where both have a file), the
 * local folder removed. The designer then pushes it : a local inventory saved in git.
 *
 * Args:
 *   local (string): the local inventory's name (its folder).
 *   repository (string): the repository.
 *
 * Returns:
 *   object: { repository, files (the paths moved, inside the repository) }.
 *
 * Raises:
 *   BadRequestError: no such name, or a repository not used for inventories.
 *   ConflictError: the repository is not cloned yet.
 *   NotFoundError: no local inventory of that name.
 */
ProjectFiles.adoptInventory = async function (local, repository) {
  const name = String(local ?? "");
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") throw new Errors.BadRequestError(`'${name}' is no inventory name`);
  const roots = await ProjectFiles.roots("inventories");
  const repo = roots.find((r) => r.repository && r.repository === repository);
  if (!repo) throw new Errors.BadRequestError(`'${repository}' is no repository used for inventories`);
  // its checkout cloned, and the folder it reads as its root there
  if (!fs.existsSync(path.join(Repo.checkoutOf(repository), ".git")) || !fs.existsSync(repo.disk)) throw new Errors.ConflictError(`Repository '${repository}' is not cloned yet`);
  const localRoot = roots.find((r) => !r.repository);
  const theirs = await contentStore.readAll(localRoot.store, { prefix: name });
  if (!theirs.length) throw new Errors.NotFoundError(`There is no local inventory '${name}'`);
  return withWriteClaim(repository, async () => {
    const files = [];
    // each file in the same place in the repository, over the one there ; no hidden part
    for (const f of theirs) {
      const rel = f.path.slice(name.length + 1);
      if (rel.split("/").some((x) => x.startsWith("."))) continue;
      await contentStore.write(repo.store, rel, f.content, { mode: f.mode, user: "designer" });
      renderToTree(repository, rel, f.content.toString("utf8"));
      files.push(rel);
    }
    for (const f of theirs) await contentStore.remove(localRoot.store, f.path);
    await mirrorLocal("inventories", localRoot, theirs.map((f) => f.path));
    logger.notice(`Moved the local inventory '${name}' into repository '${repository}' (${files.length} files)`);
    return { repository, files };
  });
};

// ===========================================================================
// LOCAL FILES MOVED INTO A REPOSITORY (the designer's Push of local content)
// ===========================================================================

/**
 * The local folder of the playbooks : where they are while no repository holds them (the vars files
 * and the workflows are in the database : adoptStored).
 *
 * Returns:
 *   string: the folder (absolute).
 */
function localFolderOf() {
  return path.resolve(ansibleConfig.path);
}

/**
 * Where the local playbooks go in a repository, the repository checked first : the first
 * repository used for them (its playbooks folder when it has one, as the section reads it).
 *
 * Args:
 *   kind (string): 'playbooks' (any other refused).
 *   repository (string): the repository.
 *
 * Returns:
 *   Promise<string>: the folder they go in (absolute).
 *
 * Raises:
 *   BadRequestError: the repository is not used for that kind (the first one for the playbooks).
 *   ConflictError: the repository is not cloned yet.
 */
async function adoptTargetOf(kind, repository) {
  const name = String(repository ?? "");
  if (kind !== "playbooks") throw new Errors.BadRequestError(`The ${kind} do not move into a repository this way`);
  // the section's root is the first repository used for playbooks : the others are read under
  // their names, never the local folder's place
  const first = (await Repository.playbooksRepositories())[0];
  if (!first || first.name !== name) throw new Errors.BadRequestError(`'${name}' is not the first repository used for playbooks`);
  const folder = Repo.folderOf(name);
  const target = fs.existsSync(path.join(folder, "playbooks")) ? path.join(folder, "playbooks") : folder;
  // its checkout cloned, and the folder it reads as its root there
  if (!fs.existsSync(path.join(Repo.checkoutOf(name), ".git")) || !fs.existsSync(Repo.folderOf(name))) throw new Errors.ConflictError(`Repository '${name}' is not cloned yet`);
  return path.resolve(target);
}

/**
 * The files of a local folder a move takes : every file below it, the hidden ones (a name starting
 * with a dot), the links, the files a usage type owns and the ones the caller leaves out skipped.
 *
 * Args:
 *   root (string): the local folder.
 *   skip (function|null): (absolute path) => true to leave a file where it is.
 *
 * Returns:
 *   Promise<string[]>: their paths, relative to the folder ('/' separated).
 */
async function localFilesIn(root, skip) {
  const owned = await ownerTest();
  const out = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile() && !owned(abs) && !(skip && skip(abs))) out.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  await walk(root);
  return out.sort();
}

/**
 * Moves local files of a kind into a repository : the designer's Push of a local file. A workflow
 * file moves on its own (the local folder stays listed beside the repositories) ; the playbooks
 * and the vars files have one folder each, the repository taking the local folder's place, so
 * every local file moves with the one open (else the others would no longer be listed). Each keeps
 * its path, a file the repository has there already refusing the move (nothing moved). The
 * designer then pushes the repository.
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'workflows'.
 *   rel (string): the local file open, as the explorer shows it.
 *   repository (string): the repository (cloned, used for that kind).
 *   opts (object): { skip ((absolute path) => true for a file left where it is : one hidden from
 *     the user) }.
 *
 * Returns:
 *   Promise<object>: { repository, path (the file open, as the explorer shows it now), files (the
 *     paths moved, as the explorer shows them now) }.
 *
 * Raises:
 *   BadRequestError: the path is not valid, or the repository not used for that kind.
 *   ConflictError: the repository is not cloned yet, or has a file at a path moved.
 *   NotFoundError: the file is no local file of that kind.
 */
async function adoptFiles(kind, rel, repository, opts = {}) {
  if (CONTENT_KINDS.includes(kind)) return adoptStored(kind, rel, repository, opts);
  const target = await adoptTargetOf(kind, repository);
  const localRoot = localFolderOf();
  const file = await resolveIn(localRoot, String(rel ?? ""));
  const stat = await fs.promises.lstat(file.abs).catch(() => null);
  if (!stat || !stat.isFile() || (opts.skip && opts.skip(file.abs))) throw new Errors.NotFoundError(`There is no local file '${file.rel}'`);
  // the one file of a workflow, every local file of the playbooks and the vars files
  const moving = kind === "workflows" ? [file.rel] : await localFilesIn(localRoot, opts.skip);
  if (!moving.includes(file.rel)) throw new Errors.NotFoundError(`There is no local file '${file.rel}'`);
  return withWriteClaim(repository, async () => {
    // checked first, all of them : a move is whole or none
    for (const r of moving) {
      const dest = path.resolve(target, r);
      if (!isInside(target, dest) || r.split("/").includes(".git")) throw new Errors.BadRequestError(`'${r}' is not a valid file path`);
      if (fs.existsSync(dest)) throw new Errors.ConflictError(`Repository '${repository}' has a file '${r}' already`);
    }
    for (const r of moving) {
      const dest = path.resolve(target, r);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.copyFile(path.join(localRoot, r), dest);
    }
    // the local copies removed, and the folders they leave empty (the local folder itself kept)
    for (const r of moving) {
      const src = path.join(localRoot, r);
      await fs.promises.unlink(src);
      let dir = path.dirname(src);
      while (dir !== localRoot && isInside(localRoot, dir) && (await fs.promises.readdir(dir)).length === 0) {
        await fs.promises.rmdir(dir);
        dir = path.dirname(dir);
      }
    }
    logger.notice(`Moved ${moving.length} local ${kind} file(s) into repository '${repository}'`);
    // their paths as the explorer shows them now : under the root the repository is
    const root = (await ProjectFiles.roots(kind)).find((x) => x.repository === repository && (x.root === target || isInside(x.root, target)));
    const shownNow = (r) => (root ? shown(root.prefix, path.relative(root.root, path.resolve(target, r)).split(path.sep).join("/")) : r);
    return { repository, path: shownNow(file.rel), files: moving.map(shownNow) };
  });
}

/**
 * Moves local files of the database (the vars files, a workflow file) into a repository, as
 * adoptFiles moves a local playbook : a workflow file on its own, every local vars file with the
 * one open (the repository's vars folder takes the local vars' place). Each keeps its path, a file
 * the repository has there already refusing the move (nothing moved) ; each is written into the
 * working tree for the Push.
 *
 * Args:
 *   kind (string): 'vars' or 'workflows'.
 *   rel (string): the local file open, as the explorer shows it.
 *   repository (string): the repository (cloned, used for that kind).
 *   opts (object): { skip ((path) => true for a file left where it is) }.
 *
 * Returns:
 *   Promise<object>: { repository, path, files } as adoptFiles.
 *
 * Raises:
 *   BadRequestError, ConflictError, NotFoundError: as adoptFiles.
 */
async function adoptStored(kind, rel, repository, opts = {}) {
  const name = String(repository ?? "");
  // the repository : a forms repository for the vars files (its vars folder), one used for
  // workflows for a workflow file (its root)
  if (kind === "vars") {
    if (!(await Repository.findFormsRepositories()).some((r) => r.name === name)) throw new Errors.BadRequestError(`'${name}' is no forms repository`);
  } else if (!(await ProjectFiles.roots(kind)).some((r) => r.repository && r.repository === name)) {
    throw new Errors.BadRequestError(`'${name}' is no repository used for workflows`);
  }
  if (!fs.existsSync(path.join(Repo.checkoutOf(name), ".git")) || !fs.existsSync(Repo.folderOf(name))) throw new Errors.ConflictError(`Repository '${name}' is not cloned yet`);
  const sub = kind === "vars" ? "vars" : "";
  // the kind's local files (for the vars files, also while a repository's vars folder is read)
  const local = { store: { kind }, sub: "", root: rootPath({ kind }), repository: null };
  const file = await resolveIn(local.root, String(rel ?? ""));
  const skipped = (r) => !!(opts.skip && opts.skip(`${local.root}/${r}`));
  const all = (await filesOf(local)).map((f) => f.rel).filter((r) => !r.split("/").some((x) => x.startsWith(".")) && !skipped(r));
  if (!all.includes(file.rel)) throw new Errors.NotFoundError(`There is no local file '${file.rel}'`);
  const moving = kind === "workflows" ? [file.rel] : all.sort();
  return withWriteClaim(name, async () => {
    const target = { repository: name };
    const at = (r) => (sub ? `${sub}/${r}` : r);
    // checked first, all of them : a move is whole or none
    for (const r of moving) {
      if (await contentStore.read(target, at(r))) throw new Errors.ConflictError(`Repository '${name}' has a file '${r}' already`);
    }
    await contentStore.move(local.store, target, moving.map((r) => ({ from: r, to: at(r) })), { user: "designer" });
    for (const r of moving) renderToTree(name, at(r), await contentStore.readText(target, at(r)));
    logger.notice(`Moved ${moving.length} local ${kind} file(s) into repository '${name}'`);
    // their paths as the explorer shows them now : under the root the repository is
    const root = (await ProjectFiles.roots(kind)).find((x) => x.repository === name);
    const shownNow = (r) => (root ? shown(root.prefix, root.sub ? at(r).slice(root.sub.length + 1) : at(r)) : r);
    return { repository: name, path: shownNow(file.rel), files: moving.map(shownNow) };
  });
}

/**
 * Moves local content of a kind into a repository (the designer's Push of it) : a local inventory
 * (adoptInventory), or a local playbook, vars file or workflow file (adoptFiles).
 *
 * Args:
 *   kind (string): 'inventories', 'playbooks', 'vars' or 'workflows'.
 *   what (object): { inventory (the local inventory's name), path (the local file, the other kinds) }.
 *   repository (string): the repository.
 *   opts (object): adoptFiles' options.
 *
 * Returns:
 *   Promise<object>: { repository, files, path (a file's, as the explorer shows it now) }.
 *
 * Raises:
 *   BadRequestError, ConflictError, NotFoundError: as adoptInventory and adoptFiles.
 */
ProjectFiles.adopt = async function (kind, what, repository, opts = {}) {
  if (!FILE_KINDS.includes(kind)) throw new Errors.BadRequestError(`Unknown kind of files '${kind}'`);
  if (kind === "inventories") return ProjectFiles.adoptInventory(what?.inventory, repository);
  return adoptFiles(kind, what?.path, repository, opts);
};

/**
 * Commits and pushes the changes of a kind's repositories (each of them, the inventories of
 * several).
 *
 * Args:
 *   kind (string): 'playbooks', 'vars' or 'inventories'.
 *   username (string): who pushes (in the commit message).
 *
 * Returns:
 *   object: { repository (the names, comma separated), output }.
 *
 * Raises:
 *   BadRequestError: the kind's files are in a local folder, not a repository.
 */
ProjectFiles.push = async function (kind, username) {
  const names = [...new Set((await ProjectFiles.roots(kind)).map((r) => r.repository).filter(Boolean))];
  if (!names.length) throw new Errors.BadRequestError("These files are in a local folder: there is no repository to push to");
  const outputs = [];
  for (const name of names) {
    outputs.push(await Repository.sync(name, username, `${PUSH_LABEL[kind]} sync by ${username || "AnsibleForms"}`));
  }
  return { repository: names.join(", "), output: outputs.join("\n") };
};

export default ProjectFiles;
