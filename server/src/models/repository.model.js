'use strict';
import logger from "../lib/logger.js";
import mysql from "./db.model.js";
import helpers from "../lib/common.js";
import Repo from "./repo.model.js";
import path from "path";
import fs from "fs";
import fse from "fs-extra";
import appConfig from "../../config/app.config.js";
import CrudModel from './crud.model.js';
import Credential from './credential.model.v2.js';
import RepositoryOperation from './repositoryOperation.model.js';
import Errors from '../lib/errors.js';
import { SECRET_MASK } from '../lib/secretMask.js';
import { bump } from '../lib/epochs.js';
import { nodeId, NODE_DEAD_SECONDS, uptimeSeconds } from '../lib/role.js';
import { USAGE_FLAGS, objectTypesOf, typeOf, USAGE_TYPES, normalizeUsageFlags } from '../lib/repoObjects/types.js';
import { deprecationLines, CONFIG_KEYS } from '../lib/configKeys.js';
import { uriCarriesSecret } from '../lib/repoObjects/secrets.js';
import { releasedOperationsSql } from '../lib/repositoryClaims.js';
import { ENABLED, assertEnabled, isEnabled } from "../lib/enabledRecords.js";

// the flags of the object types : a repository's that turn on or off make it take the app's
// objects, or let them go (lib/repoObjects/engine.js)
const OBJECT_FLAGS = USAGE_TYPES.filter((t) => t.objects).map((t) => t.flag);

// a repository claim older than this is released whatever its node says : no clone, pull or
// sync runs for that long, so it is the remains of one that hung
const CLAIM_MAX_HOURS = 2;
import { friendlyPullError, configRepoFromPath } from "../lib/forms-git.js";
import { SELF_REPOSITORY } from "../lib/selfRepository.js";
import { isRepositoryFile } from "../lib/repoObjects/yamlFile.js";
import { publish } from "../lib/liveEvents.js";

// the user git sends with a token when a credential keeps none : any one works with a GitHub,
// GitLab or Azure DevOps token, oauth2 is GitLab's documented one
export const GIT_TOKEN_USER = 'oauth2';

// ===========================================================================
// STAGING FOLDER HELPERS
// ===========================================================================
/**
 * Lists the yaml files of the staging folder recursively, relative to it.
 *
 * The .git folder is skipped, a symlinked folder is followed once (by its real
 * path, so a link loop cannot recurse forever), a broken link or an unreadable
 * subfolder is skipped.
 *
 * Args:
 *   root (string): The staging folder.
 *
 * Returns:
 *   string[]: The relative yaml paths, sorted ; empty when the folder is missing.
 */
function stagedYamlFiles(root) {
  const files = []
  const visited = new Set()
  if (!root || !fs.existsSync(root)) return files
  const walk = (dir) => {
    // step 1 : loop guard and read ; an unreadable folder is skipped
    let entries
    try {
      const real = fs.realpathSync(dir)
      if (visited.has(real)) return
      visited.add(real)
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      logger.warning(`Skipping staging folder '${dir}': ${e.code || e.message}`)
      return
    }
    // step 2 : collect yaml files, descend into folders (links resolved)
    for (const entry of entries) {
      if (entry.name === ".git") continue
      const full = path.join(dir, entry.name)
      let isDir = entry.isDirectory()
      let isFile = entry.isFile()
      if (entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(full)
          isDir = st.isDirectory()
          isFile = st.isFile()
        } catch {
          continue // a broken link
        }
      }
      if (isDir) walk(full)
      else if (isFile && /\.(yaml|yml)$/i.test(entry.name)) files.push(path.relative(root, full))
    }
  }
  walk(root)
  return files.sort()
}

/**
 * Removes the empty subfolders of a folder, deepest first.
 *
 * Args:
 *   dir (string): The folder to clean.
 *   keepSelf (boolean): true to keep `dir` itself even when it ends up empty.
 *
 * Returns:
 *   boolean: true when `dir` is empty afterwards.
 */
function removeEmptyFolders(dir, keepSelf = false) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  let empty = true
  for (const entry of entries) {
    // only real folders : a symlinked folder is someone else's content
    if (entry.isDirectory() && removeEmptyFolders(path.join(dir, entry.name), false)) continue
    empty = false
  }
  if (empty && !keepSelf) {
    try {
      fs.rmdirSync(dir)
    } catch {
      return false
    }
  }
  return empty
}

/**
 * The repository-backed objects (lib/repoObjects : the schedules, the credentials, the runners
 * ... kept in a repository used for them), loaded when first needed : they import this model, so a
 * static import would be a cycle.
 *
 * Returns:
 *   Promise<object>: the RepoObjects engine.
 */
async function repoObjects() {
  return (await import("../lib/repoObjects/index.js")).default
}

/**
 * Reads a repository's object types into their tables once a clone made its working tree where
 * there was none, under the claim the caller holds (lib/repoObjects/engine.js afterGit) : what
 * every clone into a missing tree does, whichever operation made it (a clone, a Pull, a Push).
 * An object whose file is not in the repository as cloned (deleted in git, or never pushed) is
 * unlinked and kept in the app, never deleted nor written back ; a first clone takes the app's
 * other objects of each type (activate).
 *
 * Args:
 *   name (string): the repository.
 *   repo (object): its record (its use_for_* flags).
 *   activate (boolean): whether the clone takes the app's objects (its first clone).
 *
 * Returns:
 *   Promise<string>: the lines for its output, '' when it holds no object type.
 */
async function objectsAfterFreshClone(name, repo, activate) {
  if (!objectTypesOf(repo).length) return ""
  return (await repoObjects()).afterGit(name, repo, { activate, reset: true })
}

/**
 * The forms model, loaded when first needed : it imports this model, so a static import would be
 * a cycle.
 *
 * Returns:
 *   Promise<object>: the Form model.
 */
async function formModel() {
  return (await import("./form.model.js")).default
}

/**
 * Repositories in one fixed order : by name, as the database's ORDER BY name compares them (case
 * left aside), then exactly. Where several repositories of one usage are all read (the inventories,
 * the workflows) the order is fixed here too : whatever order the rows come in, the same every
 * time. Where the first one wins, sortedById.
 *
 * Args:
 *   rows (object[]): the repositories ({ name, ... }).
 *
 * Returns:
 *   object[]: a sorted copy.
 */
export function sortedByName(rows) {
  return [...(rows || [])].sort((a, b) => {
    const x = String(a?.name ?? "")
    const y = String(b?.name ?? "")
    return x.localeCompare(y, "en", { sensitivity: "base" }) || (x < y ? -1 : x > y ? 1 : 0)
  })
}

/**
 * Repositories in the order they were added : by id, as 7.3 read them where several of one usage
 * are read in turn and the first one wins (the forms folders - and with them a form name defined
 * twice, the vars folder - the first config file, the playbooks). Its queries had no order, the
 * database scanned the table by its primary key : the same repository keeps winning after an
 * upgrade, and whatever order the rows come in, every time.
 *
 * Args:
 *   rows (object[]): the repositories ({ id, name, ... }).
 *
 * Returns:
 *   object[]: a sorted copy.
 */
export function sortedById(rows) {
  return [...(rows || [])].sort((a, b) => (Number(a?.id) || 0) - (Number(b?.id) || 0))
}

/**
 * Keeps in memory the folder each repository of some rows reads as its root (Repo.setPath) : what
 * Repo.folderOf gives from now on. A row read without its path (a query of a few columns) changes
 * nothing.
 *
 * Args:
 *   rows (object|object[]): a repository, or several.
 *
 * Returns:
 *   object|object[]: the same rows.
 */
function rememberPaths(rows) {
  for (const row of [].concat(rows || [])) {
    if (row && typeof row === "object" && Object.prototype.hasOwnProperty.call(row, "path")) Repo.setPath(row.name, row.path)
  }
  return rows
}

/**
 * A repository's folder (its path) as a request or a file gives it, checked and normalised as it
 * is stored : trimmed, without a trailing slash, NULL for the whole repository.
 *
 * Args:
 *   data (object): the fields to save ; its path replaced when it has one.
 *
 * Raises:
 *   Errors.BadRequestError: a path that is not a folder inside the repository.
 */
function normalizePathField(data) {
  if (!data || data.path === undefined) return
  try {
    data.path = Repo.normalizePath(data.path) || null
  } catch (e) {
    throw new Errors.BadRequestError(e.message)
  }
}

class Repository extends CrudModel {
  static modelName = 'repositories';

  // Every state write below (status, output, head) uses its own SQL rather than
  // CrudModel.update, so nothing evicts the record CrudModel.findByName serves from
  // the shared cache -- crud.config.js enables allowCache on this model, and the
  // cache holds an entry for an hour.
  //
  // Left uncached-aware, GET /api/v2/repository/<name> keeps answering with the head
  // from BEFORE a pull while GET /api/v2/repository, which never reads the cache,
  // answers correctly. Anything polling the single record to learn whether a commit
  // landed -- a CI job asking "is the instance on my commit yet?" -- therefore waits
  // on a value that cannot change until the entry expires.
  //
  // delete() already had to evict by hand for the same reason; this keeps every other
  // path honest, so a new raw write cannot reintroduce it.
  static evictCache({ name, id } = {}) {
    // the other processes drop their whole repositories cache (lib/epochs.js)
    bump(this.modelName);
    const cache = CrudModel.getCache(this.modelName);
    if (!cache) return;
    if (name === undefined && id === undefined) return cache.flushAll();
    if (name !== undefined) cache.del(`name:${name}`);
    if (id !== undefined) cache.del(`id:${id}`);
  }

  // Run a state write and evict what it invalidated. Pass the key the statement is
  // scoped to; omit it when the statement can touch rows this caller cannot name,
  // and the whole model cache is dropped instead.
  static async writeState(sql, params = [], key) {
    const res = await mysql.do(sql, params);
    Repository.evictCache(key);
    // the browsers re-read what they show of the repositories (the header bell's failed pulls
    // and pushes) : coalesced, a pull's many state writes are one event a second at most
    publish("repositories");
    return res;
  }

  /**
   * Counts the repositories whose last pull failed and those whose last push failed, for the
   * header's bell. One turned off is none, as on the Summary page (findFailed).
   *
   * Returns:
   *   Promise<{pull: number, push: number}>: how many of each.
   */
  static async countFailed() {
    const res = await mysql.do(
      "SELECT COALESCE(SUM(pull_status = 'failed'), 0) AS pull, COALESCE(SUM(push_status = 'failed'), 0) AS push FROM AnsibleForms.`repositories` WHERE " + ENABLED,
      [],
      true
    );
    return { pull: Number(res?.[0]?.pull) || 0, push: Number(res?.[0]?.push) || 0 };
  }

  /**
   * The repositories whose last pull (or clone, reset) failed and those whose last push failed, by
   * name, for the Summary page. One turned off is none : nothing pulls nor pushes it until it is
   * turned on.
   *
   * Returns:
   *   Promise<{pull: object[], push: object[]}>: them, each { id, name }.
   */
  static async findFailed() {
    const rows = await mysql.do(
      `SELECT id, name, pull_status, push_status FROM AnsibleForms.\`repositories\` WHERE (pull_status = 'failed' OR push_status = 'failed') AND ${ENABLED} ORDER BY name`,
      [],
      true
    );
    const failed = (column) => rows.filter((r) => r[column] === 'failed').map(({ id, name }) => ({ id, name }));
    return { pull: failed('pull_status'), push: failed('push_status') };
  }

  // Override create to trigger clone after creation
  // opts carries { fromSeed:true } for the declarative config seed only
  static async create(data, opts = {}) {
    logger.info(`Creating repository ${data.name}`);
    // the name is its folder's (Repo.folderOf) : checked here, so no record can name a folder
    // outside the repositories folder
    if (!Repo.isValidName(data.name)) {
      throw new Errors.BadRequestError(`Invalid repository name: ${data.name}. Only letters, digits, dots, dashes and underscores, not starting with a dot.`);
    }
    // the branch it pulls and pushes is required, as its name ; the seed's own, and a
    // repositories: entry (in the seed's format), may leave it out (the remote's default)
    if (!opts.fromSeed && !opts.fromRepo && !String(data.branch ?? "").trim()) {
      throw new Errors.BadRequestError("Missing required field: branch");
    }
    // its flags as they are stored (1 or 0), whoever writes it (the API, the seed, a repositories: entry)
    normalizeUsageFlags(data);
    // the folder it reads as its root : checked, as it is stored
    normalizePathField(data);
    // one repository at most per object type (the schedules, the credentials ...), and no usage of
    // a later version
    const objects = await repoObjects()
    await objects.assertUsageAllowed(data, data.name, null);
    const insertId = await super.create(this.modelName, data, opts);
    // read from that folder from now on : its clone below reads it
    Repo.setPath(data.name, data.path);
    // made turned off : nothing cloned, nothing read, until it is turned on (update pulls it then)
    if (!isEnabled(data)) return insertId;
    // Don't await - clone happens in background (it can take minutes and the API has to
    // answer the create now). But the rejection must not escape: clone() throws before it
    // writes any status when the claim fails, so the row was left with no status and no
    // output at all, the process-level handler in app.js only logged it, and the
    // repositories page showed a repository stuck blank with the reason nowhere the user
    // could reach. Record it where they are already looking.
    // the activation below takes the app's objects and says what it did : the clone only reads.
    // Tracked until it is done : a pull whose repositories: entries made it waits for it (a while)
    // before reading what names its content (lib/repoObjects/engine.js afterClones)
    const done = Repository.clone(data.name, false, { activate: false }).catch(async (e) => {
      logger.error(`Background clone of '${data.name}' failed: ${helpers.getError(e)}`)
      try {
        await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, pulled_at = NOW(), status = 'failed', pull_status = 'failed' where name = ?", [helpers.getError(e), data.name], { name: data.name })
      } catch (e2) {
        logger.error(`...and the failure could not be recorded on the repository either: ${helpers.getError(e2)}`)
      }
    }).then(async () => {
      // made the repository of object types (the schedules, the credentials ...) : once cloned, it
      // takes the app's objects of each (activate), the clone just made read as it is
      if (!objectTypesOf(data).length) return
      try {
        const report = await objects.afterUsageChange(null, data.name, data, { pull: false })
        // a usage its activation turned off again (the repository busy) : the record read fresh
        if (Object.values(report).some((r) => r.turnedOff)) Repository.evictCache({ name: data.name })
        // what it took, said after the clone's own lines : the create answered long ago, so the
        // repository's page is where its admin reads it
        await Repository.appendUsageReport(data.name, report)
      } catch (e) {
        logger.error(`Repository '${data.name}' could not take the objects of its usages: ${helpers.getError(e)}`)
      }
    });
    objects.trackClone(data.name, done);
    return insertId;
  }

  // Override update to handle password properly
  // the fields an update clears when they are sent empty (see update) : its folder too, emptied to
  // read the whole repository again
  static CLEARABLE = ["cron", "credential", "path"]

  static async update(data, name, opts = {}) {
    logger.info(`Updating repository ${name}`);
    // Get current record to find id
    const repo = await this.findByName(name);
    if (!repo) throw new Error(`No repository found with name ${name}`);
    // a new name is a new folder name (Repo.rename) : checked as on create
    if (data.name !== undefined && data.name !== name && !Repo.isValidName(data.name)) {
      throw new Errors.BadRequestError(`Invalid repository name: ${data.name}. Only letters, digits, dots, dashes and underscores, not starting with a dot.`);
    }
    // its flags as they are stored (1 or 0), whoever writes it (the API, the seed, a repositories: entry)
    normalizeUsageFlags(data);
    // the folder it reads as its root : checked, as it is stored ; changed, the repository is read
    // again from the new one once saved (rereadAfterPathChange)
    const pathChanged = await Repository.preparePath(data, repo, name);
    // the credential types it gives are used : neither turned off nor their usage
    const off = (key) => data[key] !== undefined && !isEnabled({ enabled: data[key] });
    if (!opts.fromSeed && !opts.fromRepo && (off("enabled") || off("use_for_credential_types"))) await Repository.assertTypesUnused(repo);
    // one repository at most per object type : turned on here while another one has it, refused ;
    // a usage of a later version too
    await (await repoObjects()).assertUsageAllowed(data, name, repo);
    // one a repositories: entry holds : its uri goes to git, so it never carries a user or a token
    if (repo.repository && !opts.fromRepo && uriCarriesSecret(data.uri)) {
      throw new Errors.BadRequestError(`Repository '${name}' is kept in ${repo.repository}/${repo.repo_file}: its uri must not carry a user or a token, give it a credential instead`);
    }

    // Remove empty fields - but a field the dialog can clear, sent empty, is cleared : its
    // schedule (Scheduled pull off) or its credential. Removed with the others, an empty
    // value left the old one in place, so a repository could never stop being pulled on
    // a schedule nor drop its credential.
    // A repository's repositories: entry (opts.fromRepo) clears whatever its entry no longer declares,
    // each to the value it gives (a description emptied, a column back to null).
    const cleared = Object.fromEntries(
      Object.keys(data)
        .filter((key) => (opts.fromRepo || Repository.CLEARABLE.includes(key)) && (data[key] === "" || data[key] === null))
        .map((key) => [key, opts.fromRepo ? data[key] : null]),
    );
    helpers.removeEmptyFields(data);
    Object.assign(data, cleared);
    // moved to another address without its password typed again (controllers/v2/repository
    // guardRepositoryCredential) : the stored password stays behind, written empty
    if (opts.dropPassword) data.password = "";

    // `name` is an editable field (the repositories page renders it so), and the working
    // tree lives at repoPath/<name>. Renaming the row alone left the tree behind under
    // the old directory, so the renamed repository had no clone at all: every pull
    // answered "not cloned yet" while the old directory sat there orphaned. Move it with
    // the record, under the same claim every other tree-touching operation takes, so the
    // move cannot race a pull or a sync (issue #414).
    const newName = data.name && data.name !== name ? data.name : null;
    if (newName) {
      // BEFORE the claim and before the tree is touched, exactly as delete() does it.
      // It used to be reached inside super.update, i.e. AFTER Repo.rename had already
      // moved the directory - so renaming a seed-managed repository moved its working
      // tree and then answered 403, leaving the row pointing at a name that no longer
      // exists on disk. The repository then read as 'not cloned', every pull failed, and
      // seed.ensureRepositoryClones cloned it again, orphaning the moved tree for good.
      if (!opts.fromSeed) await CrudModel.assertNotManaged(this.modelName, repo.id);
      const claim = await Repository.claim(name)
      if (!claim.affectedRows) {
        throw new Error(`Repository '${name}' not found or already running, try again later`)
      }
      let moved = false;
      try {
        // Repo.rename validates both names and refuses an occupied destination before it
        // moves anything, so its own failures leave the disk untouched.
        moved = Repo.rename(name, newName);
        const res = await super.update(this.modelName, data, repo.id, opts);
        // the folder it reads as its root, under its new name (Repo.rename moved the one kept)
        Repository.keepPath(data, newName);
        // release the claim under the NEW name - the row carries it now
        await Repository.writeState("update AnsibleForms.`repositories` set status = ? where name = ?", [repo.status ?? null, newName])
        // its objects (schedules, credentials ...) say they come from it under its new name
        await (await repoObjects()).renameRepository(name, newName).catch((e) => logger.error(`The objects of repository '${name}' still name it so: ${helpers.getError(e)}`))
        await Repository.afterUsageChange(repo, newName, opts)
        if (pathChanged) await Repository.rereadAfterPathChange(repo, data, newName)
        Repository.resumeIfEnabled(repo, data, newName)
        return res;
      } catch (e) {
        // Put the tree back. The row keeps the old name from here on, so a tree left at
        // the new one is the same orphaned-clone bug this block exists to prevent - only
        // reached through the failure path instead. Best effort: if the move back also
        // fails there is nothing left to try, so say exactly what is where.
        if (moved) {
          try {
            Repo.rename(newName, name);
            Repo.setPath(name, repo.path);
          } catch (e2) {
            logger.error(`Repository '${name}' could not be renamed and its working tree could not be moved back: it is now at '${newName}' while the record still says '${name}'. Move it back by hand. (${helpers.getError(e2)})`)
          }
        }
        await Repository.writeState("update AnsibleForms.`repositories` set status = ? where id = ?", [repo.status ?? null, repo.id])
        throw e;
      }
    }

    const res = await super.update(this.modelName, data, repo.id, opts);
    // read from its new folder from now on
    Repository.keepPath(data, name);
    await Repository.afterUsageChange(repo, name, opts);
    if (pathChanged) await Repository.rereadAfterPathChange(repo, data, name);
    Repository.resumeIfEnabled(repo, data, name);
    return res;
  }

  /**
   * Checks the folder a save gives a repository (its path) and says whether it changes : normalised
   * as it is stored (data.path replaced), refused when it is no folder inside the repository, and
   * a change refused while the repository has changes not pushed yet (assertPathChangeAllowed).
   * The app's save and the config seed's both run it before they write.
   *
   * Args:
   *   data (object): the fields to save.
   *   before (object): the repository as it is stored.
   *   name (string): its name.
   *
   * Returns:
   *   Promise<boolean>: true when the save changes its folder.
   *
   * Raises:
   *   Errors.BadRequestError: no folder inside the repository.
   *   Errors.ConflictError: a change while it has changes not pushed yet.
   */
  static async preparePath(data, before, name) {
    normalizePathField(data)
    if (data.path === undefined) return false
    const stored = Repo.isValidPath(before?.path) ? Repo.normalizePath(before?.path) : String(before?.path ?? "")
    const changed = (data.path || "") !== stored
    if (changed) await Repository.assertPathChangeAllowed(name)
    return changed
  }

  /**
   * Keeps in memory the folder a save gave a repository (Repo.setPath) : read from there at once.
   * A save that sends none leaves the one kept.
   *
   * Args:
   *   data (object): the fields saved.
   *   name (string): its name now.
   */
  static keepPath(data, name) {
    if (data?.path !== undefined) Repo.setPath(name, data.path)
  }

  /**
   * Refuses to change the folder a repository reads as its root while its working tree has changes
   * not pushed yet : they are in the folder it leaves, which its Push would no longer stage (it
   * stages its folder only, Repo.sync). A repository not cloned yet has none.
   *
   * Args:
   *   name (string): the repository.
   *
   * Raises:
   *   Errors.ConflictError: it has changes not pushed yet.
   */
  static async assertPathChangeAllowed(name) {
    if (!Repo.isValidName(name) || !fs.existsSync(path.join(Repo.checkoutOf(name), ".git"))) return
    if (await Repository.hasLocalChanges(name)) {
      throw new Errors.ConflictError(`Repository '${name}' has changes not pushed yet: push or reset it before changing its folder`)
    }
  }

  /**
   * Reads a repository again once the folder it reads as its root changed, as a change of its
   * branch would want : one pull, its objects read from the new folder as a tree cloned again (an
   * object whose file is not there is unlinked and kept in the app, never deleted ; one the new
   * folder gives is taken over, git wins). A folder that is not in the branch fails that pull,
   * said on the repository, its objects left as they were. A repository turned off, or not cloned
   * yet, is read once it is pulled or cloned. A failure is logged, never thrown : the record was
   * saved.
   *
   * Args:
   *   before (object): the repository as it was.
   *   data (object): the fields saved.
   *   name (string): its name now.
   *
   * Returns:
   *   Promise<void>
   */
  static async rereadAfterPathChange(before, data, name) {
    const enabled = data.enabled !== undefined ? isEnabled(data) : isEnabled(before)
    if (!enabled || !Repo.isValidName(name) || !fs.existsSync(Repo.checkoutOf(name))) return
    logger.notice(`Repository '${name}' reads ${Repo.pathOf(name) ? `its folder '${Repo.pathOf(name)}'` : "its whole checkout"} from now on: reading it again`)
    try {
      await Repository.pull(name, { reset: true })
    } catch (e) {
      logger.error(`Repository '${name}' could not be read from its new folder: ${helpers.getError(e)}`)
      // refused before it ran (changes not pushed yet in the new folder) : said where its pull output
      // is, its page then telling why it was not read ; a pull that ran wrote its own already, and
      // one busy (another one running) is left to the one that holds it
      if (e?.name === "ConflictError") {
        await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, pulled_at = NOW(), pull_status = 'failed' where name = ? and COALESCE(status,'') <> 'running'", [`Not read from its folder '${Repo.pathOf(name)}': ${helpers.getError(e)}`, name], { name }).catch(() => {})
      }
    }
  }

  /**
   * Reads the folder every repository reads as its root from the database into memory
   * (Repo.setPaths) : at the start of a process, and when another process changed a repository
   * (its change notice, init/cluster.js). A database that cannot answer (its column not patched
   * yet) leaves what was known, said in the log.
   *
   * Returns:
   *   Promise<void>
   */
  static async refreshPaths() {
    try {
      Repo.setPaths(await mysql.do("SELECT name, path FROM AnsibleForms.`repositories`"))
    } catch (e) {
      logger.warning(`The folders the repositories read could not be read: ${helpers.getError(e)}`)
    }
  }

  /**
   * Follows a repository turned on again (its Enabled) : it resumes with a pull, in the
   * background (a clone when it was never cloned), as its own Pull does ; a failure is said where
   * its pull output is.
   *
   * Args:
   *   before (object): the repository as it was.
   *   data (object): the fields saved.
   *   name (string): its name now.
   */
  static resumeIfEnabled(before, data, name) {
    if (data.enabled === undefined || isEnabled(before) || !isEnabled(data)) return;
    Repository.clone(name).catch((e) => logger.error(`Repository '${name}' was turned on but could not be pulled: ${helpers.getError(e)}`));
  }

  /**
   * Follows a repository made, or no longer, the repository of object types (the schedules, the
   * credentials, the runners ...) : made one, it takes the app's objects of each ; no longer one,
   * its objects are unlinked and stay in the app (lib/repoObjects/engine.js afterUsageChange, the
   * repository pulled once). What it did is put in opts.report, by type, for the answer. A failure
   * is logged, never thrown : the repository itself was saved. A usage whose activation the
   * repository was too busy for is turned off again (said in the report) : its record read fresh.
   *
   * Args:
   *   before (object): the repository as it was.
   *   name (string): its name now.
   *   opts (object): { report (an object the result is written to, by type) }.
   *
   * Returns:
   *   Promise<object>: what it did, by type ({} when no flag changed).
   */
  static async afterUsageChange(before, name, opts = {}) {
    try {
      const flags = OBJECT_FLAGS.join(", ")
      const rows = await mysql.do(`SELECT ${flags} FROM AnsibleForms.\`repositories\` WHERE name = ?`, [name])
      const report = await (await repoObjects()).afterUsageChange(before, name, rows?.[0] || {}, { report: opts.report })
      if (Object.values(report).some((r) => r.turnedOff)) Repository.evictCache({ name })
      // what it did after the lines of the pull it ran : its page's last pull output tells it all
      await Repository.appendUsageReport(name, report)
      return report
    } catch (e) {
      logger.error(`The objects of repository '${name}' could not follow its usage: ${helpers.getError(e)}`)
      return {}
    }
  }

  /**
   * Adds what turning a repository's usages on or off did (lib/repoObjects/engine.js
   * usageReportText : the objects written, read in, kept, unlinked) to its last pull output, after
   * the lines of the pull or clone it ran : its page shows the files the activation wrote, never
   * only a pull saying they are not there. A failure is logged, never thrown.
   *
   * Args:
   *   name (string): the repository.
   *   report (object): what it did, by type (afterUsageChange's).
   *
   * Returns:
   *   Promise<void>
   */
  static async appendUsageReport(name, report) {
    try {
      const text = await (await repoObjects()).usageReportText(report)
      if (text) await Repository.writeState("update AnsibleForms.`repositories` set pull_output = CONCAT(COALESCE(pull_output, ''), ?) where name = ?", [text, name], { name })
    } catch (e) {
      logger.error(`What the usages of repository '${name}' did could not be added to its pull output: ${helpers.getError(e)}`)
    }
  }

  /**
   * Refuses to take away a repository giving credential types that credentials are made from.
   *
   * Args:
   *   repo (object): the repository, as it is stored.
   *
   * Raises:
   *   Errors.ConflictError: one of its types is used.
   */
  static async assertTypesUnused(repo) {
    if (!Number(repo.use_for_credential_types) || !isEnabled(repo)) return;
    // imported here : it reads this model
    const { assertRepositoryUnused } = await import("../lib/credentialTypes.js");
    await assertRepositoryUnused(repo.name);
  }

  // Override delete to cleanup disk
  static async delete(name, opts = {}) {
    logger.info(`Deleting repository ${name}`);
    const repo = await this.findByName(name);
    if (!repo) throw new Error(`No repository found with name ${name}`);

    // This deletes with its own SQL rather than through CrudModel.delete, so the
    // managed guard has to be asked for explicitly - otherwise a seeded repository
    // would be refused an edit but still be deletable, which is worse than either.
    if (!opts.fromSeed) await CrudModel.assertNotManaged(this.modelName, repo.id);

    if (!opts.fromSeed && !opts.fromRepo) await Repository.assertTypesUnused(repo);

    // the repository of object types (the schedules, the credentials ...) : pulled once more, its
    // files read in by the pull itself - before the claim below, which the pull takes too
    const holds = objectTypesOf(repo).length > 0
    let pulled = "not cloned"
    if (holds && Repo.isValidName(name) && fs.existsSync(Repo.checkoutOf(name))) {
      try {
        await Repository.pull(name)
        pulled = "pulled"
      } catch (e) {
        pulled = `not pulled: ${helpers.getError(e)}`
        logger.warning(`Repository '${name}' could not be pulled before it is deleted, its working copy is read as it is: ${helpers.getError(e)}`)
      }
    }

    // Claim the repo BEFORE deleting the tree, exactly as reset() does and for the same
    // reason: this rm -rf's the working tree, which must not race a pull or a sync
    // running git on it (issue #414). Without the claim a scheduled pull could be
    // checking out into the directory as it is being removed, recreating files after the
    // rmSync - and since the row is then gone, persistent/repositories/<name> is left
    // orphaned with a stale .git/config. Creating a repository with the same name
    // afterwards hits Repo.clone's "already exists, pulling instead" path, so the new
    // repository silently pulls from the OLD remote and reports success.
    // Claimed after assertNotManaged, so a refused delete never touches the status.
    const claim = await Repository.claim(name)
    if (!claim.affectedRows) {
      throw new Error(`Repository '${name}' not found or already running, try again later`)
    }
    try {
      // its objects unlinked - they stay in the app (the files in git are not touched) - only now
      // the delete holds the claim : one refused (busy) never leaves them unlinked while the
      // repository still holds them. Read in once more under that claim, never waiting for it
      if (holds) {
        const objects = await repoObjects()
        const report = await objects.asHolding(name, () => objects.afterUsageChange(repo, name, {}, { report: opts.report, pull: false }))
        for (const r of Object.values(report)) if (r.deactivated && !r.deactivated.pull) r.deactivated.pull = pulled
      }
      // awaited : it was fire-and-forget, so a validateRepoName throw became an unhandled
      // rejection while the record was removed anyway
      await Repo.delete(name);
    } catch (e) {
      // release the claim, or a failed rm wedges the repo at 'running' for ever
      await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, status = 'failed', pull_status = 'failed' where name = ?", [e.message, name], { name })
      throw e
    }
    // Deletes with its own SQL, so it must evict what CrudModel.delete would have:
    // findByName above populated `name:<name>` in the shared cache, and without the
    // eviction GET /api/v2/repository/<name> kept answering 200 with a deleted
    // repository.
    const deleted = await Repository.writeState("DELETE FROM AnsibleForms.`repositories` WHERE name = ?", [name], { name, id: repo?.id });
    return deleted;
  }

  static async findById(id) {
    const repo = rememberPaths(await super.findById(this.modelName, id));
    // Mask password for API
    if (repo && repo.password) repo.password = SECRET_MASK;
    return repo;
  }

  static async findAll() {
    const repos = rememberPaths(await super.findAll(this.modelName));
    // Mask passwords before returning to API
    repos.forEach(r => {
      if (r.password) r.password = SECRET_MASK;
    });
    return repos;
  }

  static async findByName(name) {
    logger.debug(`Finding repository ${name}`);
    const repo = rememberPaths(await super.findByName(this.modelName, name));
    if (!repo) throw new Error("No repository found with name " + name);
    // Don't mask password here - internal use needs real password
    return repo;
  }

  /**
   * Refuses a repository turned off (its Enabled) : it is neither pulled, pushed, reset nor
   * written to until it is turned on again (lib/enabledRecords.js).
   *
   * Args:
   *   name (string): the repository.
   *
   * Returns:
   *   Promise<void>: settles for one that is on, or unknown (its caller says it is missing).
   *
   * Raises:
   *   Errors.ConflictError: the repository is turned off.
   */
  static async assertEnabled(name) {
    const rows = await mysql.do("SELECT name, enabled FROM AnsibleForms.`repositories` WHERE name = ?", [name])
    assertEnabled("repository", rows?.[0])
  }

  // Override reset to use CRUD pattern ; opts.by : who or what started it (RepositoryOperation.record)
  static async reset(name, opts = {}) {
    logger.info(`Resetting repository ${name}`);
    // claim the repo BEFORE deleting the tree : a reset rm's the working tree,
    // which must not race a pull/sync running git on it (issue #414). A reset is a
    // fresh clone, so its Pull reads running meanwhile.
    const claim = await Repository.claim(name, "pull")
    if (!claim.affectedRows) {
      throw new Error(`Repository '${name}' not found or already running, try again later`)
    }
    const startedAt = Date.now()
    try {
      await Repo.delete(name); // delete the repo on disk
      // recreate it ; clone writes the final status. The objects whose file is not in the
      // remote (written by the app, never pushed) are unlinked and kept, never deleted
      await Repository.clone(name, true, { reset: true, by: opts.by, startedAt });
    } catch (e) {
      // release the claim so a delete failure doesn't wedge the repo at 'running'
      await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, pulled_at = NOW(), status = 'failed', pull_status = 'failed' where name = ?", [e.message, name], { name })
      await RepositoryOperation.record({ repository: name, action: "reset", by: opts.by, startedAt, status: "failed", output: Repository.maskSecrets(e.message) })
      throw e
    }
  }

  // Helper methods (not CRUD operations)

  /**
   * The repository with the user and password git uses : those of the credential it names
   * (Connections > Credentials, a secret store behind it is read too), else its own. Only
   * where git runs - never for the API, which would then show the credential's user.
   *
   * Args:
   *   repo (object): the repository record.
   *
   * Returns:
   *   Promise<object>: a copy with user and password set from its credential, or the record.
   *
   * A git credential signing in with a token keeps no user : git still sends one, GIT_TOKEN_USER,
   * which GitHub, GitLab and Azure DevOps accept with a token (Bitbucket's x-token-auth is typed as
   * the user of a Password one).
   *
   * Raises:
   *   Error: the credential it names does not exist.
   */
  static async withCredential(repo) {
    if (!repo?.credential) return repo
    const cred = await Credential.resolveByName(repo.credential)
    if (!cred || (!cred.user && !cred.password)) {
      throw new Error(`Repository '${repo.name}' uses the credential '${repo.credential}', which is not found`)
    }
    // a token without a user : the user git sends with it
    const user = cred.user || (cred.password ? GIT_TOKEN_USER : '')
    return { ...repo, user, password: cred.password }
  }

  /**
   * What git signs in with for a repository : its user and token (its own, or its credential's)
   * over http(s), answered by the askpass script (Repo.authEnv) ; none over ssh, or without them.
   * The address itself never carries them.
   *
   * Args:
   *   repo (object): the repository, with its credential applied (withCredential).
   *
   * Returns:
   *   object|null: { user, password }, or null.
   */
  static gitAuth(repo) {
    if (!repo?.uri || !/^https?:\/\//i.test(repo.uri)) return null
    if (!repo.user || !repo.password) return null
    return { user: repo.user, password: repo.password }
  }

  // mask credentials in git output before it is stored / returned : the embedded
  // password can appear as plain text (git stderr) or escaped (the command
  // banner), so mask the URL pattern AND the raw password value
  static maskSecrets(output, repo) {
    let o = Repo.maskGitToken(String(output ?? ""))
    // also mask the raw password value (it can appear escaped in the command
    // banner) ; only for non-trivial passwords, so a short one can't over-mask
    if (repo && repo.password && String(repo.password).length >= 8) {
      o = o.split(repo.password).join("*******")
    }
    return o
  }

  static async hasFormsRepository() {
    try {
      var repositories = await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_forms AND ${ENABLED}`)
      return (repositories.length > 0)
    } catch (e) {
      logger.error("Failed to check repositories: ", e)
      return false
    }
  }

  static async getConfigPath() {
    // No catch that answers "" - same reasoning as getFormsFolders above. "" means "use the
    // local config file", so a database blip made every config write land in
    // persistent/config.yaml while the repository copy kept being served, discarding the
    // edit silently. Let it throw; the caller reports the real cause.
    const foundConfigs = (await Repository.getConfigCandidates()).filter((c) => fs.existsSync(c.path))
    if (foundConfigs.length === 0) {
      return ""
    }
    if (foundConfigs.length > 1) {
      const configList = foundConfigs.map(c => `${c.repo}/${path.basename(c.path)}`).join(", ")
      logger.warning(`Multiple config files found in repositories: ${configList}. Using first one: ${foundConfigs[0].repo}/${path.basename(foundConfigs[0].path)}`)
    }
    return foundConfigs[0].path
  }

  /**
   * The files the base configuration may be served from (getConfigPath), in the order they are
   * tried : the config.yaml of every forms repository, in the order they were added (the 7.3
   * layout, kept for backwards compatibility) ; none when a repository holds the roles, the
   * categories or the constants, then the base is the local CONFIG_PATH (or the database copy).
   * One not there yet is a candidate too : made, it would be served. The designer's explorers and
   * its forms save never write one (lib/repoObjects/ownedPaths.js).
   *
   * Returns:
   *   Promise<object[]>: [{ repo (its repository), path (absolute) }].
   *
   * Raises:
   *   Error: the repositories could not be read (never answered as "none", see getConfigPath).
   */
  static async getConfigCandidates() {
    // The roles, the categories and the constants : each from its own repository (use_for_roles,
    // use_for_categories, use_for_constants, lib/configKeys.js), laid over the base configuration -
    // which then is the local CONFIG_PATH (or the database copy), never a repository's file
    const keyRepositories = await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE (use_for_roles OR use_for_categories OR use_for_constants) AND ${ENABLED} ORDER BY name`)
    if (keyRepositories.length > 0) return []
    // Fall back to old behavior: the use_for_forms repositories (backwards compatibility), in the
    // order they were added : the first one holding a config.yaml wins, the same one every time
    const repositories = sortedById(await mysql.do(`SELECT id, name FROM AnsibleForms.\`repositories\` WHERE use_for_forms AND ${ENABLED} ORDER BY id`))
    return repositories.map((repo) => ({ repo: repo.name, path: path.join(Repo.folderOf(repo.name), "config.yaml") }))
  }

  // Return the forms folder of every forms repository, with the repository
  // name : [{name, path}]. The 'forms' subfolder is used when it exists,
  // otherwise the repository root.
  static async getFormsFolders() {
    // Deliberately NOT wrapped in a catch that returns [].
    //
    // [] is not "there are no forms repositories", it is "I could not find out" - and
    // every caller treats it as the fact. getSaveTargets computes `repoMode` from the
    // length, so a transient database error during a designer save skipped the
    // "repository is not cloned yet" guard, took no git write-lock, and wrote every form
    // into the local persistent/forms folder instead of the repository working tree. The
    // save reported success; once the database recovered the repository copies were
    // served again and the user's work was simply gone. Form.load has the same problem in
    // reverse: it would quietly serve the local forms in place of the repository's.
    //
    // Failing loudly is the only honest answer, and it is the rule this codebase already
    // applies to health.model's authenticationFacts.
    // in the order they were added : a form name defined in two of them resolves to the first one's,
    // every time
    const repositories = sortedById(await mysql.do(`SELECT id, name FROM AnsibleForms.\`repositories\` WHERE use_for_forms AND ${ENABLED} ORDER BY id`))

    return repositories.map(repo => {
      const repoPath = Repo.folderOf(repo.name)
      const formsSubPath = path.join(repoPath, "forms")
      if(fs.existsSync(formsSubPath)){
        logger.debug(`Using forms subfolder for repository '${repo.name}': ${formsSubPath}`)
        // dedicated: this folder is ours, so Form.save may delete files that no longer
        // correspond to a form. Stated as a FLAG rather than inferred from the basename -
        // a repository literally named 'forms' has a root path ending in /forms, and that
        // made Form.save treat the whole repository root as fully managed and delete every
        // unrelated yaml in it (playbooks, inventories, .gitlab-ci.yml) on the next save.
        return { name: repo.name, path: formsSubPath, dedicated: true }
      } else {
        logger.debug(`Forms subfolder not found for repository '${repo.name}', using root path: ${repoPath}`)
        return { name: repo.name, path: repoPath, dedicated: false }
      }
    })
  }

  static async getFormsFolderPath() {
    const folders = await Repository.getFormsFolders()
    const formsPaths = folders.map(f => f.path)
    if (formsPaths.length > 0) {
      logger.debug(`Found ${formsPaths.length} forms folder(s) from repositories: ${formsPaths.join(", ")}`)
    }
    return formsPaths
  }

  /**
   * The repositories used for playbooks, the one used first : in the order they were added (the
   * first one's playbooks, as 7.3 took them) - for the app and for an RTE that has its own clones
   * (runners/rteHub.js), the same one.
   *
   * Returns:
   *   Promise<object[]>: [{ id, name }] ; none when no repository is used for playbooks.
   */
  static async playbooksRepositories() {
    return sortedById(await mysql.do(`SELECT id, name FROM AnsibleForms.\`repositories\` WHERE use_for_playbooks AND ${ENABLED} ORDER BY id`))
  }

  /**
   * The root of a repository a form names as its playbook's (playbookRepository) : the folder the
   * playbook runs from, so the repository's ansible.cfg, roles and collections apply.
   *
   * Args:
   *   name (string): the repository.
   *
   * Returns:
   *   Promise<string>: its folder.
   *
   * Raises:
   *   Error: no repository of that name is used for playbooks, or __self__ (in none).
   */
  static async playbookRepositoryRoot(name) {
    // __self__ left as it is : the form (or the workflow file) is in no repository
    if (name === SELF_REPOSITORY) {
      throw new Error(`playbookRepository '${SELF_REPOSITORY}' names the repository the form or the workflow is in, and it is in none`)
    }
    const repositories = await Repository.playbooksRepositories()
    if (!repositories.some((r) => r.name === name)) {
      throw new Error(`playbookRepository '${name}' is not a repository used for playbooks`)
    }
    return Repo.folderOf(name)
  }

  static async getAnsiblePath() {
  try{
    var repositories = await Repository.playbooksRepositories()
    
    if(repositories.length === 0){
      return ""
    }
    
    // several may hold playbooks : a form names its own with playbookRepository ; the others run
    // the first one's
    
    const repoPath = Repo.folderOf(repositories[0].name)
    const playbooksSubPath = path.join(repoPath, "playbooks")
    
    // Check if playbooks subfolder exists
    if(fs.existsSync(playbooksSubPath)){
      logger.debug(`Using playbooks subfolder for repository '${repositories[0].name}': ${playbooksSubPath}`)
      return playbooksSubPath
    } else {
      logger.debug(`Playbooks subfolder not found for repository '${repositories[0].name}', using root path: ${repoPath}`)
      return repoPath
    }
  }catch(e){
      logger.error("Failed to get ansible path: ", e)
      return ""
    }
  }

  // the vars files the forms load (a form's varsFiles) : the vars folder of the first forms
  // repository that has one, else the local folder (VARS_FILES_PATH). They are the forms' own, so
  // they come from - and are pushed back to - the forms repository ; 7 has no repository usage
  // of their own any more.
  static async getVarsFilesPath() {
    try {
      const repositories = await Repository.findFormsRepositories()
      for (const repo of repositories) {
        const varsPath = path.join(Repo.folderOf(repo.name), "vars")
        if (fs.existsSync(varsPath)) {
          logger.debug(`Using the vars folder of forms repository '${repo.name}': ${varsPath}`)
          return varsPath
        }
      }
      return appConfig.varsFilesPath
    } catch (e) {
      logger.error("Failed to get vars files path: ", e)
      return appConfig.varsFilesPath
    }
  }

  // where the inventories the playbook forms name (inventory: <name>) are : the local folder
  // (INVENTORY_PATH), one folder per inventory, and each repository used for inventories, which
  // IS an inventory - named after it, its inventory.yaml, group_vars and host_vars at its root.
  // Read where the playbook runs as well (the RTE), from its own REPO_PATH and INVENTORY_PATH.
  static async getInventoryRoots() {
    const local = { repository: null, root: appConfig.inventoryPath }
    try {
      const repositories = sortedByName(await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_inventories AND ${ENABLED} ORDER BY name`))
      return [local, ...repositories.filter((repo) => Repo.isValidName(repo.name)).map((repo) => ({ repository: repo.name, root: Repo.folderOf(repo.name) }))]
    } catch (e) {
      logger.error("Failed to get the inventories repositories: ", e)
      return [local]
    }
  }

  // where the workflow files are (the AWX export syntax : job_templates, and the workflows under
  // controller_workflows or workflow_job_templates) : the local folder (WORKFLOWS_PATH), then each repository used for
  // workflows, its files under its name
  static async getWorkflowsRoots() {
    const local = { repository: null, root: appConfig.workflowsPath }
    try {
      const repositories = sortedByName(await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE use_for_workflows AND ${ENABLED} ORDER BY name`))
      return [local, ...repositories.filter((repo) => Repo.isValidName(repo.name)).map((repo) => ({ repository: repo.name, root: Repo.folderOf(repo.name) }))]
    } catch (e) {
      logger.error("Failed to get the workflows repositories: ", e)
      return [local]
    }
  }

  // migration path (issue #414) : when the only forms repository is cloned and
  // contains no forms content yet, its working tree is seeded with the local
  // designer forms (config.yaml + forms folder) ; nothing is pushed until the
  // first 'Push to repo'
  static async seedFormsRepo(name) {
    const formsRepos = await Repository.findFormsRepositories()
    if (formsRepos.length !== 1 || formsRepos[0].name !== name) {
      return ""
    }
    const repoDir = Repo.folderOf(name)
    // also treat loose *.yaml at the repo root as content (root-served forms),
    // so seeding never overwrites a repo that already holds forms
    const rootYaml = fs.existsSync(repoDir) && fs.readdirSync(repoDir).some(f => /\.(yaml|yml)$/i.test(f))
    const hasContent = rootYaml || fs.existsSync(path.join(repoDir, "config.yaml")) || fs.existsSync(path.join(repoDir, "forms"))
    if (hasContent) {
      return ""
    }
    // links that lead nowhere yet, or out of the repository : never written through
    if (["config.yaml", "forms"].some((entry) => !isRepositoryFile(Repo.checkoutOf(name), path.join(repoDir, entry)))) {
      logger.warning(`Not seeding forms repository '${name}': its config.yaml or its forms folder is a link that leads out of it`)
      return ""
    }
    if (fs.existsSync(appConfig.configPath)) {
      fse.copySync(appConfig.configPath, path.join(repoDir, "config.yaml"))
    }
    if (fs.existsSync(appConfig.formsFolderPath)) {
      fse.copySync(appConfig.formsFolderPath, path.join(repoDir, "forms"))
    }
    logger.notice(`Seeded forms repository '${name}' with the local designer forms`)
    return "\nThe repository was empty: the working tree was seeded with the local designer forms, use 'Push to repo' to publish them"
  }

  // when claimed=true the caller already holds the atomic status='running' lock
  // (e.g. reset, which must claim before it deletes the tree) ; this avoids a
  // double-claim that would otherwise fail its own guard (issue #414)
  //
  // opts.activate (default true) : its first clone - no working tree before it - takes the app's
  // objects of the types it holds (lib/repoObjects/engine.js afterGit), so a repository that was
  // not cloned when its usage was turned on takes them once it is ; false when the caller
  // activates it itself. opts.reset : cloned again by a reset. A reset, as any clone where there
  // was no working tree (one that was gone, a reset whose clone failed), reads the files as cloned
  // again : an object whose file is not there may never have been pushed, it is unlinked and kept
  // in the app, never deleted. opts.by : who or what started it, for the observability
  // (RepositoryOperation.record) ; opts.startedAt : when, for a reset, which deleted the tree first
  static async clone(name, claimed = false, opts = {}) {
    var output, status, head, repo
    // no checkout before it (the folder it reads as its root is checked once cloned)
    const fresh = Repo.isValidName(name) && !fs.existsSync(Repo.checkoutOf(name))
    const first = !claimed && opts.activate !== false && fresh
    if (!claimed) {
      // the settings' Pull runs a clone, which pulls a repository already cloned
      // (Repo.clone) : the same rule as a pull (assertNoLocalChanges). A reset deletes
      // the working tree first and comes in claimed, so it is never refused here.
      await Repository.assertNoLocalChanges(name)
      // atomic check-and-set : a clone must not run git while a pull/sync/reset
      // is touching the same working tree ; a clone is a pull, its Pull reads running
      const claim = await Repository.claim(name, "pull")
      if (!claim.affectedRows) {
        throw new Error(`Repository '${name}' not found or already running, try again later`)
      }
    }
    const startedAt = opts.startedAt ?? Date.now()
    try {
      repo = await Repository.withCredential(await Repository.findByName(name))
      var branch = repo.branch || undefined
      output = await Repo.clone(repo.uri, name, branch, Repository.gitAuth(repo))
      // the folder it reads as its root : in the branch, or nothing is read (never an empty one)
      Repo.assertFolder(name)
      if (repo.use_for_forms) {
        output += await Repository.seedFormsRepo(name)
      }
      // its object types read into their tables, still under the claim ; its first clone takes
      // the app's objects of each, a clone into a missing tree (or a reset) reads them as cloned
      // again (objectsAfterFreshClone)
      if (fresh || opts.reset) output += await objectsAfterFreshClone(name, repo, first)
      else if (objectTypesOf(repo).length) output += await (await repoObjects()).afterGit(name, repo, { activate: false, reset: false })
      // its configuration keys read from config.yaml : deprecated, said (lib/configKeys.js)
      output += await deprecationLines(name)
      // a form name it shares with another forms repository : which copy is used, which skipped
      output += await (await formModel()).duplicateLines(name)
      status = "success"
    } catch (e) {
      output = e.message
      status = "failed"
    }
    output = Repository.maskSecrets(output, repo) // never expose git credentials
    await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, pulled_at = NOW(), status = ?, pull_status = ? where name = ?", [output, status, status, name], { name })
    const action = opts.reset ? "reset" : fresh ? "clone" : "pull"
    await RepositoryOperation.record({ repository: name, action, by: opts.by, startedAt, status, output })
    if (status == "success") {
      // Repo.info runs `git rev-parse --short HEAD`, which exits 128 on a repository
      // whose remote is EMPTY - a case this model explicitly supports (see
      // seedFormsRepo). The operation genuinely succeeded and its status is already
      // stored, so a missing head must not become a rejection that unwinds past it -
      // in the clone path that rejection has no caller at all, since create() runs it
      // in the background.
      try {
        head = await Repo.info(name)
        await Repository.writeState("update AnsibleForms.`repositories` set head = ? where name = ?", [head, name], { name })
      } catch (e) {
        logger.warning(`'${name}' succeeded but its HEAD could not be read (an empty repository has none): ${helpers.getError(e)}`)
      }
    }
  }

  /**
   * Refuses a pull over a working tree that has changes not pushed yet : uncommitted
   * changes, or commits not pushed (a designer save nobody pushed). The scheduled pull
   * skips such a repository (cron.service.js) ; a manual pull now follows the same rule,
   * rather than running git and failing on a conflict, or merging over work that was
   * never pushed. Checked before the repository is claimed : a refused pull leaves its
   * status as it was.
   *
   * A repository not cloned yet has nothing to lose, and is not checked.
   *
   * Args:
   *   name (string): the repository.
   *
   * Raises:
   *   Errors.ConflictError: the working tree has changes not pushed yet (409).
   *   Error: git could not tell (Repo.hasChanges never answers "no changes" on a failure).
   */
  static async assertNoLocalChanges(name) {
    if (!Repo.isValidName(name) || !fs.existsSync(path.join(Repo.checkoutOf(name), ".git"))) return
    if (await Repository.hasLocalChanges(name)) {
      throw new Errors.ConflictError(friendlyPullError("", name, true))
    }
  }

  // opts.reset : its objects read as a tree cloned again (an object whose file is not there is
  // unlinked and kept, never deleted) : the folder it reads as its root changed
  // (rereadAfterPathChange) ; opts.by : who or what started it (RepositoryOperation.record)
  static async pull(name, opts = {}) {
    var output, status, head
    // a working tree with changes not pushed yet is not pulled over, as the scheduled pull does
    await Repository.assertNoLocalChanges(name)
    // atomic check-and-set : a pull and a sync (or another pull) must not run
    // git on the same working tree at the same time (issue #414) ; its Pull reads running
    const claimed = await Repository.claim(name, "pull")
    if (!claimed.affectedRows) {
      throw new Error(`Repository '${name}' not found or already running, try again later`)
    }
    const startedAt = Date.now()
    var pullRepo = null
    var repoUnknown = false
    try {
      // the row is guaranteed to exist - the claim above matched it - so a failure here
      // is a real database or decrypt fault, which is exactly when NOT to degrade
      pullRepo = await Repository.findByName(name).catch(() => { repoUnknown = true; return null })
      // its credential : what the pull signs in with, and the password masked in the output
      if (pullRepo) pullRepo = await Repository.withCredential(pullRepo).catch(() => pullRepo)
      output = await Repo.pull(name, Repository.gitAuth(pullRepo), pullRepo?.uri)
      // the folder it reads as its root : in the branch it pulled, or nothing is read - never an
      // empty one, whose read would remove every object it holds
      Repo.assertFolder(name)
      // its schedules: entries read into the schedule table, still under the claim : what changed
      // is said under git's output
      if (objectTypesOf(pullRepo).length) {
        output += await (await repoObjects()).afterGit(name, pullRepo, opts.reset ? { activate: false, reset: true } : undefined)
      }
      // its configuration keys read from config.yaml : deprecated, said (lib/configKeys.js)
      output += await deprecationLines(name)
      // a form name it shares with another forms repository : which copy is used, which skipped
      output += await (await formModel()).duplicateLines(name)
      status = "success"
    } catch (e) {
      output = e.message
      status = "failed"
    }
    // maskSecrets does two things: it rewrites the https://user:pass@host form, AND it
    // blanks any literal occurrence of this repository's password. With a null repo only
    // the first runs, so a password appearing in any other shape survived into the output
    // column and back to the API. Withhold the output entirely rather than risk it.
    if (repoUnknown) {
      logger.error(`Could not read repository '${name}' to mask its credentials ; withholding the git output`)
      output = `The git output was withheld: this repository's record could not be read, so its credentials could not be masked.`
    } else {
      output = Repository.maskSecrets(output, pullRepo) // never expose git credentials
    }
    await Repository.writeState("update AnsibleForms.`repositories` set pull_output = ?, pulled_at = NOW(), status = ?, pull_status = ? where name = ?", [output, status, status, name], { name })
    await RepositoryOperation.record({ repository: name, action: "pull", by: opts.by, startedAt, status, output: friendlyPullError(output, name) })
    if (status == "success") {
      // Repo.info runs `git rev-parse --short HEAD`, which exits 128 on a repository
      // whose remote is EMPTY - a case this model explicitly supports (see
      // seedFormsRepo). The operation genuinely succeeded and its status is already
      // stored, so a missing head must not become a rejection that unwinds past it -
      // in the clone path that rejection has no caller at all, since create() runs it
      // in the background.
      try {
        head = await Repo.info(name)
        await Repository.writeState("update AnsibleForms.`repositories` set head = ? where name = ?", [head, name], { name })
      } catch (e) {
        logger.warning(`'${name}' succeeded but its HEAD could not be read (an empty repository has none): ${helpers.getError(e)}`)
      }
    } else {
      // a pull failure used to be swallowed (status only) ; surface it so the
      // designer 'Load (repository)' does not report a false success. Local
      // uncommitted changes blocking the merge get a clear, actionable message.
      throw new Error(friendlyPullError(output, name))
    }
  }

  static async findFormsRepositories() {
    try {
      // in the order they were added, as the forms folders are read (getFormsFolders)
      return sortedById(await mysql.do(`SELECT id,name,status,head FROM AnsibleForms.\`repositories\` WHERE use_for_forms AND ${ENABLED} ORDER BY id`))
    } catch (e) {
      logger.error("Failed to get forms repositories: ", e)
      return []
    }
  }

  // the repository that holds config.yaml (categories/roles/constants) ; config
  // is written to and pushed from there. Returns null when config is local.
  // With the roles, the categories and the constants each in a repository of their own
  // (lib/configKeys.js), the first of them the designer writes : the categories', the
  // constants', then the roles'.
  static async getConfigRepoName() {
    const configPath = await Repository.getConfigPath()
    return configRepoFromPath(configPath, appConfig.repoPath) || (await Repository.findKeyRepositories())[0]?.name || null
  }

  /**
   * The repositories holding the roles, the categories or the constants (lib/configKeys.js) : a
   * designer save writes those keys into them, so they are pushed from the designer as the forms
   * repositories are.
   *
   * Returns:
   *   Promise<object[]>: [{ name, status, head }], the categories' first, then the constants',
   *     then the roles' ; none when no repository holds them (or they cannot be read).
   */
  static async findKeyRepositories() {
    try {
      // the roles last : the admin's, the designer saves them unchanged
      const flags = [...CONFIG_KEYS.filter((k) => k.key !== "roles"), ...CONFIG_KEYS.filter((k) => k.key === "roles")].map((k) => k.flag)
      const rows = sortedByName(await mysql.do(`SELECT name,status,head,${flags.join(",")} FROM AnsibleForms.\`repositories\` WHERE (${flags.join(" OR ")}) AND ${ENABLED} ORDER BY name`))
      // by the key, then by name : the one the designer writes the most first
      return flags.flatMap((flag) => rows.filter((r) => Number(r[flag]))).filter((r, i, all) => all.findIndex((x) => x.name === r.name) === i).map(({ name, status, head }) => ({ name, status, head }))
    } catch (e) {
      logger.error("Failed to get the repositories of the roles, the categories and the constants: ", e)
      return []
    }
  }

  // the repositories the designer can push to : the forms repos plus the
  // config-origin repo when config lives in a separate use_for_config repo, and the
  // repositories holding the roles, the categories or the constants, so config edits
  // made in the designer can be committed and flagged as unpushed
  static async findPushableRepositories() {
    const repos = await Repository.findFormsRepositories()
    const add = (r) => { if (r && !repos.some(x => x.name === r.name)) repos.push(r) }
    const configRepo = configRepoFromPath(await Repository.getConfigPath(), appConfig.repoPath)
    if (configRepo) {
      try {
        const cfg = await mysql.do("SELECT name,status,head FROM AnsibleForms.`repositories` WHERE name = ?", [configRepo])
        add(cfg[0])
      } catch (e) {
        logger.error("Failed to add config repository to the pushable set: ", e)
      }
    }
    for (const r of await Repository.findKeyRepositories()) add(r)
    return repos
  }

  // are there new forms staged (created in the designer, not yet pushed to a
  // repository) ? they live in the staging folder until a 'Push to repo'
  // A designer save keeps a form's relative path ('team/deploy.yaml'), so staged
  // forms can sit in subfolders : the whole staging tree is walked (stagedYamlFiles),
  // not only its top level, or a nested new form was never flagged nor pushed.
  static hasStagedForms() {
    return stagedYamlFiles(appConfig.formsStagingPath).length > 0
  }

  // the forms repositories with a 'dirty' flag (uncommitted or unpushed changes) and a 'forms' one,
  // the config-origin repository name, whether new forms are staged but not yet pushed (issue
  // #414), and the forms folders ([{ repository (null : the local one), folder (in it : 'forms'
  // or ''), path (absolute) }])
  static async formsRepoStatus() {
    const repositories = await Repository.findPushableRepositories()
    const configRepo = await Repository.getConfigRepoName()
    // which of them are used for forms (the others hold the roles, the categories or the
    // constants) : none is the designer's local mode, its Push asking where (AppPushTargetDialog)
    const formsNames = new Set((await Repository.findFormsRepositories()).map((r) => r.name))
    const withDirty = []
    for (const repo of repositories) {
      withDirty.push({ ...repo, forms: formsNames.has(repo.name), dirty: await Repo.hasChanges(repo.name) })
    }
    // where the forms are, for the explorer's root row : each forms repository's forms folder (its
    // forms subfolder, else its root), or the local forms folder when none is used for forms
    const folders = await Repository.getFormsFolders()
    const formsFolders = folders.length
      ? folders.map((d) => ({ repository: d.name, folder: d.dedicated ? "forms" : "", path: d.path }))
      : [{ repository: null, folder: "", path: path.resolve(appConfig.formsFolderPath) }]
    return { repositories: withDirty, configRepo, staged: Repository.hasStagedForms(), formsFolders }
  }

  // each repository with `unpushed` : its working tree has changes not committed, or commits not
  // pushed yet (the designer saved, nobody pushed) - the repositories list and page say so. One
  // not cloned, or whose git does not answer, has none to say.
  static async withUnpushed(repositories) {
    return Promise.all((repositories || []).map(async (repo) => {
      if (!repo?.name || !Repo.isValidName(repo.name) || !fs.existsSync(Repo.checkoutOf(repo.name))) return { ...repo, unpushed: false }
      try {
        return { ...repo, unpushed: await Repo.hasChanges(repo.name) }
      } catch (e) {
        logger.debug(`Cannot tell whether '${repo.name}' has changes to push: ${e.message}`)
        return { ...repo, unpushed: false }
      }
    }))
  }

  // true when the working tree has uncommitted or unpushed changes ; used to
  // skip background pulls that would otherwise fail noisily while the designer
  // is mid-edit (issue #414)
  static async hasLocalChanges(name) {
    return Repo.hasChanges(name)
  }

  // claim a tracked repository for a local working-tree write (a designer Save
  // writes form files directly into the tree) : this serializes the save against
  // pull/sync/clone/reset, which all use the same status='running' lock, so a
  // git checkout can never race an fs.writeFileSync on the same files. Returns
  // the PRIOR status to restore on release (a save is not a git op, so it must
  // not leave a fake 'success'/'failed') ; returns undefined when the repo is
  // not tracked (nothing to claim) ; throws when the repo is busy. (issue #414)
  static async claimForWrite(name) {
    const rows = await mysql.do("SELECT name, status, enabled FROM AnsibleForms.`repositories` WHERE name = ?", [name])
    if (!rows.length) return undefined // not a tracked repo (e.g. the staging folder) : skip
    // a repository turned off is not written to : the Designer's save, an object's, refused
    assertEnabled("repository", rows[0])
    const claim = await Repository.claim(name)
    if (!claim.affectedRows) {
      throw new Error(`Repository '${name}' is busy (a pull or sync is running), try again`)
    }
    // never carry 'running' forward as the prior status : the SELECT and the
    // claim are separate statements, so the SELECT could briefly catch another
    // op's claim that was released before ours succeeded ; restoring 'running'
    // would wedge the repo. Fall back to null (cleared) in that case.
    const prior = rows[0].status
    return (prior && prior !== 'running') ? prior : null
  }

  // release a write claim taken by claimForWrite, restoring the prior status ;
  // guarded on status='running' so it only ever clears OUR own claim and never
  // overwrites a status another operation legitimately set afterwards
  static async releaseWrite(name, priorStatus) {
    await Repository.writeState("update AnsibleForms.`repositories` set status = ?, claim_node = NULL where name = ? and status = 'running' and (claim_node = ? or claim_node IS NULL)", [priorStatus ?? null, name, nodeId], { name })
  }

  /**
   * The atomic claim every git operation and designer save takes (status<>'running' -> 'running'),
   * naming the node that holds it and since when : a claim whose node went away is released by
   * the worker (releaseStaleClaims) instead of wedging the repository until somebody notices.
   *
   * `status` stays the one lock of the repository (one git operation at a time, on every node).
   * What runs under it is said apart : a pull (or clone, reset) sets pull_status 'running', a
   * push push_status 'running', in the same statement, so the Pull and the Push badges each
   * read their own operation. The other one keeps how it last ended : a push no longer reads as
   * a pull running, nor a pull as a push. A save or a rename names neither, both stay as they are.
   *
   * Args:
   *   name (string): the repository.
   *   op (string): what takes the claim, "pull" or "push" ; anything else (a save, a rename,
   *     a delete) sets neither pull_status nor push_status.
   *
   * Returns:
   *   Promise<object>: the update's result ; affectedRows 0 when the repository is unknown or
   *   already claimed.
   */
  static async claim(name, op = undefined) {
    // a pull (a clone, a reset) or a push of a repository turned off is refused, saying so ; a
    // save, a rename or a delete claims without an operation and goes on
    if (op === "pull" || op === "push") await Repository.assertEnabled(name)
    // the operation's own status column, set with the lock or not at all
    const opStatus = { pull: ", pull_status = 'running'", push: ", push_status = 'running'" }[op] || ""
    return Repository.writeState(
      "update AnsibleForms.`repositories` set status = 'running'" + opStatus + ", claim_node = ?, claim_since = NOW() where name = ? and COALESCE(status,'') <> 'running'",
      [nodeId, name], { name })
  }

  // Release the claims nobody will release any more, marking those repositories 'failed', and
  // the pull or the push that held it (pull_status, push_status 'running') failed with them, so no
  // badge stays on running for a node that will never end it :
  //   - the node holding it stopped answering (no heartbeat for NODE_DEAD_SECONDS)
  //   - it is older than CLAIM_MAX_HOURS : no git operation takes that long
  //   - atStart (the worker's start) : its own from before this process started (a process
  //     that takes the lock later must not release the save or pull it is doing right now),
  //     and any without a node (taken before 7)
  // A claim an app node holds right now is left alone - the worker used to reset every claim
  // at its start, letting a second git process into a working tree an app node was writing.
  static async releaseStaleClaims({ atStart = false } = {}) {
    const stale = "r.status = 'running' and (" +
        "(r.claim_node IS NOT NULL and NOT EXISTS (SELECT 1 FROM AnsibleForms.`nodes` n WHERE n.id = r.claim_node AND n.last_seen > (NOW() - INTERVAL ? SECOND)))" +
        " or r.claim_since < (NOW() - INTERVAL ? HOUR)" +
        (atStart ? " or (r.claim_node = ? and r.claim_since < (NOW() - INTERVAL ? SECOND)) or r.claim_node IS NULL" : "") + ")"
    const params = atStart ? [NODE_DEAD_SECONDS, CLAIM_MAX_HOURS, nodeId, uptimeSeconds()] : [NODE_DEAD_SECONDS, CLAIM_MAX_HOURS]
    // the pulls and pushes that end with them, for the observability's history
    const ended = (await mysql.do("select r.name, r.push_status, r.claim_since from AnsibleForms.`repositories` r where (r.pull_status = 'running' or r.push_status = 'running') and " + stale, params)) || []
    const result = await Repository.writeState(
      "update AnsibleForms.`repositories` r set r.status = 'failed', " + releasedOperationsSql("r.") + "r.claim_node = NULL where " + stale, params)
    if (result.affectedRows) {
      for (const repo of ended) {
        await RepositoryOperation.record({ repository: repo.name, action: repo.push_status === "running" ? "push" : "pull", by: "unknown", startedAt: repo.claim_since ?? Date.now(), status: "failed", interrupted: true })
      }
    }
    return result.affectedRows || 0
  }

  // pull every forms repository, best effort (used when the designer lock is
  // acquired, so editing starts from the latest remote state)
  //
  // Args:
  //   user (string): who took it.
  static async pullFormsRepositories(user) {
    const repositories = await Repository.findFormsRepositories()
    for (const repo of repositories) {
      try {
        await Repository.pull(repo.name, { by: { user } })
      } catch (e) {
        logger.warning(`Failed to refresh forms repository '${repo.name}': ${e.message}`)
      }
    }
  }

  // resolve the forms folder of a single repository (the 'forms' subfolder if
  // it exists, otherwise the repository root)
  static formsFolderOf(name) {
    const repoDir = Repo.folderOf(name)
    const formsSub = path.join(repoDir, "forms")
    return fs.existsSync(formsSub) ? formsSub : repoDir
  }

  // move every staged new form into this repository's forms folder (issue #414) ;
  // staged forms are the new files the designer created that are not yet bound
  // to a repository. Returns the list of moved file names.
  //
  // The staging tree is walked recursively and every form keeps its RELATIVE path
  // in the repository ('team/deploy.yaml' lands in '<forms folder>/team/deploy.yaml') :
  // a designer save writes a form to its relative path, and only moving the top
  // level left nested new forms behind in staging forever.
  static flushStagingInto(name) {
    const stagingPath = appConfig.formsStagingPath
    // no staging folder configured, or none on disk : nothing staged
    if (!stagingPath || !fs.existsSync(stagingPath)) {
      return []
    }
    const moved = []
    const dest = Repository.formsFolderOf(name)
    for (const rel of stagedYamlFiles(stagingPath)) {
      const target = path.join(dest, rel)
      if (!isRepositoryFile(Repo.checkoutOf(name), target)) {
        // a link of the repository would take the form out of it ; left staged as well
        logger.warning(`Staged form '${rel}' would be written through a link that leads out of '${name}', leaving it staged`)
        continue
      }
      if (fs.existsSync(target)) {
        // refuse to clobber an existing form file ; leave it staged so the user can rename
        logger.warning(`Staged form '${rel}' collides with an existing file in '${name}', leaving it staged`)
        continue
      }
      // the parent folders of a nested form are created in the repository
      fse.ensureDirSync(path.dirname(target))
      fse.moveSync(path.join(stagingPath, rel), target)
      moved.push(rel)
    }
    // the subfolders the move emptied are removed, the staging root itself is kept
    removeEmptyFolders(stagingPath, true)
    if (moved.length) {
      logger.notice(`Assigned ${moved.length} new form(s) to repository '${name}': ${moved.join(", ")}`)
    }
    return moved
  }

  // commit & push the working tree of a forms repository (issue #414) ; the
  // designer saves into the tree, this publishes those saves to the remote.
  // New forms staged in the designer are assigned to this repository first.
  // The designer's playbooks are pushed the same way, from their repository
  // (use_for_playbooks), with their own message ; its vars files from the forms repository.
  static async sync(name, triggeredBy, message = undefined) {
    var output, status, head, syncRepo = null
    // atomic check-and-set : refuse concurrent syncs of the same repository
    // (eg the settings page button while a designer push is in flight) ; its Push reads running,
    // its Pull keeps how the last pull ended (pull_status, which a push never writes)
    const claimed = await Repository.claim(name, "push")
    if (!claimed.affectedRows) {
      throw new Error(`Repository '${name}' not found or already running, try again later`)
    }
    const startedAt = Date.now()
    try {
      syncRepo = await Repository.withCredential(await Repository.findByName(name))
      // a forms repo (read+write forms) or the config-origin repo (so config
      // edits can be committed even when config lives in a separate repo)
      if (!USAGE_FLAGS.some((flag) => !!Number(syncRepo[flag] ?? 0))) {
        throw new Error(`Repository '${name}' is used for nothing the app writes to (forms, config, playbooks, workflows, inventories, or objects such as schedules)`)
      }
      // its checkout : cloned when it is not there yet
      const repoDir = Repo.checkoutOf(name)
      let cloned = ""
      if (!fs.existsSync(repoDir)) {
        // first sync : clone it (an empty remote repository is fine), its objects read as every
        // clone into a missing tree reads them (objectsAfterFreshClone) before anything is
        // committed : a file deleted in git is never pushed back, the app's other objects go too
        cloned = await Repo.clone(syncRepo.uri, name, syncRepo.branch || undefined, Repository.gitAuth(syncRepo))
        Repo.assertFolder(name)
        cloned = `${cloned || ""}${await objectsAfterFreshClone(name, syncRepo, true)}`
      }
      // the folder it reads as its root, the only one its Push stages : there, or nothing is pushed
      Repo.assertFolder(name)
      // bind the new staged forms to this repository before committing (only a
      // forms repo receives staged forms ; a config-only repo just pushes config)
      if (syncRepo.use_for_forms) Repository.flushStagingInto(name)
      // a repository that only holds objects (schedules, credentials ...) says which in its commit
      const objects = objectTypesOf(syncRepo).map((key) => typeOf(key).label)
      const what = !syncRepo.use_for_forms && objects.length ? objects.join(", ").replace(/^./, (c) => c.toUpperCase()) : "Forms"
      output = (cloned ? `${cloned}\n` : "") + await Repo.sync(name, message || `${what} sync by ${triggeredBy || "AnsibleForms"}`, Repository.gitAuth(syncRepo), syncRepo.uri)
      // its rebase on the remote brings git's edits and deletes of its object files : read in
      // still under the claim, as a pull reads them - left unread, the next app edit would write a
      // file deleted in git back, and the next Push resurrect it (a fresh clone was read already)
      if (!cloned && objectTypesOf(syncRepo).length) output += await (await repoObjects()).afterGit(name, syncRepo)
      status = "success"
    } catch (e) {
      output = e.message
      status = "failed"
    }
    output = Repository.maskSecrets(output, syncRepo) // never expose git credentials
    // the push's own output, status and time ; the claim released with it, status given back the
    // last pull's (pull_status) : a push must not read as a failed or a fresh pull
    await Repository.writeState("update AnsibleForms.`repositories` set push_output = ?, push_status = ?, pushed_at = NOW(), status = pull_status where name = ?", [output, status, name], { name })
    await RepositoryOperation.record({ repository: name, action: "push", by: { user: triggeredBy }, startedAt, status, output })
    if (status == "success") {
      // Repo.info runs `git rev-parse --short HEAD`, which exits 128 on a repository
      // whose remote is EMPTY - a case this model explicitly supports (see
      // seedFormsRepo). The operation genuinely succeeded and its status is already
      // stored, so a missing head must not become a rejection that unwinds past it -
      // in the clone path that rejection has no caller at all, since create() runs it
      // in the background.
      try {
        head = await Repo.info(name)
        await Repository.writeState("update AnsibleForms.`repositories` set head = ? where name = ?", [head, name], { name })
      } catch (e) {
        logger.warning(`'${name}' succeeded but its HEAD could not be read (an empty repository has none): ${helpers.getError(e)}`)
      }
    } else {
      throw new Error(output)
    }
    return output
  }
}

export default Repository;
