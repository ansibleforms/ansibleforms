'use strict';
/******************************************************************/
/*                                                                */
/*  The earlier versions of a file the Designer opens : what its  */
/*  Restore lists and reads (the playbooks, the vars files, the   */
/*  inventories, the workflows, the runtime environments).        */
/*                                                                */
/*  In a repository : the file's git history (git log --follow,   */
/*  its renames followed), a version read from its commit (git    */
/*  show). In a local folder : a snapshot of the text a save      */
/*  replaces, kept in a hidden folder of the backups (beside the  */
/*  configuration's, FORMS_BACKUP_PATH), the latest ones only.    */
/*                                                                */
/*  git is always started with its arguments as a list           */
/*  (Repo.git) : a path or a commit id given by a request stays   */
/*  one argument, and a commit is read only when the file's own   */
/*  history lists it.                                             */
/*                                                                */
/******************************************************************/
import fs from "fs";
import path from "path";
import crypto from "crypto";
import appConfig from "../../config/app.config.js";
import Repo from "../models/repo.model.js";
import Errors from "./errors.js";
import logger from "./logger.js";
import { FILE_KINDS, MAX_FILE_BYTES, isTextBuffer } from "./projectFiles.js";

// ===========================================================================
// THE LIMITS
// ===========================================================================

// the most commits of a file's history listed
export const GIT_VERSIONS_LIMIT = 30;
// the most snapshots kept of a local file
export const SNAPSHOTS_KEPT = 10;
// the folder of the snapshots, in the backups folder (hidden : the configuration's restore never
// lists it, Form.backups)
export const SNAPSHOTS_FOLDER = ".file-snapshots";

// a commit id : a full sha-1 or sha-256, lower case hex (what the history lists)
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// a snapshot's id : its time (YYYYMMDDHHmmssSSS), with a count when two are taken the same moment
const SNAPSHOT_ID = /^[0-9]{17}(?:-[0-9]{1,3})?$/;
// the separators of a commit's line in the history (git log --format)
const RECORD = "\x1e";
const FIELD = "\x1f";

// ===========================================================================
// IN A REPOSITORY : ITS GIT HISTORY
// ===========================================================================

/**
 * Whether a text is a commit id as the history gives them.
 *
 * Args:
 *   id (any): the id given.
 *
 * Returns:
 *   boolean: true for a full hex commit id.
 */
export const isCommitId = (id) => typeof id === "string" && COMMIT_ID.test(id);

/**
 * A path as git writes it in its raw output, read back : a quoted one (a name with a tab, a quote
 * or a backslash) unquoted.
 *
 * Args:
 *   raw (string): the path as git writes it.
 *
 * Returns:
 *   string: the path.
 */
function unquoted(raw) {
  if (!raw.startsWith('"')) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw.slice(1, -1);
  }
}

/**
 * The history of a file : its commits, newest first, each with the file's path then (its renames
 * followed) and the blob it had.
 *
 * Args:
 *   directory (string): the folder the path is relative to (in a clone).
 *   rel (string): the file's path in that folder (checked by the caller).
 *   limit (number): the most commits listed.
 *
 * Returns:
 *   Promise<object[]>: { id, date (ISO), author, subject, path (from the repository's top), blob }.
 */
async function gitHistory(directory, rel, limit) {
  // step 1 : the commits that touched it, each with its raw change (the blob it left, its path)
  const out = await Repo.git(directory, [
    "-c",
    "core.quotePath=false",
    "--literal-pathspecs",
    "log",
    "--follow",
    `-n${Math.max(1, Math.min(limit, 200))}`,
    "--no-abbrev",
    "--raw",
    "--no-color",
    `--format=${RECORD}%H${FIELD}%aI${FIELD}%an${FIELD}%s`,
    "--",
    rel,
  ]);
  // step 2 : one record per commit : its line, then its raw lines (:old new oldblob newblob status\tpath)
  return out
    .toString("utf8")
    .split(RECORD)
    .filter((r) => r.trim())
    .map((record) => {
      const [head, ...rest] = record.split("\n");
      const [id, date, author, subject] = head.split(FIELD);
      const raw = rest.find((l) => l.startsWith(":"));
      let blob = "";
      let at = "";
      if (raw) {
        const [meta, ...paths] = raw.split("\t");
        blob = meta.split(" ")[3] || "";
        // a rename gives the old path, then the new one : the file is the new one then
        at = unquoted(paths[paths.length - 1] || "");
      }
      return { id, date, author, subject, path: at, blob };
    })
    .filter((c) => isCommitId(c.id));
}

/**
 * The blob a file's text has now (git hash-object) : what tells which commit has the text saved.
 *
 * Args:
 *   directory (string): the folder the path is relative to.
 *   rel (string): the file's path in it.
 *
 * Returns:
 *   Promise<string>: its blob id ('' when it cannot be told).
 */
async function blobNow(directory, rel) {
  try {
    return (await Repo.git(directory, ["--literal-pathspecs", "hash-object", "--", rel])).toString("utf8").trim();
  } catch (e) {
    logger.debug(`Cannot hash ${rel}: ${e.message}`);
    return "";
  }
}

/**
 * The versions of a file in a repository : its git history, newest first.
 *
 * Args:
 *   directory (string): the folder the path is relative to (in a clone).
 *   rel (string): the file's path in it (checked by the caller).
 *   limit (number): the most listed (GIT_VERSIONS_LIMIT).
 *
 * Returns:
 *   Promise<object[]>: { id (the commit), date, author, subject, current (its text is the one
 *     saved now) }.
 */
export async function gitVersions(directory, rel, limit = GIT_VERSIONS_LIMIT) {
  const [history, now] = await Promise.all([gitHistory(directory, rel, limit), blobNow(directory, rel)]);
  return history.map((c) => ({ id: c.id, date: c.date, author: c.author, subject: c.subject, current: !!now && c.blob === now }));
}

/**
 * One version of a file in a repository : its text in a commit of its history.
 *
 * Args:
 *   directory (string): the folder the path is relative to (in a clone).
 *   rel (string): the file's path in it (checked by the caller).
 *   id (string): the commit (one its history lists).
 *
 * Returns:
 *   Promise<string>: the file's text in that commit.
 *
 * Raises:
 *   BadRequestError: the id is no commit id, or the text is too big or not text.
 *   NotFoundError: the file's history has no such commit, or the file was not there in it.
 */
export async function gitVersion(directory, rel, id) {
  if (!isCommitId(id)) throw new Errors.BadRequestError("The version is not a commit id");
  // step 1 : the commit, among the file's history : its path then (a rename followed)
  const found = (await gitHistory(directory, rel, 200)).find((c) => c.id === id);
  if (!found || !found.path || /^0+$/.test(found.blob)) throw new Errors.NotFoundError(`'${rel}' has no version ${id.slice(0, 8)}`);
  // step 2 : its text then ; the path from the repository's top, as the history gives it
  // (a failure answered as no such version, outside the catch : the API's errors carry no cause)
  const buffer = await Repo.git(directory, ["show", "--no-color", `${id}:${found.path}`], { maxBytes: MAX_FILE_BYTES }).catch((e) => e);
  if (buffer instanceof Error) throw new Errors.NotFoundError(`'${rel}' has no version ${id.slice(0, 8)}: ${buffer.message}`);
  if (!isTextBuffer(buffer)) throw new Errors.BadRequestError(`Version ${id.slice(0, 8)} of '${rel}' is not a text file`);
  return buffer.toString("utf8");
}

// ===========================================================================
// IN A LOCAL FOLDER : THE SNAPSHOTS OF ITS SAVES
// ===========================================================================

// the kinds of files kept as snapshots without a section of files of their own : the categories'
// and the constants' files of the local forms folder, saved whole by the Designer (lib/keyedFiles.js)
export const SNAPSHOT_ONLY_KINDS = ["categories", "constants"];

/**
 * The folder of a local file's snapshots : one per kind and file, named by a hash of its path
 * (any path fits in one folder name).
 *
 * Args:
 *   kind (string): the kind of files (playbooks, vars, inventories, workflows, categories,
 *     constants).
 *   rel (string): the file's path, as the explorer shows it.
 *
 * Returns:
 *   string: the folder (absolute).
 */
export function snapshotFolder(kind, rel) {
  const hash = crypto.createHash("sha256").update(String(rel)).digest("hex");
  // the kind as the app names it : a request's value never makes the path itself ; the local
  // files of the categories and the constants (lib/keyedFiles.js) keep theirs too
  const known = [...FILE_KINDS, ...SNAPSHOT_ONLY_KINDS].find((k) => k === kind);
  if (!known) throw new Errors.BadRequestError(`Unknown kind of files '${kind}'`);
  return path.join(path.resolve(appConfig.formsBackupPath), SNAPSHOTS_FOLDER, known, hash);
}

/**
 * The time a snapshot is taken at, as its id : YYYYMMDDHHmmssSSS (UTC).
 *
 * Args:
 *   date (Date): the moment.
 *
 * Returns:
 *   string: the id.
 */
function stampOf(date) {
  return date.toISOString().replace(/[-:TZ.]/g, "").slice(0, 17);
}

/**
 * A snapshot's id read back as its moment.
 *
 * Args:
 *   id (string): the id (SNAPSHOT_ID).
 *
 * Returns:
 *   string: the moment, ISO (UTC).
 */
function dateOf(id) {
  const s = id.slice(0, 17);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}.${s.slice(14, 17)}Z`;
}

/**
 * The order of two snapshot ids : by their time, then their count.
 *
 * Args:
 *   a (string): one id.
 *   b (string): the other.
 *
 * Returns:
 *   number: below 0 when a was taken first, above 0 when b was, 0 for the same id.
 */
function compareIds(a, b) {
  const [sa, ca] = a.split("-");
  const [sb, cb] = b.split("-");
  return sa === sb ? Number(ca || 0) - Number(cb || 0) : sa < sb ? -1 : 1;
}

/**
 * The snapshots of a local file, newest first.
 *
 * Args:
 *   folder (string): its snapshots' folder.
 *
 * Returns:
 *   Promise<string[]>: their ids.
 */
async function snapshotIds(folder) {
  let names;
  try {
    names = await fs.promises.readdir(folder);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".snap") && SNAPSHOT_ID.test(n.slice(0, -5)))
    .map((n) => n.slice(0, -5))
    .sort((a, b) => compareIds(b, a));
}

/**
 * Keeps the text a save of a local file replaces, as a snapshot ; the oldest beyond SNAPSHOTS_KEPT
 * removed. Nothing kept when the text does not change. A snapshot that cannot be written is
 * logged, never stopping the save.
 *
 * Args:
 *   kind (string): the kind of files.
 *   rel (string): the file's path, as the explorer shows it.
 *   previous (string): the text the save replaces.
 *   next (string): the text saved.
 *
 * Returns:
 *   Promise<string|null>: the snapshot's id, or null when none was kept.
 */
export async function keepSnapshot(kind, rel, previous, next) {
  if (typeof previous !== "string" || previous === next || !appConfig.formsBackupPath) return null;
  try {
    const folder = snapshotFolder(kind, rel);
    // step 1 : its id, its time, always after the newest one's (a count added for the same moment,
    // or a clock set back) : the newest first stays the last taken
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
    const ids = await snapshotIds(folder);
    let id = stampOf(new Date());
    if (ids.length && compareIds(ids[0], id) >= 0) {
      const [stamp, count] = ids[0].split("-");
      id = `${stamp}-${Number(count || 0) + 1}`;
    }
    await fs.promises.writeFile(path.join(folder, `${id}.snap`), previous, { encoding: "utf8", mode: 0o600 });
    // step 2 : the latest ones kept
    for (const old of [id, ...ids].slice(SNAPSHOTS_KEPT)) {
      await fs.promises.rm(path.join(folder, `${old}.snap`), { force: true });
    }
    return id;
  } catch (e) {
    logger.warning(`Cannot keep a snapshot of ${kind} file ${rel}: ${e.message}`);
    return null;
  }
}

/**
 * The versions of a local file : its snapshots, newest first.
 *
 * Args:
 *   kind (string): the kind of files.
 *   rel (string): the file's path, as the explorer shows it.
 *   current (string): its text now (a snapshot with it is marked current).
 *
 * Returns:
 *   Promise<object[]>: { id, date, author (null), subject (''), current }.
 */
export async function snapshotVersions(kind, rel, current) {
  if (!appConfig.formsBackupPath) return [];
  const folder = snapshotFolder(kind, rel);
  const out = [];
  for (const id of await snapshotIds(folder)) {
    const text = await fs.promises.readFile(path.join(folder, `${id}.snap`), "utf8").catch(() => null);
    if (text === null) continue;
    out.push({ id, date: dateOf(id), author: null, subject: "", current: text === current });
  }
  return out;
}

/**
 * One snapshot of a local file.
 *
 * Args:
 *   kind (string): the kind of files.
 *   rel (string): the file's path, as the explorer shows it.
 *   id (string): the snapshot (one snapshotVersions lists).
 *
 * Returns:
 *   Promise<string>: its text.
 *
 * Raises:
 *   BadRequestError: the id is no snapshot id.
 *   NotFoundError: the file has no such snapshot.
 */
export async function snapshotVersion(kind, rel, id) {
  if (typeof id !== "string" || !SNAPSHOT_ID.test(id)) throw new Errors.BadRequestError("The version is not a snapshot id");
  const folder = snapshotFolder(kind, rel);
  // the snapshot as the folder lists it : the request's id never makes the path itself
  const listed = (await snapshotIds(folder)).find((x) => x === id);
  const text = listed ? await fs.promises.readFile(path.join(folder, `${listed}.snap`), "utf8").catch(() => null) : null;
  if (text === null) throw new Errors.NotFoundError(`'${rel}' has no snapshot ${id}`);
  return text;
}
