// ─── a content store on the disk, for the tests ──────────────────────────────
// The app reads the Designer's files from the database (src/lib/contentStore.js), the tests have
// no database. This store keeps each root in a folder of the test's own instead : a repository's
// in its working tree (Repo.folderOf, as the test mocks it), a local section in the folder the
// real app config names for it (helpers/realConfig.mjs isolateRealConfig). A test writes its
// files there as it always did, and reads what a save wrote there. Writes are a compare-and-set
// on the file's sha256, as the real store's.
//
// In a test file :
//   vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import YAML from "yaml";

const { default: realConfig } = await import(new URL("../../config/app.config.js", import.meta.url).href);

export const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
export const MAX_PATH = 512;
export const LOCAL_KINDS = ["forms", "categories", "constants", "roles", "vars", "inventories", "workflows"];
export const KEPT_VERSIONS = 10;

// the folder of each local section, in the real config (roles had none before : a folder beside
// the categories')
const LOCAL_FOLDERS = {
  forms: () => realConfig.formsFolderPath,
  categories: () => realConfig.categoriesPath,
  constants: () => realConfig.constantsPath,
  roles: () => (realConfig.categoriesPath ? path.join(path.dirname(realConfig.categoriesPath), "roles-local") : null),
  vars: () => realConfig.varsFilesPath,
  inventories: () => realConfig.inventoryPath,
  workflows: () => realConfig.workflowsPath,
};

// each root's version : bumped on a write
const epochs = new Map();

// a local file's earlier contents, newest first, by root and path (the real store's versions table)
const kept = new Map();
let versionIds = 0;

/**
 * A text's or a buffer's sha256.
 *
 * Args:
 *   data (string|Buffer): the data.
 *
 * Returns:
 *   string: its hex digest.
 */
export function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * A root's key, as the real store's.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   object: { repository, kind }.
 */
export function rootOf(root) {
  if (root?.repository) return { repository: String(root.repository), kind: "" };
  if (!LOCAL_KINDS.includes(root?.kind)) throw new Error(`'${root?.kind}' is no local kind`);
  return { repository: "", kind: root.kind };
}

/**
 * A root's version key.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   string: content:repo:<name> or content:local:<kind>.
 */
export function epochOf(root) {
  const r = rootOf(root);
  return r.repository ? `content:repo:${r.repository}` : `content:local:${r.kind}`;
}

/**
 * A file's path, checked.
 *
 * Args:
 *   p (string): the path.
 *
 * Returns:
 *   string: the path.
 */
export function checkPath(p) {
  const s = String(p ?? "").replace(/\\/g, "/");
  if (!s || s.startsWith("/") || s.split("/").some((seg) => seg === ".." || seg === "" || seg === ".")) throw new Error(`'${p}' is not a valid path`);
  return s;
}

/**
 * The folder a root is kept in.
 *
 * Args:
 *   root (object): { repository } or { kind }.
 *
 * Returns:
 *   Promise<string|null>: the folder ; null when the real config names none.
 */
async function dirOf(root) {
  const r = rootOf(root);
  let dir;
  if (r.repository) {
    const { default: Repo } = await import("../../src/models/repo.model.js");
    dir = Repo.folderOf(r.repository);
  } else {
    // a test whose config names no folder for it : one beside its config.yaml
    dir = LOCAL_FOLDERS[r.kind]() || path.join(path.dirname(realConfig.configPath || "/tmp/af-no-config/config.yaml"), `${r.kind}-local`);
  }
  // never the instance's own files : a test's folders are temporary ones
  const tmp = fs.realpathSync(os.tmpdir());
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(os.tmpdir() + path.sep) && !resolved.startsWith(tmp + path.sep) && !resolved.startsWith("/tmp/")) {
    throw new Error(`diskContent: ${epochOf(root)} would be kept in ${resolved}, outside the temporary folder : isolate the test's config (helpers/realConfig.mjs)`);
  }
  return dir;
}

/**
 * The files of a folder, relative to it : hidden ones and .git left out, links followed.
 *
 * Args:
 *   dir (string): the folder.
 *
 * Returns:
 *   string[]: the paths, sorted.
 */
function walk(dir) {
  const out = [];
  const visit = (d, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(d, e.name);
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (st.isDirectory()) visit(abs, r);
      else if (st.isFile()) out.push(r);
    }
  };
  if (dir) visit(dir, "");
  return out.sort();
}

export async function version(root) {
  return epochs.get(epochOf(root)) || 0;
}

function bump(root) {
  epochs.set(epochOf(root), (epochs.get(epochOf(root)) || 0) + 1);
}

/**
 * The file the upgrade's import makes of the base configuration's key (config.yaml at the real
 * config's CONFIG_PATH) : for a test that writes its configuration there, a local section of the
 * roles, the categories or the constants with no file of its own reads it, as the import gives it.
 *
 * Args:
 *   root (object): the root.
 *   dir (string): its folder.
 *
 * Returns:
 *   object[]: [{ path, content }] : none when the section has files, or the base has no such key.
 */
function baseKeyFiles(root, dir) {
  const key = rootOf(root).kind;
  if (!["roles", "categories", "constants"].includes(key) || walk(dir).length) return [];
  let base;
  try {
    base = YAML.parse(fs.readFileSync(realConfig.configPath, "utf8")) || {};
  } catch {
    return [];
  }
  if (base[key] === undefined || base[key] === null) return [];
  return [{ path: `${key}.yaml`, content: Buffer.from(YAML.stringify({ [`controller_${key}`]: base[key] })) }];
}

export async function readAll(root, opts = {}) {
  const dir = await dirOf(root);
  const synthesized = baseKeyFiles(root, dir).map((f) => ({ ...f, sha256: sha256(f.content), size: f.content.length, mode: 0o644, modified_at: null, modified_by: null }));
  if (synthesized.length) return synthesized;
  return walk(dir)
    .filter((p) => !opts.prefix || p.startsWith(`${String(opts.prefix).replace(/\/+$/, "")}/`))
    .map((p) => {
      const content = fs.readFileSync(path.join(dir, p));
      const st = fs.statSync(path.join(dir, p));
      return { path: p, content, sha256: sha256(content), size: content.length, mode: st.mode & 0o777, modifiedAt: st.mtime, modifiedBy: null };
    });
}

export async function list(root, opts = {}) {
  return (await readAll(root, opts)).map(({ content: _content, ...rest }) => rest);
}

export async function read(root, p) {
  const dir = await dirOf(root);
  const abs = path.join(dir || "", checkPath(p));
  if (!dir || !fs.existsSync(abs)) return null;
  const content = fs.readFileSync(abs);
  return { path: p, content, sha256: sha256(content), size: content.length, mode: fs.statSync(abs).mode & 0o777 };
}

export async function readText(root, p) {
  const f = await read(root, p);
  return f ? f.content.toString("utf8") : null;
}

export async function treeHash(root) {
  return sha256((await list(root)).map((f) => `${f.path}\0${f.sha256}`).join("\n"));
}

export async function write(root, p, content, opts = {}) {
  const dir = await dirOf(root);
  if (!dir) throw new Error(`No folder for ${epochOf(root)}`);
  const abs = path.join(dir, checkPath(p));
  const before = fs.existsSync(abs) ? fs.readFileSync(abs) : baseKeyFiles(root, dir).find((f) => f.path === p)?.content || null;
  if (opts.baseHash === null && before) throw Object.assign(new Error(`'${p}' is there already`), { status: 409 });
  if (opts.baseHash && (!before || sha256(before) !== opts.baseHash)) throw Object.assign(new Error(`'${p}' changed meanwhile`), { status: 409 });
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf);
  // the permission bits, as the real store keeps them (an inventory script stays executable)
  if (Number.isInteger(opts.mode)) fs.chmodSync(abs, opts.mode & 0o777);
  const changed = !before || !before.equals(buf);
  if (changed) bump(root);
  // a local file keeps what it was before, its last KEPT_VERSIONS only (as the real store)
  if (changed && before && !rootOf(root).repository) {
    const key = `${epochOf(root)}:${p}`;
    const list = [{ id: ++versionIds, content: before, sha256: sha256(before), savedAt: new Date(), savedBy: opts.user ?? null }, ...(kept.get(key) || [])];
    kept.set(key, list.slice(0, KEPT_VERSIONS));
  }
  return { path: p, sha256: sha256(buf), changed };
}

export async function remove(root, p, opts = {}) {
  const dir = await dirOf(root);
  const abs = path.join(dir || "", checkPath(p));
  if (!dir || !fs.existsSync(abs)) {
    if (opts.baseHash) throw Object.assign(new Error(`'${p}' is gone`), { status: 409 });
    return false;
  }
  if (opts.baseHash && sha256(fs.readFileSync(abs)) !== opts.baseHash) throw Object.assign(new Error(`'${p}' changed meanwhile`), { status: 409 });
  fs.rmSync(abs, { force: true });
  // the folders it leaves empty, up to the root's own : a database has no folders
  for (let d = path.dirname(abs); d.startsWith(dir + path.sep); d = path.dirname(d)) {
    if (fs.readdirSync(d).length) break;
    fs.rmdirSync(d);
  }
  bump(root);
  return true;
}

export async function move(from, to, moves) {
  let moved = 0;
  for (const m of moves) {
    // { from, to } as the real store's ; [from, to] as before
    const [src, dest] = Array.isArray(m) ? m : [m.from, m.to];
    if (await read(to, dest)) throw Object.assign(new Error(`'${dest}' already exists`), { status: 409 });
    const f = await read(from, src);
    if (!f) throw Object.assign(new Error(`'${src}' is gone`), { status: 409 });
    await write(to, dest, f.content);
    await remove(from, src);
    moved++;
  }
  return moved;
}

export async function replaceAll(root, files) {
  const dir = await dirOf(root);
  const now = new Set(walk(dir));
  const out = { added: [], changed: [], removed: [] };
  for (const f of files || []) {
    const was = now.has(f.path);
    now.delete(f.path);
    const r = await write(root, f.path, f.content);
    if (!was) out.added.push(f.path);
    else if (r.changed) out.changed.push(f.path);
  }
  for (const p of now) {
    await remove(root, p);
    out.removed.push(p);
  }
  return out;
}

export async function renameRepository() {}
export async function removeRepository() {}
export async function versions_(root, p) {
  if (rootOf(root).repository) return [];
  return (kept.get(`${epochOf(root)}:${p}`) || []).map(({ content: _content, ...v }) => v);
}
export { versions_ as versions };
export async function versionOf(root, p, id) {
  if (rootOf(root).repository) return null;
  return (kept.get(`${epochOf(root)}:${p}`) || []).find((v) => v.id === Number(id)) || null;
}

export default { MAX_CONTENT_BYTES, MAX_PATH, LOCAL_KINDS, KEPT_VERSIONS, sha256, rootOf, epochOf, checkPath, version, list, readAll, read, readText, treeHash, write, remove, move, replaceAll, renameRepository, removeRepository, versions: versions_, versionOf };

/**
 * Writes the local roles, categories and constants, each into its own file of its local section
 * (roles.yaml giving controller_roles: ...), as the upgrade's import makes them of a base
 * configuration. A key not given is left as it is.
 *
 * Args:
 *   values (object): { roles, categories, constants }.
 */
export function writeLocalKeys(values) {
  for (const key of ["roles", "categories", "constants"]) {
    if (values?.[key] === undefined) continue;
    const dir = LOCAL_FOLDERS[key]();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.yaml`), `controller_${key}:\n${JSON.stringify(values[key], null, 2).replace(/^/gm, "  ")}\n`);
  }
}
