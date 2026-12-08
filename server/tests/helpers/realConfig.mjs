// ─── the real app config, kept away from the instance's own files ─────────────
// Most of src reads the config as "../../config/app.config.js", which vitest.config.js swaps for
// tests/__mocks__/app.config.js. A few modules (models/form.model.js, models/settings.model.js)
// spell it "./../../config/app.config.js", which the alias does not match : in a test they read
// the REAL config, whose paths are the developer's instance (server/persistent, its config.yaml,
// its forms, categories and constants folders). A test that loads or saves forms through them
// would read and write those files. This points the real config's paths into the test's folder.
import path from "node:path";
import fs from "node:fs";
// by its file URL : the alias matches the relative spelling only, so this is the real module
const { default: realConfig } = await import(new URL("../../config/app.config.js", import.meta.url).href);

/**
 * Points the real app config's file paths at a test's own folder, as the mocked one's.
 *
 * Args:
 *   root (string): the test's temporary folder.
 *   base (string): the base configuration file the test writes (its config.yaml).
 *
 * Returns:
 *   object: the real config, to set more on it when a test needs to.
 */
export function isolateRealConfig(root, base) {
  const folder = (name) => {
    const p = path.join(root, name);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  realConfig.configPath = base;
  realConfig.repoPath = root;
  realConfig.formsFolderPath = folder("forms-local");
  realConfig.formsBackupPath = folder("forms-backups");
  realConfig.formsStagingPath = path.join(root, "staging");
  realConfig.categoriesPath = folder("categories-local");
  realConfig.constantsPath = folder("constants-local");
  realConfig.varsFilesPath = folder("vars-local");
  realConfig.inventoryPath = folder("inventories-local");
  realConfig.workflowsPath = folder("workflows-local");
  realConfig.useYtt = false;
  return realConfig;
}

// the config key of each local section's folder of before
const FOLDER_KEYS = { vars: "varsFilesPath", inventories: "inventoryPath", workflows: "workflowsPath", forms: "formsFolderPath", categories: "categoriesPath", constants: "constantsPath" };

/**
 * Points the folders of local sections at a test's own folders, in both configs : the real one,
 * where helpers/diskContent.mjs keeps the local files, and the mocked one src reads through the
 * alias (the local inventories are written back to its INVENTORY_PATH, lib/contentImport.js).
 *
 * Args:
 *   folders (object): { vars, inventories, workflows, forms, categories, constants } - each a
 *     folder (made when missing).
 */
export async function setLocalFolders(folders) {
  const { default: mocked } = await import("../__mocks__/app.config.js");
  for (const [kind, dir] of Object.entries(folders)) {
    fs.mkdirSync(dir, { recursive: true });
    realConfig[FOLDER_KEYS[kind]] = dir;
    mocked[FOLDER_KEYS[kind]] = dir;
  }
}
