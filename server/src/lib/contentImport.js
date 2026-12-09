// ===========================================================================
// THE DESIGNER'S LOCAL FILES INTO THE DATABASE, ONCE
// ===========================================================================
// Before 7.12.0 the Designer's local content was files : the base configuration (the database
// copy, a forms repository's config.yaml or CONFIG_PATH) giving the roles, the categories and the
// constants, and the local folders (FORMS_FOLDER_PATH, VARS_FILES_PATH, INVENTORY_PATH,
// WORKFLOWS_PATH, CATEGORIES_PATH, CONSTANTS_PATH, FORMS_STAGING_PATH). The first start of this
// release imports them into the database (lib/contentStore.js), once : a schema_migrations row
// says it is done. Nothing on disk is deleted ; nothing there is read again after.
//
// A new install gets the seed's files instead : the default roles, the Default category and the
// demo forms (templates/seed).

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import YAML from "yaml";
import appConfig from "../../config/app.config.js";
import logger from "./logger.js";
import mysql from "../models/db.model.js";
import contentStore from "./contentStore.js";
import { walk } from "./repoContent.js";
import { keySources, splitBaseKey, isTemplate, CONFIG_KEYS } from "./configKeys.js";
import { fileKeyOf } from "./repoObjects/types.js";
import { appVersion } from "./version.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// the schema_migrations row that says the import ran
export const CONTENT_IMPORT_MARKER = "content_import";

// each local section, and the folder it was read from before
const FOLDERS = [
  { kind: "forms", folder: () => appConfig.formsFolderPath },
  { kind: "vars", folder: () => appConfig.varsFilesPath },
  { kind: "inventories", folder: () => appConfig.inventoryPath },
  { kind: "workflows", folder: () => appConfig.workflowsPath },
  { kind: "categories", folder: () => appConfig.categoriesPath },
  { kind: "constants", folder: () => appConfig.constantsPath },
];

/**
 * Whether the import ran already.
 *
 * Returns:
 *   Promise<boolean>: true when its row is there.
 */
export async function contentImported() {
  const rows = await mysql.do("SELECT 1 FROM AnsibleForms.`schema_migrations` WHERE name = ?", [CONTENT_IMPORT_MARKER]);
  return rows.length > 0;
}

/**
 * Writes a file into a local section when it is not there yet : one there (an earlier part of the
 * import, or a run stopped half way) is kept.
 *
 * Args:
 *   kind (string): the section.
 *   rel (string): the file, relative to it.
 *   content (Buffer|string): its content.
 *   mode (number): its mode.
 *
 * Returns:
 *   Promise<boolean>: true when written.
 */
async function writeNew(kind, rel, content, mode) {
  try {
    await contentStore.write({ kind }, rel, content, { baseHash: null, mode, user: "upgrade" });
    return true;
  } catch (e) {
    if (e.status === 409) return false;
    throw e;
  }
}

/**
 * Imports a local folder into its section : every file, as the repositories' import reads them
 * (hidden entries never, a link only to a file inside the folder, 2 MB a file at most).
 *
 * Args:
 *   kind (string): the section.
 *   folder (string): the folder.
 *   lines (string[]): collects what is said.
 *
 * Returns:
 *   Promise<number>: the files written.
 */
async function importFolder(kind, folder, lines) {
  if (!folder || !fs.existsSync(folder)) return 0;
  const skipped = [];
  let n = 0;
  for (const f of walk(folder, skipped)) {
    if (f.size > contentStore.MAX_CONTENT_BYTES) {
      skipped.push(`${f.rel} (larger than ${contentStore.MAX_CONTENT_BYTES} bytes)`);
      continue;
    }
    if (await writeNew(kind, f.rel, fs.readFileSync(f.abs), f.mode)) n++;
  }
  if (n) lines.push(`the local ${kind}: ${n} file(s) from ${folder}`);
  if (skipped.length) lines.push(`the local ${kind}: not imported from ${folder}: ${skipped.join(", ")}`);
  return n;
}

/**
 * The base configuration's text, read where it was served from before : the database copy when it
 * served the configuration, else a forms repository's config.yaml, else CONFIG_PATH.
 *
 * Returns:
 *   Promise<object|null>: { text, from (where it was read), file (its path, for ytt) } ; null when
 *     there is none.
 */
async function baseConfig() {
  const { default: Settings } = await import("../models/settings.model.js");
  const settings = await Settings.findConfigYaml();
  if (Settings.resolveConfigInDatabase(settings) && String(settings.config_yaml ?? "").trim()) {
    return { text: settings.config_yaml, from: "the database copy", file: null };
  }
  const { default: Repository } = await import("../models/repository.model.js");
  let file = "";
  try {
    file = await Repository.getConfigPath();
  } catch (e) {
    logger.warning(`The repositories' config.yaml could not be looked for: ${e.message}`);
  }
  file = file || appConfig.configPath;
  if (!file || !fs.existsSync(file)) return null;
  return { text: fs.readFileSync(file, "utf8"), from: file, file };
}

/**
 * The base configuration's roles, categories and constants, each into a file of its local section
 * (roles.yaml giving controller_roles: ...), as the base writes them (their comments with them) :
 * a key a repository holds now, or whose local section has files already (CATEGORIES_PATH,
 * CONSTANTS_PATH imported first), is left out. A ytt template is rendered once when USE_YTT is on.
 *
 * Args:
 *   lines (string[]): collects what is said.
 *
 * Returns:
 *   Promise<number>: the keys written.
 */
async function importBaseConfig(lines) {
  const base = await baseConfig();
  if (!base) return 0;
  let text = base.text;
  if (isTemplate(text)) {
    if (!appConfig.useYtt || !base.file) {
      lines.push(`the base configuration (${base.from}) is a ytt template that cannot be rendered here: its roles, categories and constants are not imported`);
      return 0;
    }
    const { renderContent } = await import("../models/form.model.js");
    try {
      text = renderContent(text, base.file, null, path.join(path.dirname(base.file), "lib"));
    } catch (e) {
      lines.push(`the base configuration (${base.from}) could not be rendered with ytt: ${e.message}`);
      return 0;
    }
  }
  let parsed;
  try {
    parsed = YAML.parse(text) || {};
  } catch (e) {
    lines.push(`the base configuration (${base.from}) is not valid YAML, not imported: ${e.message.split("\n")[0]}`);
    return 0;
  }
  const sources = await keySources();
  let n = 0;
  for (const k of CONFIG_KEYS) {
    if (parsed[k.key] === undefined || parsed[k.key] === null) continue;
    const source = sources.find((s) => s.key === k.key);
    if (source && !source.local) continue;
    if ((await contentStore.list({ kind: k.key })).length) continue;
    // its node moved as the base writes it ; one that cannot be moved so : its value
    let file;
    try {
      file = splitBaseKey(text, k.key)?.file;
    } catch {
      file = undefined;
    }
    if (!file) file = YAML.stringify({ [fileKeyOf(k.key)]: parsed[k.key] });
    if (await writeNew(k.key, k.file, file)) n++;
  }
  if (n) lines.push(`the roles, the categories and the constants of the base configuration (${base.from}): ${n} file(s)`);
  return n;
}

/**
 * The forms of the staging folder (new forms not pushed yet) : into the first forms repository,
 * written into its working tree for the next Push ; a file it has already stays in the local forms
 * (said). Without a forms repository they go to the local forms.
 *
 * Args:
 *   lines (string[]): collects what is said.
 *
 * Returns:
 *   Promise<number>: the files moved.
 */
async function importStaging(lines) {
  const folder = appConfig.formsStagingPath;
  if (!folder || !fs.existsSync(folder)) return 0;
  const { default: Repository } = await import("../models/repository.model.js");
  const repos = await Repository.getFormsFolders();
  const skipped = [];
  const files = walk(folder, skipped).filter((f) => /\.ya?ml$/i.test(f.rel));
  if (!files.length) return 0;
  if (!repos.length) {
    let n = 0;
    for (const f of files) if (await writeNew("forms", f.rel, fs.readFileSync(f.abs), f.mode)) n++;
    if (n) lines.push(`the staged forms: ${n} file(s) into the local forms`);
    return n;
  }
  // the first forms repository : its forms folder (forms/ when it has one)
  const target = repos[0];
  const { ContentSnapshot, rootPath } = await import("./contentFs.js");
  const snap = await new ContentSnapshot().load([{ repository: target.name }]);
  const root = rootPath({ repository: target.name });
  const dir = snap.exists(`${root}/forms`) ? `${root}/forms` : root;
  const kept = [];
  let n = 0;
  for (const f of files) {
    const p = `${dir}/${f.rel}`;
    if (snap.exists(p)) {
      kept.push(f.rel);
      await writeNew("forms", f.rel, fs.readFileSync(f.abs), f.mode);
      continue;
    }
    snap.write(p, fs.readFileSync(f.abs, "utf8"));
    n++;
  }
  if (n) {
    const prior = await Repository.claimForWrite(target.name);
    try {
      await snap.save({ user: "upgrade" });
    } finally {
      if (prior !== undefined) await Repository.releaseWrite(target.name, prior);
    }
    lines.push(`the staged forms: ${n} file(s) into repository '${target.name}', to push`);
  }
  if (kept.length) lines.push(`the staged forms ${kept.join(", ")}: repository '${target.name}' has a file of that name, kept in the local forms`);
  return n;
}

/**
 * A new install's files : the seed's roles, categories and constants (templates/seed/config.yaml.template)
 * and its demo forms (templates/seed/forms.template), each where nothing gives them yet.
 *
 * Args:
 *   lines (string[]): collects what is said.
 */
async function seedNewInstall(lines) {
  const seed = path.join(here, "../../templates/seed");
  const text = fs.readFileSync(path.join(seed, "config.yaml.template"), "utf8");
  const parsed = YAML.parse(text) || {};
  const sources = await keySources();
  for (const k of CONFIG_KEYS) {
    const source = sources.find((s) => s.key === k.key);
    if (parsed[k.key] === undefined || (source && !source.local) || (await contentStore.list({ kind: k.key })).length) continue;
    await writeNew(k.key, k.file, YAML.stringify({ [fileKeyOf(k.key)]: parsed[k.key] }));
  }
  const { default: Repository } = await import("../models/repository.model.js");
  if (!(await Repository.getFormsFolders()).length && !(await contentStore.list({ kind: "forms" })).length) {
    const skipped = [];
    for (const f of walk(path.join(seed, "forms.template"), skipped)) await writeNew("forms", f.rel, fs.readFileSync(f.abs), f.mode);
  }
  lines.push("a new install: the seed's roles, Default category and demo forms");
}

// the folders of before the local files of a kind are written back to, for what reads them there :
// a runner sharing the app's files (RTE_FILES=local, the database mode) reads the inventories, and a
// playbook may read a vars file by its path (the runner mounts the vars folder into its jobs)
const RENDERED_FOLDERS = { inventories: () => appConfig.inventoryPath, vars: () => appConfig.varsFilesPath };

/**
 * The local files of a kind written to a folder as the database holds them. Each file written
 * with its mode, only when it changed (so a bundle of the folder keeps its hash). In a shared folder
 * (INVENTORY_PATH, VARS_FILES_PATH) only the files the app removed go, with the folders they leave
 * empty : a file put there by something else is never deleted. A folder of the app's own (prune) is
 * made exactly the database's, but its hidden files and the ones too large to be imported. A
 * failure is said, never thrown : the database is their store.
 *
 * Args:
 *   kind (string): 'inventories' or 'vars'.
 *   opts (object): { folder (where ; the kind's folder of before when not given), removed (the
 *     paths the app removed, relative to the folder), prune (true : remove anything else there) }.
 *
 * Returns:
 *   Promise<number>: the files written.
 */
export async function renderLocalFiles(kind, { folder = RENDERED_FOLDERS[kind]?.(), removed = [], prune = false } = {}) {
  if (!folder) return 0;
  try {
    const root = path.resolve(folder);
    const inside = (abs) => abs.startsWith(root + path.sep);
    const files = await contentStore.readAll({ kind });
    const kept = new Set();
    let n = 0;
    for (const f of files) {
      const abs = path.resolve(root, f.path);
      if (!inside(abs)) continue;
      kept.add(abs);
      const same = fs.existsSync(abs) && fs.readFileSync(abs).equals(f.content);
      if (!same) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, f.content);
        n++;
      }
      fs.chmodSync(abs, Number(f.mode) || 0o644);
    }
    if (!fs.existsSync(root)) return n;
    // what goes : everything the database has not (the app's own folder), else what the app removed
    const gone = prune
      ? walk(root, []).filter((f) => f.size <= contentStore.MAX_CONTENT_BYTES).map((f) => path.resolve(f.abs))
      : removed.map((p) => path.resolve(root, p)).filter(inside);
    for (const abs of gone) {
      if (kept.has(abs)) continue;
      fs.rmSync(abs, { force: true });
      // the folders it leaves empty, up to the folder's own
      for (let d = path.dirname(abs); inside(d) && fs.existsSync(d) && !fs.readdirSync(d).length; d = path.dirname(d)) fs.rmdirSync(d);
    }
    if (prune) {
      const empty = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!e.isDirectory() || e.name.startsWith(".")) continue;
          const sub = path.join(dir, e.name);
          empty(sub);
          if (!fs.readdirSync(sub).length) fs.rmdirSync(sub);
        }
      };
      empty(root);
    }
    return n;
  } catch (e) {
    logger.error(`The local ${kind} files could not be written to ${folder}: ${e.message}`);
    return 0;
  }
}

/**
 * The local inventories written to INVENTORY_PATH as the database holds them (renderLocalFiles).
 *
 * Args:
 *   removed (string[]): the paths the app removed.
 *
 * Returns:
 *   Promise<number>: the files written.
 */
export async function renderLocalInventories(removed = []) {
  return renderLocalFiles("inventories", { removed });
}

// where a controller renders the local inventories it packs for a runner without files of its own
// (RTE_FILES=transfer) : its own, so a job gets them as the database holds them, whichever
// controller sends it and whatever another one wrote to a shared INVENTORY_PATH
export const PACKED_INVENTORIES_DIR = path.join(os.tmpdir(), "ansibleforms-inventories");

/**
 * The local inventories rendered from the database into this controller's own folder
 * (PACKED_INVENTORIES_DIR, readable by this user only), for a job's bundle : unpacked by the runner
 * into the job's own folder.
 *
 * Returns:
 *   Promise<string>: the folder.
 */
export async function packedLocalInventories() {
  fs.mkdirSync(PACKED_INVENTORIES_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(PACKED_INVENTORIES_DIR, 0o700);
  await renderLocalFiles("inventories", { folder: PACKED_INVENTORIES_DIR, prune: true });
  return PACKED_INVENTORIES_DIR;
}

/**
 * Imports the Designer's local files into the database, once (the first start of 7.12.0) : the
 * local folders, then the base configuration's keys a local section does not give yet, then the
 * staged forms ; a new install gets the seed's files. The caller holds the worker lock.
 *
 * Returns:
 *   Promise<string|null>: what was imported ; null when it ran already.
 */
export async function importLocalContent() {
  if (await contentImported()) return null;
  const lines = [];
  let imported = 0;
  for (const f of FOLDERS) imported += await importFolder(f.kind, f.folder(), lines);
  imported += await importBaseConfig(lines);
  imported += await importStaging(lines);
  // nothing anywhere : a new install
  if (!imported && !(await contentStore.list({ kind: "roles" })).length) await seedNewInstall(lines);
  await mysql.do("INSERT IGNORE INTO AnsibleForms.`schema_migrations` (name, version, applied_at) VALUES (?, ?, NOW())", [CONTENT_IMPORT_MARKER, appVersion]);
  await renderLocalFiles("inventories");
  await renderLocalFiles("vars");
  const message = lines.length ? `Imported the Designer's local files into the database: ${lines.join(" ; ")}` : "The Designer's local files: none to import";
  logger.notice(message);
  return message;
}

// the variables of the Designer's files of before 7.12.0 : read once, by the import ; OLD_BACKUP_DAYS
// kept the restore points of config.yaml, which are gone (the app's backups hold the local files)
export const DEPRECATED_CONTENT_ENV = [
  "CONFIG_PATH",
  "ENABLE_CONFIG_IN_DATABASE",
  "FORMS_FOLDER_PATH",
  "FORMS_STAGING_PATH",
  "WORKFLOWS_PATH",
  "CATEGORIES_PATH",
  "CONSTANTS_PATH",
  "OLD_BACKUP_DAYS",
];

/**
 * The warnings for the variables of the Designer's files of before still set, logged once at start.
 *
 * Args:
 *   env (object): the environment, process.env by default.
 *
 * Returns:
 *   string[]: one per variable set.
 */
export function contentEnvWarnings(env = process.env) {
  return DEPRECATED_CONTENT_ENV.filter((name) => env[name] !== undefined && env[name] !== "").map((name) =>
    name === "OLD_BACKUP_DAYS"
      ? "OLD_BACKUP_DAYS is deprecated and ignored since 7.12.0 (removed in 8.0): the Designer's restore points are the app's backups"
      : `${name} is deprecated since 7.12.0 (removed in 8.0): the Designer's files are in the database, its files were imported once and are no longer read`,
  );
}

export default { CONTENT_IMPORT_MARKER, contentImported, importLocalContent, renderLocalFiles, renderLocalInventories, contentEnvWarnings, DEPRECATED_CONTENT_ENV };
