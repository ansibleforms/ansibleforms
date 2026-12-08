"use strict";
/******************************************************************/
/*                                                                */
/*  The Designer's files in the database (content_files).        */
/*                                                                */
/*  Forms, categories, constants, roles, vars files, inventories, */
/*  workflows and runtime environments live here, byte for byte : */
/*  comments, order and layout kept, as the Designer shows them.  */
/*  Playbooks stay files (a repository's checkout, ANSIBLE_PATH). */
/*                                                                */
/*  A file belongs to a root :                                    */
/*    - a repository's ({ repository: name }) : one row per file  */
/*      of its folder, whatever usages read it - a repository     */
/*      used for forms, inventories and workflows reads its whole */
/*      root, and each usage picks its files by its own test, so  */
/*      no file is ever kept twice. A pull imports them           */
/*      (lib/repoContent.js) ; a save renders the file into the   */
/*      working tree, so Push commits it.                         */
/*    - a local one ({ kind }) : a section's files held by no     */
/*      repository, kept here only, each with its last versions   */
/*      (content_file_versions).                                  */
/*                                                                */
/*  Every write is a compare-and-set on the file's sha256 : a     */
/*  save over a file changed meanwhile is refused, on any node.   */
/*  Each root has a version (cache_epochs, 'content:<root>'),     */
/*  bumped in the write's own transaction : a reader asks it with */
/*  one query and re-reads only when it moved, so a save shows at */
/*  once on every node.                                           */
/*                                                                */
/******************************************************************/
import crypto from "crypto";
import mysql from "../models/db.model.js";
import Errors from "./errors.js";

// ─── limits ──────────────────────────────────────────────────────────────────

// the largest file kept : the Designer's own cap (lib/projectFiles.js MAX_FILE_BYTES), well under
// MariaDB's default max_allowed_packet (16 MB), so a dump and its restore never trip over a row
export const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

// the longest path kept (the column's size, lib/projectFiles.js safeRelativePath's own limit)
export const MAX_PATH = 512;

// the sections a local file may belong to ; a repository's file has none (kind '')
export const LOCAL_KINDS = [
  "forms",
  "categories",
  "constants",
  "roles",
  "vars",
  "inventories",
  "workflows",
];

// how many earlier versions of a local file are kept
export const KEPT_VERSIONS = 10;

// the permission bits of a file saved without any (rw-r--r--)
const DEFAULT_MODE = 0o644;

// the table, fully named as every model names its tables
const FILES = "AnsibleForms.`content_files`";
const VERSIONS = "AnsibleForms.`content_file_versions`";
const EPOCHS = "AnsibleForms.`cache_epochs`";

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * The sha256 of a text or a buffer, in hex.
 *
 * Args:
 *   data (string|Buffer): what to hash.
 *
 * Returns:
 *   string: the hex digest.
 */
export function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * A root, checked and made whole : a repository's ({ repository, kind: '' }) or a local
 * section's ({ repository: '', kind }).
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   object: { repository, kind }, both strings.
 *
 * Raises:
 *   Errors.BadRequestError: neither or both are given, or the kind is unknown.
 */
export function rootOf(root) {
  const repository = String(root?.repository || "");
  const kind = String(root?.kind || "");
  if (repository && kind)
    throw new Errors.BadRequestError(
      "A file belongs to a repository or to a local section, not both",
    );
  if (!repository && !LOCAL_KINDS.includes(kind))
    throw new Errors.BadRequestError(`Unknown local section '${kind}'`);
  return { repository, kind };
}

/**
 * The name of a root's version in cache_epochs.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   string: 'content:repo:<name>' or 'content:local:<kind>'.
 */
export function epochOf(root) {
  const r = rootOf(root);
  return r.repository
    ? `content:repo:${r.repository}`
    : `content:local:${r.kind}`;
}

/**
 * A path, checked : relative, '/'-separated, no empty, '.' or '..' segment, no NUL, not too long.
 *
 * Args:
 *   p (string): the path.
 *
 * Returns:
 *   string: the path as given (no leading './').
 *
 * Raises:
 *   Errors.BadRequestError: the path is not one a file may have.
 */
export function checkPath(p) {
  const value = String(p ?? "").replace(/^\.\//, "");
  const bad =
    !value ||
    value.length > MAX_PATH ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.startsWith("/") ||
    value.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
  if (bad)
    throw new Errors.BadRequestError(
      `'${String(p ?? "").slice(0, 80)}' is not a valid file path`,
    );
  return value;
}

/**
 * A file's content as a buffer, checked against the size limit.
 *
 * Args:
 *   content (string|Buffer): the file.
 *   p (string): its path, named in the error.
 *
 * Returns:
 *   Buffer: the content.
 *
 * Raises:
 *   Errors.BadRequestError: it is larger than MAX_CONTENT_BYTES.
 */
function bufferOf(content, p) {
  const buf = Buffer.isBuffer(content)
    ? content
    : Buffer.from(String(content ?? ""), "utf8");
  if (buf.length > MAX_CONTENT_BYTES) {
    throw new Errors.BadRequestError(
      `'${p}' is larger than ${MAX_CONTENT_BYTES / 1024 / 1024} MB`,
    );
  }
  return buf;
}

/**
 * Bumps a root's version inside a transaction, as lib/epochs.js bump does (never backwards).
 *
 * Args:
 *   tx (function): the transaction's do(query, vars).
 *   root (object): the root that changed.
 */
async function bumpIn(tx, root) {
  await tx(
    `INSERT INTO ${EPOCHS} (name, version) VALUES (?, ROUND(UNIX_TIMESTAMP(NOW(3)) * 1000)) ` +
      "ON DUPLICATE KEY UPDATE version = GREATEST(version + 1, ROUND(UNIX_TIMESTAMP(NOW(3)) * 1000))",
    [epochOf(root)],
  );
}

/**
 * A row as the store hands it out.
 *
 * Args:
 *   row (object): the database row.
 *   withContent (boolean): include the content.
 *
 * Returns:
 *   object: { id, repository, kind, path, sha256, size, mode, modifiedAt, modifiedBy[, content] }.
 */
function fileOf(row, withContent) {
  const out = {
    id: row.id,
    repository: row.repository || "",
    kind: row.kind || "",
    path: row.path,
    sha256: row.sha256,
    size: Number(row.size) || 0,
    mode: Number(row.mode) || DEFAULT_MODE,
    modifiedAt: row.modified_at,
    modifiedBy: row.modified_by ?? null,
  };
  if (withContent)
    out.content = Buffer.isBuffer(row.content)
      ? row.content
      : Buffer.from(row.content ?? "");
  return out;
}

// ─── reads ───────────────────────────────────────────────────────────────────

/**
 * A root's version : moves on every write, import or restore of its files.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   Promise<number>: the version, 0 while nothing was ever written.
 */
export async function version(root) {
  const rows = await mysql.do(`SELECT version FROM ${EPOCHS} WHERE name = ?`, [
    epochOf(root),
  ]);
  return Number(rows?.[0]?.version) || 0;
}

/**
 * A root's files, without their content, sorted by path.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   opts (object): { prefix } - only the paths under this folder ('inv1/').
 *
 * Returns:
 *   Promise<object[]>: the files.
 */
export async function list(root, opts = {}) {
  const r = rootOf(root);
  const rows = await mysql.do(
    `SELECT id, repository, kind, path, sha256, size, mode, modified_at, modified_by FROM ${FILES} WHERE repository = ? AND kind = ? ORDER BY path`,
    [r.repository, r.kind],
  );
  const prefix = opts.prefix
    ? `${String(opts.prefix).replace(/\/+$/, "")}/`
    : "";
  return (rows || [])
    .filter((row) => !prefix || row.path.startsWith(prefix))
    .map((row) => fileOf(row, false));
}

/**
 * A root's files with their content, sorted by path.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   opts (object): { prefix } - only the paths under this folder.
 *
 * Returns:
 *   Promise<object[]>: the files, each with its content (a Buffer).
 */
export async function readAll(root, opts = {}) {
  const r = rootOf(root);
  const rows = await mysql.do(
    `SELECT id, repository, kind, path, content, sha256, size, mode, modified_at, modified_by FROM ${FILES} WHERE repository = ? AND kind = ? ORDER BY path`,
    [r.repository, r.kind],
  );
  const prefix = opts.prefix
    ? `${String(opts.prefix).replace(/\/+$/, "")}/`
    : "";
  return (rows || [])
    .filter((row) => !prefix || row.path.startsWith(prefix))
    .map((row) => fileOf(row, true));
}

/**
 * One file with its content.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   p (string): its path.
 *
 * Returns:
 *   Promise<object|null>: the file, or null when there is none.
 */
export async function read(root, p) {
  const r = rootOf(root);
  const value = checkPath(p);
  const rows = await mysql.do(
    `SELECT id, repository, kind, path, content, sha256, size, mode, modified_at, modified_by FROM ${FILES} WHERE repository = ? AND kind = ? AND path_key = ?`,
    [r.repository, r.kind, sha256(value)],
  );
  return rows?.length ? fileOf(rows[0], true) : null;
}

/**
 * A file's text (utf8), or null when there is none.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   p (string): its path.
 *
 * Returns:
 *   Promise<string|null>: the text.
 */
export async function readText(root, p) {
  const file = await read(root, p);
  return file ? file.content.toString("utf8") : null;
}

/**
 * The hash of a tree : every file's path, sha256 and mode, sorted - the same files give the same
 * hash on every node, so a job's bundle is packed once (lib/jobFiles.js).
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   opts (object): { prefix } - only the paths under this folder.
 *
 * Returns:
 *   Promise<string>: the hex digest ('' hashed when the tree is empty).
 */
export async function treeHash(root, opts = {}) {
  const files = await list(root, opts);
  return sha256(
    files
      .map((f) => `${f.path}\t${f.sha256}\t${f.mode.toString(8)}`)
      .join("\n"),
  );
}

// ─── writes ──────────────────────────────────────────────────────────────────

/**
 * Writes a file : creates it, or replaces it when it still is what the caller read.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   p (string): its path.
 *   content (string|Buffer): the new content.
 *   opts (object):
 *     baseHash (string|null|undefined): the sha256 the caller read - null when it read no file
 *       (the file must not exist), undefined to write whatever is there (imports, moves).
 *     user (string): who saves, kept on the row and on a local file's version.
 *     mode (number): the permission bits ; the row's own are kept when not given.
 *     tx (function): a transaction to write in (the caller's) instead of one of its own.
 *
 * Returns:
 *   Promise<object>: { path, sha256, changed } - changed false when the content was the same.
 *
 * Raises:
 *   Errors.ConflictError: the file changed since the caller read it (or exists, when baseHash
 *     is null).
 *   Errors.BadRequestError: a bad root, path or size.
 */
export async function write(root, p, content, opts = {}) {
  const r = rootOf(root);
  const value = checkPath(p);
  const buf = bufferOf(content, value);
  const hash = sha256(buf);
  const run = async (tx) => {
    const rows = await tx(
      `SELECT id, content, sha256, mode FROM ${FILES} WHERE repository = ? AND kind = ? AND path_key = ? FOR UPDATE`,
      [r.repository, r.kind, sha256(value)],
    );
    const current = rows?.[0] || null;
    if (
      opts.baseHash !== undefined &&
      (current?.sha256 ?? null) !== opts.baseHash
    ) {
      throw new Errors.ConflictError(
        `'${value}' changed since it was read: reload it, then save again`,
      );
    }
    const mode = Number.isInteger(opts.mode)
      ? opts.mode
      : Number(current?.mode) || DEFAULT_MODE;
    if (current && current.sha256 === hash && Number(current.mode) === mode)
      return { path: value, sha256: hash, changed: false };
    if (current) {
      // a local file keeps what it was before, its last KEPT_VERSIONS only
      if (!r.repository) {
        await tx(
          `INSERT INTO ${VERSIONS} (file_id, content, sha256, saved_by) VALUES (?, ?, ?, ?)`,
          [current.id, current.content, current.sha256, opts.user ?? null],
        );
        await tx(
          `DELETE FROM ${VERSIONS} WHERE file_id = ? AND id NOT IN (SELECT id FROM (SELECT id FROM ${VERSIONS} WHERE file_id = ? ORDER BY saved_at DESC, id DESC LIMIT ${KEPT_VERSIONS}) kept)`,
          [current.id, current.id],
        );
      }
      await tx(
        `UPDATE ${FILES} SET content = ?, sha256 = ?, size = ?, mode = ?, modified_at = NOW(3), modified_by = ? WHERE id = ?`,
        [buf, hash, buf.length, mode, opts.user ?? null, current.id],
      );
    } else {
      await tx(
        `INSERT INTO ${FILES} (repository, kind, path, path_key, content, sha256, size, mode, modified_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.repository,
          r.kind,
          value,
          sha256(value),
          buf,
          hash,
          buf.length,
          mode,
          opts.user ?? null,
        ],
      );
    }
    await bumpIn(tx, r);
    return { path: value, sha256: hash, changed: true };
  };
  return opts.tx ? run(opts.tx) : mysql.transaction(run);
}

/**
 * Removes a file, when it still is what the caller read.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   p (string): its path.
 *   opts (object): { baseHash, tx } as write's.
 *
 * Returns:
 *   Promise<boolean>: true when a file was removed.
 *
 * Raises:
 *   Errors.ConflictError: the file changed since the caller read it.
 */
export async function remove(root, p, opts = {}) {
  const r = rootOf(root);
  const value = checkPath(p);
  const run = async (tx) => {
    const rows = await tx(
      `SELECT id, sha256 FROM ${FILES} WHERE repository = ? AND kind = ? AND path_key = ? FOR UPDATE`,
      [r.repository, r.kind, sha256(value)],
    );
    const current = rows?.[0] || null;
    if (
      opts.baseHash !== undefined &&
      (current?.sha256 ?? null) !== opts.baseHash
    ) {
      throw new Errors.ConflictError(
        `'${value}' changed since it was read: reload it, then delete it again`,
      );
    }
    if (!current) return false;
    await tx(`DELETE FROM ${FILES} WHERE id = ?`, [current.id]);
    await bumpIn(tx, r);
    return true;
  };
  return opts.tx ? run(opts.tx) : mysql.transaction(run);
}

/**
 * Moves files from one root to another (local content into a repository), or renames one within
 * a root : each keeps its content, mode and versions.
 *
 * Args:
 *   from (object): the root they are in.
 *   to (object): the root they go to (the same root to rename).
 *   moves (object[]): [{ from: path, to: path }].
 *   opts (object): { user, tx }.
 *
 * Returns:
 *   Promise<number>: how many files moved.
 *
 * Raises:
 *   Errors.ConflictError: a target path is taken, or a file is gone.
 */
export async function move(from, to, moves, opts = {}) {
  const a = rootOf(from);
  const b = rootOf(to);
  const run = async (tx) => {
    let moved = 0;
    for (const m of moves || []) {
      const src = checkPath(m.from);
      const dst = checkPath(m.to);
      const taken = await tx(
        `SELECT id FROM ${FILES} WHERE repository = ? AND kind = ? AND path_key = ?`,
        [b.repository, b.kind, sha256(dst)],
      );
      if (taken?.length)
        throw new Errors.ConflictError(`'${dst}' already exists`);
      const res = await tx(
        `UPDATE ${FILES} SET repository = ?, kind = ?, path = ?, path_key = ?, modified_at = NOW(3), modified_by = ? WHERE repository = ? AND kind = ? AND path_key = ?`,
        [
          b.repository,
          b.kind,
          dst,
          sha256(dst),
          opts.user ?? null,
          a.repository,
          a.kind,
          sha256(src),
        ],
      );
      if (!res?.affectedRows)
        throw new Errors.ConflictError(`'${src}' is gone`);
      moved++;
    }
    if (moved) {
      await bumpIn(tx, a);
      if (epochOf(a) !== epochOf(b)) await bumpIn(tx, b);
    }
    return moved;
  };
  return opts.tx ? run(opts.tx) : mysql.transaction(run);
}

/**
 * Makes a root hold exactly the given files : adds the new ones, rewrites the changed ones, removes
 * the ones not given - a repository's import after a pull, a restore of local content.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *   files (object[]): [{ path, content (Buffer|string), mode }].
 *   opts (object): { user, keepVersions } - keepVersions: a local file rewritten keeps its earlier
 *     content as a version (a restore), as a save does.
 *
 * Returns:
 *   Promise<object>: { added, changed, removed } - the paths of each.
 */
export async function replaceAll(root, files, opts = {}) {
  const r = rootOf(root);
  const wanted = new Map();
  for (const f of files || []) {
    const p = checkPath(f.path);
    const buf = bufferOf(f.content, p);
    wanted.set(p, {
      buf,
      hash: sha256(buf),
      mode: Number.isInteger(f.mode) ? f.mode : DEFAULT_MODE,
    });
  }
  return mysql.transaction(async (tx) => {
    const rows = await tx(
      `SELECT id, path, content, sha256, mode FROM ${FILES} WHERE repository = ? AND kind = ? FOR UPDATE`,
      [r.repository, r.kind],
    );
    const out = { added: [], changed: [], removed: [] };
    const have = new Map((rows || []).map((row) => [row.path, row]));
    for (const [p, row] of have) {
      if (wanted.has(p)) continue;
      await tx(`DELETE FROM ${FILES} WHERE id = ?`, [row.id]);
      out.removed.push(p);
    }
    for (const [p, f] of wanted) {
      const row = have.get(p);
      if (row && row.sha256 === f.hash && Number(row.mode) === f.mode) continue;
      if (row) {
        if (!r.repository && opts.keepVersions) {
          await tx(
            `INSERT INTO ${VERSIONS} (file_id, content, sha256, saved_by) VALUES (?, ?, ?, ?)`,
            [row.id, row.content, row.sha256, opts.user ?? null],
          );
        }
        await tx(
          `UPDATE ${FILES} SET content = ?, sha256 = ?, size = ?, mode = ?, modified_at = NOW(3), modified_by = ? WHERE id = ?`,
          [f.buf, f.hash, f.buf.length, f.mode, opts.user ?? null, row.id],
        );
        out.changed.push(p);
      } else {
        await tx(
          `INSERT INTO ${FILES} (repository, kind, path, path_key, content, sha256, size, mode, modified_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            r.repository,
            r.kind,
            p,
            sha256(p),
            f.buf,
            f.hash,
            f.buf.length,
            f.mode,
            opts.user ?? null,
          ],
        );
        out.added.push(p);
      }
    }
    if (out.added.length || out.changed.length || out.removed.length)
      await bumpIn(tx, r);
    return out;
  });
}

// ─── repositories ────────────────────────────────────────────────────────────

/**
 * A repository renamed : its files follow it.
 *
 * Args:
 *   from (string): its old name.
 *   to (string): its new name.
 *
 * Returns:
 *   Promise<number>: how many files moved.
 */
export async function renameRepository(from, to) {
  if (!from || !to || from === to) return 0;
  return mysql.transaction(async (tx) => {
    const res = await tx(
      `UPDATE ${FILES} SET repository = ? WHERE repository = ? AND kind = ''`,
      [to, from],
    );
    await bumpIn(tx, { repository: from });
    await bumpIn(tx, { repository: to });
    return res?.affectedRows || 0;
  });
}

/**
 * A repository deleted : its files go with it.
 *
 * Args:
 *   name (string): the repository.
 *
 * Returns:
 *   Promise<number>: how many files were removed.
 */
export async function removeRepository(name) {
  if (!name) return 0;
  return mysql.transaction(async (tx) => {
    const res = await tx(
      `DELETE FROM ${FILES} WHERE repository = ? AND kind = ''`,
      [name],
    );
    await bumpIn(tx, { repository: name });
    return res?.affectedRows || 0;
  });
}

// ─── versions ────────────────────────────────────────────────────────────────

/**
 * A local file's earlier versions, newest first, without their content.
 *
 * Args:
 *   root (object): { kind } - a local section.
 *   p (string): the file's path.
 *
 * Returns:
 *   Promise<object[]>: [{ id, sha256, savedAt, savedBy }].
 */
export async function versions(root, p) {
  const r = rootOf(root);
  if (r.repository) return [];
  const value = checkPath(p);
  const rows = await mysql.do(
    `SELECT v.id, v.sha256, v.saved_at, v.saved_by FROM ${VERSIONS} v JOIN ${FILES} f ON f.id = v.file_id WHERE f.repository = '' AND f.kind = ? AND f.path_key = ? ORDER BY v.saved_at DESC, v.id DESC`,
    [r.kind, sha256(value)],
  );
  return (rows || []).map((v) => ({
    id: v.id,
    sha256: v.sha256,
    savedAt: v.saved_at,
    savedBy: v.saved_by ?? null,
  }));
}

/**
 * One earlier version of a local file, with its content.
 *
 * Args:
 *   root (object): { kind } - a local section.
 *   p (string): the file's path.
 *   id (number): the version.
 *
 * Returns:
 *   Promise<object|null>: { id, sha256, savedAt, savedBy, content }, or null.
 */
export async function versionOf(root, p, id) {
  const r = rootOf(root);
  if (r.repository) return null;
  const value = checkPath(p);
  const rows = await mysql.do(
    `SELECT v.id, v.sha256, v.saved_at, v.saved_by, v.content FROM ${VERSIONS} v JOIN ${FILES} f ON f.id = v.file_id WHERE f.repository = '' AND f.kind = ? AND f.path_key = ? AND v.id = ?`,
    [r.kind, sha256(value), Number(id)],
  );
  const v = rows?.[0];
  if (!v) return null;
  return {
    id: v.id,
    sha256: v.sha256,
    savedAt: v.saved_at,
    savedBy: v.saved_by ?? null,
    content: Buffer.isBuffer(v.content)
      ? v.content
      : Buffer.from(v.content ?? ""),
  };
}

export default {
  MAX_CONTENT_BYTES,
  MAX_PATH,
  LOCAL_KINDS,
  KEPT_VERSIONS,
  sha256,
  rootOf,
  epochOf,
  checkPath,
  version,
  list,
  readAll,
  read,
  readText,
  treeHash,
  write,
  remove,
  move,
  replaceAll,
  renameRepository,
  removeRepository,
  versions,
  versionOf,
};
