'use strict';
/******************************************************************/
/*                                                                */
/*  The Designer's files of the database as a small file system,  */
/*  for the code that reads and edits them as files (the config   */
/*  keys, lib/configKeys.js) :                                    */
/*                                                                */
/*    - a root has a path of its own that is no folder on disk :  */
/*      /@content/repo/<name> for a repository's files,           */
/*      /@content/local/<kind> for a local section's ;            */
/*    - a snapshot loads the files of the roots asked, once, and  */
/*      answers exists / read / list at once (no disk, no query); */
/*    - its writes and removes are kept in it, then saved         */
/*      together (save) : each a compare-and-set on the file as   */
/*      the snapshot read it, so a save over a file changed       */
/*      meanwhile is refused (lib/contentStore.js) ; a            */
/*      repository's file is also written into its working tree,  */
/*      so Push commits it.                                       */
/*                                                                */
/******************************************************************/
import fs from 'fs';
import path from 'path';
import contentStore from './contentStore.js';
import { stripTrailingSlashes } from './url.js';
import Repo from '../models/repo.model.js';

// ─── roots ───────────────────────────────────────────────────────────────────

// the paths of the roots : absolute, so path.join and path.dirname treat them as any folder's
export const CONTENT_ROOT = '/@content';
const REPO = `${CONTENT_ROOT}/repo/`;
const LOCAL = `${CONTENT_ROOT}/local/`;

/**
 * The path of a root.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   string: /@content/repo/<name> or /@content/local/<kind>.
 */
export function rootPath(root) {
  const r = contentStore.rootOf(root);
  return r.repository ? `${REPO}${r.repository}` : `${LOCAL}${r.kind}`;
}

/**
 * The root and the relative path of a path under a root.
 *
 * Args:
 *   p (string): the path (/@content/repo/forms/roles.yaml).
 *
 * Returns:
 *   object|null: { root: { repository } | { kind }, rel }, or null for a path under no root.
 */
export function splitPath(p) {
  const value = String(p ?? '');
  const base = value.startsWith(REPO) ? REPO : value.startsWith(LOCAL) ? LOCAL : null;
  if (!base) return null;
  const rest = value.slice(base.length);
  const slash = rest.indexOf('/');
  const name = slash < 0 ? rest : rest.slice(0, slash);
  const rel = slash < 0 ? '' : rest.slice(slash + 1);
  if (!name) return null;
  return { root: base === REPO ? { repository: name } : { kind: name }, rel };
}

/**
 * Whether a path is one of the database's files.
 *
 * Args:
 *   p (string): the path.
 *
 * Returns:
 *   boolean: true under /@content/.
 */
export const isContentPath = (p) => String(p ?? '').startsWith(`${CONTENT_ROOT}/`);

// ─── the snapshot ────────────────────────────────────────────────────────────

/**
 * The files of some roots, loaded once : read at once, edited in memory, saved together.
 */
export class ContentSnapshot {
  constructor() {
    // path -> { text, sha256 } as loaded ; edits -> { text } or null (removed)
    this.loaded = new Map();
    this.edits = new Map();
    this.roots = new Set();
  }

  /**
   * Loads the files of roots not loaded yet.
   *
   * Args:
   *   roots (object[]): [{ repository } | { kind }].
   *
   * Returns:
   *   Promise<ContentSnapshot>: itself.
   */
  async load(roots) {
    for (const root of roots) {
      const base = rootPath(root);
      if (this.roots.has(base)) continue;
      this.roots.add(base);
      for (const f of await contentStore.readAll(root)) {
        this.loaded.set(`${base}/${f.path}`, { text: f.content.toString('utf8'), sha256: f.sha256 });
      }
    }
    return this;
  }

  /**
   * Whether a file is there (as edited).
   *
   * Args:
   *   p (string): its path.
   *
   * Returns:
   *   boolean: true when it is.
   */
  exists(p) {
    if (this.edits.has(p)) return this.edits.get(p) !== null;
    if (this.loaded.has(p)) return true;
    // a folder : any file under it
    const dir = `${stripTrailingSlashes(p)}/`;
    return this.paths().some((f) => f.startsWith(dir));
  }

  /**
   * A file's text (as edited).
   *
   * Args:
   *   p (string): its path.
   *
   * Returns:
   *   string: the text.
   *
   * Raises:
   *   Error: ENOENT, as fs.readFileSync, when it is not there.
   */
  read(p) {
    const edit = this.edits.get(p);
    if (edit !== undefined) {
      if (edit === null) throw Object.assign(new Error(`ENOENT: no such file '${p}'`), { code: 'ENOENT' });
      return edit.text;
    }
    const f = this.loaded.get(p);
    if (!f) throw Object.assign(new Error(`ENOENT: no such file '${p}'`), { code: 'ENOENT' });
    return f.text;
  }

  /**
   * Every file's path (as edited), sorted.
   *
   * Returns:
   *   string[]: the paths.
   */
  paths() {
    const all = new Set([...this.loaded.keys(), ...this.edits.keys()]);
    return [...all].filter((p) => this.edits.get(p) !== null).sort();
  }

  /**
   * The files under a root, relative to it, with their text (as edited).
   *
   * Args:
   *   base (string): the root's path.
   *
   * Returns:
   *   object[]: [{ file, text }], sorted.
   */
  filesUnder(base) {
    const prefix = `${String(base).replace(/\/+$/, '')}/`;
    return this.paths()
      .filter((p) => p.startsWith(prefix))
      .map((p) => ({ file: p.slice(prefix.length), text: this.read(p) }));
  }

  /**
   * Writes a file, kept until save.
   *
   * Args:
   *   p (string): its path.
   *   text (string): its text.
   */
  write(p, text) {
    this.edits.set(p, { text: String(text) });
  }

  /**
   * Removes a file, kept until save.
   *
   * Args:
   *   p (string): its path.
   */
  remove(p) {
    this.edits.set(p, null);
  }

  /**
   * Whether anything was edited.
   *
   * Returns:
   *   boolean: true when a write or a remove is waiting for save.
   */
  get changed() {
    return [...this.edits.keys()].some((p) => this.edits.get(p)?.text !== this.loaded.get(p)?.text);
  }

  /**
   * Saves the edits : each file a compare-and-set on the file as loaded, a repository's also
   * written into its working tree (the caller holds the repository's claim). Saved edits are then
   * what the snapshot holds as loaded.
   *
   * Args:
   *   opts (object): { user } - who saves.
   *
   * Returns:
   *   Promise<string[]>: the repositories whose files changed.
   *
   * Raises:
   *   Errors.ConflictError: a file changed since it was loaded.
   */
  async save(opts = {}) {
    const repositories = new Set();
    for (const [p, edit] of this.edits) {
      const where = splitPath(p);
      if (!where || !where.rel) continue;
      const before = this.loaded.get(p);
      if (edit === null ? !before : before?.text === edit.text) continue;
      const baseHash = before ? before.sha256 : null;
      if (edit === null) {
        await contentStore.remove(where.root, where.rel, { baseHash });
        this.loaded.delete(p);
      } else {
        const out = await contentStore.write(where.root, where.rel, edit.text, { baseHash, user: opts.user });
        this.loaded.set(p, { text: edit.text, sha256: out.sha256 });
      }
      if (where.root.repository) {
        renderToTree(where.root.repository, where.rel, edit === null ? null : edit.text);
        repositories.add(where.root.repository);
      }
    }
    this.edits.clear();
    return [...repositories].sort();
  }
}

/**
 * A file of a root, by its path relative to the root : checked to stay in it, none of its parts
 * hidden (.git, .env), and a YAML file when asked.
 *
 * Args:
 *   root (string): the root's path (rootPath).
 *   rel (string): the file, relative to it.
 *   opts (object): { yaml (true : a .yaml or .yml file only) }.
 *
 * Returns:
 *   string: the file's path.
 *
 * Raises:
 *   Error: the path leaves the root, has a hidden part, or is no YAML file when one is asked.
 */
export function fileIn(root, rel, opts = {}) {
  const raw = String(rel ?? '').replace(/\\/g, '/');
  const abs = path.posix.resolve(root, raw);
  const parts = path.posix.relative(root, abs).split('/');
  if (!raw || raw.includes('\0') || !abs.startsWith(`${root}/`) || parts.some((seg) => seg.startsWith('.')) || (opts.yaml && !/\.ya?ml$/i.test(abs))) {
    throw new Error(`'${rel}' is not a ${opts.yaml ? 'YAML ' : ''}file of its folder`);
  }
  return abs;
}

/**
 * Where a repository's file is in its working tree : for the checks made on the disk (a file a
 * usage type of a repository owns, lib/repoObjects/ownedPaths.js).
 *
 * Args:
 *   p (string): the file's path (/@content/repo/<name>/...).
 *
 * Returns:
 *   string|null: its absolute path in the working tree ; null for a local file, or a path that is
 *     no content path.
 */
export function diskPathOf(p) {
  const where = splitPath(p);
  if (!where?.root?.repository) return null;
  return path.join(Repo.folderOf(where.root.repository), where.rel || '');
}

/**
 * Writes a repository's file into its working tree, or removes it (and the folders left empty),
 * so git sees the change and Push commits it.
 *
 * Args:
 *   repository (string): the repository.
 *   rel (string): the file, relative to its folder (Repo.folderOf).
 *   text (string|null): its text ; null to remove it.
 */
export function renderToTree(repository, rel, text) {
  const root = Repo.folderOf(repository);
  const abs = path.join(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`'${rel}' is outside repository '${repository}'`);
  if (text === null) {
    fs.rmSync(abs, { force: true });
    // the folders it leaves empty, up to the repository's own
    let dir = path.dirname(abs);
    while (dir !== root && dir.startsWith(root + path.sep)) {
      try {
        if (fs.readdirSync(dir).length) break;
        fs.rmdirSync(dir);
      } catch {
        break;
      }
      dir = path.dirname(dir);
    }
    return;
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
}

export default { CONTENT_ROOT, rootPath, splitPath, isContentPath, ContentSnapshot, renderToTree, diskPathOf, fileIn };
