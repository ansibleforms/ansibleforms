// ===========================================================================
// THE LOCAL DESIGNER FILES IN THE APP'S BACKUPS
// ===========================================================================
// Every backup of the app (Settings > Backups) holds its database dump, and beside it
// content.json.gz : the local Designer files (forms, categories, constants, roles, vars,
// inventories, workflows : the rows of content_files held by no repository), so the Designer's
// Restore puts them back without reading the dump. A repository's files are not in it : they
// come from git.

import fs from "fs";
import path from "path";
import zlib from "zlib";
import appConfig from "../../config/app.config.js";
import logger from "./logger.js";
import Errors from "./errors.js";
import contentStore, { LOCAL_KINDS } from "./contentStore.js";
import mysql from "../models/db.model.js";

// the file's name in a backup folder
export const CONTENT_BACKUP_NAME = "content.json.gz";
// the version of its layout
const LAYOUT = 1;
// a backup folder's name : its time, 14 digits
const FOLDER = /^\d{14}$/;

/**
 * A backup folder's path, by its name.
 *
 * Args:
 *   folder (string): the folder's name.
 *
 * Returns:
 *   string: its path.
 *
 * Raises:
 *   Errors.BadRequestError: the name is no backup folder's.
 */
function folderPath(folder) {
  if (!FOLDER.test(String(folder ?? ""))) throw new Errors.BadRequestError("Invalid or missing backup folder");
  return path.join(appConfig.backupPath, String(folder));
}

/**
 * Writes the local Designer files into a backup folder (content.json.gz, 0600).
 *
 * Args:
 *   backupFolder (string): the backup folder's path.
 *
 * Returns:
 *   Promise<number>: the number of files written into it ; 0, and no file, on a schema of before
 *   7.11.0 (the backup before its upgrade).
 */
export async function writeContentBackup(backupFolder) {
  // the backup before the upgrade of a schema of before 7.11.0 : no content_files table yet, so
  // no Designer files in the database ; its config.yaml and folders are imported after the upgrade
  const table = await mysql.do("SHOW TABLES FROM ?? WHERE ?? = ?", ["AnsibleForms", "Tables_in_AnsibleForms", "content_files"]);
  if (!table.length) {
    logger.info(`No Designer files in the database yet: no ${CONTENT_BACKUP_NAME} in ${backupFolder}`);
    return 0;
  }
  const files = [];
  for (const kind of LOCAL_KINDS) {
    for (const f of await contentStore.readAll({ kind })) {
      files.push({ kind, path: f.path, mode: f.mode, content: Buffer.from(f.content).toString("base64") });
    }
  }
  const data = zlib.gzipSync(Buffer.from(JSON.stringify({ layout: LAYOUT, files })));
  fs.writeFileSync(path.join(backupFolder, CONTENT_BACKUP_NAME), data, { mode: 0o600 });
  logger.info(`Wrote ${files.length} local Designer file(s) into ${backupFolder}/${CONTENT_BACKUP_NAME}`);
  return files.length;
}

/**
 * The local Designer files a backup holds.
 *
 * Args:
 *   folder (string): the backup folder's name.
 *
 * Returns:
 *   object[]: [{ kind, path, mode, content (Buffer) }].
 *
 * Raises:
 *   Errors.BadRequestError: the name is no backup folder's.
 *   Errors.NotFoundError: the backup holds no Designer files.
 *   Error: the file cannot be read.
 */
export function readContentBackup(folder) {
  const file = path.join(folderPath(folder), CONTENT_BACKUP_NAME);
  if (!fs.existsSync(file)) throw new Errors.NotFoundError(`Backup ${folder} holds no Designer files`);
  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  if (data?.layout !== LAYOUT || !Array.isArray(data.files)) throw new Error(`Backup ${folder}: ${CONTENT_BACKUP_NAME} is not readable`);
  return data.files
    .filter((f) => LOCAL_KINDS.includes(f?.kind) && typeof f.path === "string")
    .map((f) => ({ kind: f.kind, path: f.path, mode: f.mode, content: Buffer.from(String(f.content ?? ""), "base64") }));
}

/**
 * The backups the Designer can restore from : the ones holding its local files, the latest first.
 *
 * Returns:
 *   object[]: [{ file (the folder's name, as the Designer's restore names it), date, description }].
 */
export function contentBackups() {
  let entries;
  try {
    entries = fs.readdirSync(appConfig.backupPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !FOLDER.test(e.name)) continue;
    if (!fs.existsSync(path.join(appConfig.backupPath, e.name, CONTENT_BACKUP_NAME))) continue;
    let description = "";
    try {
      const meta = fs.readFileSync(path.join(appConfig.backupPath, e.name, "meta.yaml"), "utf8");
      description = (/^description:\s*(.*)$/m.exec(meta)?.[1] || "").replace(/^['"]|['"]$/g, "");
    } catch {
      // none
    }
    const n = e.name;
    const date = `${n.slice(0, 4)}-${n.slice(4, 6)}-${n.slice(6, 8)} ${n.slice(8, 10)}:${n.slice(10, 12)}:${n.slice(12, 14)}`;
    out.push({ file: n, date, description });
  }
  return out.sort((a, b) => (a.file < b.file ? 1 : -1));
}

/**
 * Puts the local Designer files of a backup back : each local section then holds exactly the
 * backup's files, a file rewritten keeping its earlier content as a version. A repository's files
 * are not touched.
 *
 * Args:
 *   folder (string): the backup folder's name.
 *   opts (object): { user (who restores) }.
 *
 * Returns:
 *   Promise<object>: { added, changed, removed } : the numbers of files.
 */
export async function restoreContentBackup(folder, opts = {}) {
  const files = readContentBackup(folder);
  const total = { added: 0, changed: 0, removed: 0 };
  // the local inventories and vars files written back to their folders, the ones gone removed there
  const { renderLocalFiles } = await import("./contentImport.js");
  for (const kind of LOCAL_KINDS) {
    const out = await contentStore.replaceAll({ kind }, files.filter((f) => f.kind === kind), { user: opts.user, keepVersions: true });
    total.added += out.added.length;
    total.changed += out.changed.length;
    total.removed += out.removed.length;
    if (kind === "inventories" || kind === "vars") await renderLocalFiles(kind, { removed: out.removed });
  }
  logger.notice(`Restored the local Designer files from backup ${folder}: ${total.added} added, ${total.changed} changed, ${total.removed} removed`);
  return total;
}

export default { CONTENT_BACKUP_NAME, writeContentBackup, readContentBackup, contentBackups, restoreContentBackup };
