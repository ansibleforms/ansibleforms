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
  const message = lines.length ? `Imported the Designer's local files into the database: ${lines.join(" ; ")}` : "The Designer's local files: none to import";
  logger.notice(message);
  return message;
}

export default { CONTENT_IMPORT_MARKER, contentImported, importLocalContent };
