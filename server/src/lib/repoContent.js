"use strict";
/******************************************************************/
/*                                                                */
/*  A repository's Designer files, read into the database         */
/*  (lib/contentStore.js) from its working tree : after each      */
/*  clone, pull, push (its rebase), usage change, and at start.   */
/*                                                                */
/*  Only the files its usages read are kept, each once :          */
/*    - forms      : its forms folder (the 'forms' subfolder, or  */
/*                   its root's YAML and its ytt lib/), its vars/ */
/*                   folder, and an old config.yaml at its root ;  */
/*    - inventories: its whole tree (the repository IS one        */
/*                   inventory : group_vars, scripts, anything) ; */
/*    - workflows  : the YAML files naming a workflows key ;      */
/*    - roles, categories, constants, runtime environments : the  */
/*                   YAML files giving their key at the top.      */
/*  A playbooks-only repository keeps nothing here : its files    */
/*  stay on disk, where ansible-playbook runs them.               */
/*                                                                */
/*  Hidden entries (.git, .github ...) are never read ; a link to */
/*  a file inside the folder is read as that file, one outside it */
/*  is skipped ; a file over the store's size limit is skipped.   */
/*  What was skipped is named in the repository's output.         */
/*                                                                */
/******************************************************************/
import fs from "fs";
import path from "path";
import logger from "./logger.js";
import mysql from "../models/db.model.js";
import Repo from "../models/repo.model.js";
import contentStore from "./contentStore.js";
import { contentOf } from "./repoObjects/repoFiles.js";
import { mentionsWorkflowsKey } from "./workflowDefs.js";

// ─── limits ──────────────────────────────────────────────────────────────────

// how deep a folder is walked, as the Designer's explorers do (models/projectFiles.model.js)
const MAX_DEPTH = 12;

// how many files a repository may give the database : a mistaken usage (inventories on a
// repository of thousands of files) is refused whole rather than filling the database
const MAX_FILES = 5000;

// the YAML files, the only ones a key, a workflow or a form can be in
const YAML_FILE = /\.ya?ml$/i;

// the usages that read files here, and the flags the import reads
const FLAGS = [
  "use_for_forms",
  "use_for_inventories",
  "use_for_workflows",
  "use_for_roles",
  "use_for_categories",
  "use_for_constants",
  "use_for_rte",
];

// ─── the walk ────────────────────────────────────────────────────────────────

/**
 * Every file under a folder, as paths relative to it : hidden entries never, links followed only
 * to a file inside the folder, MAX_DEPTH levels at most.
 *
 * Args:
 *   root (string): the folder.
 *   skipped (string[]): collects what was left out, and why.
 *
 * Returns:
 *   object[]: [{ rel, abs, size, mode }].
 */
export function walk(root, skipped) {
  const out = [];
  const real = fs.realpathSync(root);
  const visit = (dir, rel, depth) => {
    if (depth > MAX_DEPTH) {
      skipped.push(`${rel}/ (deeper than ${MAX_DEPTH} folders)`);
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      skipped.push(`${rel || "."}/ (${e.code || e.message})`);
      return;
    }
    for (const entry of entries.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (entry.name.startsWith(".")) continue;
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch {
        skipped.push(`${relPath} (a broken link)`);
        continue;
      }
      if (entry.isSymbolicLink()) {
        // a link : read as what it points to, only when that is inside the folder
        const target = fs.realpathSync(abs);
        if (target !== real && !target.startsWith(real + path.sep)) {
          skipped.push(`${relPath} (a link outside the repository)`);
          continue;
        }
        if (stat.isDirectory()) {
          skipped.push(`${relPath} (a link to a folder)`);
          continue;
        }
      }
      if (stat.isDirectory()) visit(abs, relPath, depth + 1);
      else if (stat.isFile())
        out.push({
          rel: relPath,
          abs,
          size: stat.size,
          mode: stat.mode & 0o777,
        });
    }
  };
  visit(real, "", 0);
  return out;
}

// ─── what each usage reads ───────────────────────────────────────────────────

/**
 * The types a file of the repository's config and rte usages may hold, as contentOf names them
 * (lib/repoObjects/repoFiles.js : by their file keys, controller_roles, runner_execution_environments).
 *
 * Args:
 *   repo (object): the repository's flags.
 *
 * Returns:
 *   Set<string>: the types (roles, categories, constants, rte) its usages read.
 */
function wantedKeys(repo) {
  const keys = new Set();
  for (const key of ["roles", "categories", "constants", "rte"]) {
    if (Number(repo[`use_for_${key}`])) keys.add(key);
  }
  return keys;
}

/**
 * Whether a file is one a repository's usages read, and so kept in the database.
 *
 * Args:
 *   f (object): the file ({ rel, abs }).
 *   repo (object): the repository's flags.
 *   ctx (object): { formsPrefix ('' when the forms are at its root, else 'forms/'), keys (Set) }.
 *
 * Returns:
 *   boolean: true to keep it.
 */
function wanted(f, repo, ctx) {
  if (repo.use_for_inventories) return true;
  if (repo.use_for_forms) {
    // its dedicated forms folder whole, or its root's YAML and ytt lib/ ; its vars ; an old config.yaml
    if (ctx.formsPrefix && f.rel.startsWith(ctx.formsPrefix)) return true;
    if (!ctx.formsPrefix && (YAML_FILE.test(f.rel) || f.rel.startsWith("lib/")))
      return true;
    if (f.rel.startsWith("vars/") || f.rel === "config.yaml") return true;
  }
  if (!YAML_FILE.test(f.rel) || (!repo.use_for_workflows && !ctx.keys.size))
    return false;
  let text;
  try {
    text = fs.readFileSync(f.abs, "utf8");
  } catch {
    return false;
  }
  if (repo.use_for_workflows && mentionsWorkflowsKey(text)) return true;
  if (ctx.keys.size) {
    if (contentOf(text).keys.some((k) => ctx.keys.has(k))) return true;
    // an old config.yaml anywhere : its plain roles:, categories:, constants: (deprecated, until 8.0)
    if (
      path.basename(f.rel) === "config.yaml" &&
      /^(roles|categories|constants):/m.test(text)
    )
      return true;
  }
  return false;
}

// ─── the import ──────────────────────────────────────────────────────────────

/**
 * Reads a repository's Designer files from its working tree into the database : the files its
 * usages read, added, changed or removed so the database holds what the tree holds. A repository
 * turned off, unknown, or not cloned keeps what the database has ; one that is gone loses it.
 *
 * The caller holds the repository's claim (a clone, pull, push) or the worker's start.
 *
 * Args:
 *   name (string): the repository.
 *
 * Returns:
 *   Promise<string>: the lines for its output, '' when nothing changed.
 */
export async function importRepositoryContent(name) {
  if (!Repo.isValidName(name)) return "";
  const rows = await mysql.do(
    `SELECT name, enabled, ${FLAGS.join(", ")} FROM AnsibleForms.\`repositories\` WHERE name = ?`,
    [name],
  );
  const repo = rows?.[0];
  if (!repo) {
    await contentStore.removeRepository(name);
    return "";
  }
  // turned off : its files stay, unread (the readers leave out a repository turned off)
  if (
    repo.enabled !== undefined &&
    repo.enabled !== null &&
    !Number(repo.enabled)
  )
    return "";
  const root = Repo.folderOf(name);
  if (!fs.existsSync(root)) return "";
  const skipped = [];
  const ctx = {
    formsPrefix: fs.existsSync(path.join(root, "forms")) ? "forms/" : "",
    keys: wantedKeys(repo),
  };
  const any = FLAGS.some((f) => Number(repo[f]));
  const files = [];
  if (any) {
    for (const f of walk(root, skipped)) {
      if (!wanted(f, repo, ctx)) continue;
      if (f.size > contentStore.MAX_CONTENT_BYTES) {
        skipped.push(
          `${f.rel} (larger than ${contentStore.MAX_CONTENT_BYTES / 1024 / 1024} MB)`,
        );
        continue;
      }
      files.push(f);
    }
  }
  if (files.length > MAX_FILES) {
    const line = `Designer files: not read, it gives ${files.length} files (more than ${MAX_FILES}); is it used for inventories by mistake?\n`;
    logger.error(`Repository '${name}': ${line.trim()}`);
    return line;
  }
  const out = await contentStore.replaceAll(
    { repository: name },
    files.map((f) => ({
      path: f.rel,
      content: fs.readFileSync(f.abs),
      mode: f.mode,
    })),
  );
  return reportOf(name, out, skipped);
}

/**
 * The lines an import adds to the repository's output, and the log : what was added, changed,
 * removed, and what was skipped.
 *
 * Args:
 *   name (string): the repository.
 *   out (object): { added, changed, removed } from contentStore.replaceAll.
 *   skipped (string[]): what was left out, and why.
 *
 * Returns:
 *   string: the lines, '' when nothing changed and nothing was skipped.
 */
function reportOf(name, out, skipped) {
  const parts = [];
  if (out.added.length) parts.push(`${out.added.length} added`);
  if (out.changed.length) parts.push(`${out.changed.length} changed`);
  if (out.removed.length) parts.push(`${out.removed.length} removed`);
  let text = "";
  if (parts.length) {
    text += `Designer files: ${parts.join(", ")}\n`;
    logger.notice(`Repository '${name}': Designer files ${parts.join(", ")}`);
  }
  if (skipped.length) {
    text += `Designer files skipped: ${skipped.join(", ")}\n`;
    logger.warning(
      `Repository '${name}': Designer files skipped: ${skipped.join(", ")}`,
    );
  }
  return text;
}

/**
 * Reads every repository's Designer files at start (the worker, once its schema is patched), each
 * under its write claim : a failure (one busy, one unreadable) is logged per repository, never
 * stops the others.
 *
 * Returns:
 *   Promise<void>
 */
export async function importAllRepositories() {
  let rows;
  try {
    rows = await mysql.do(
      "SELECT name FROM AnsibleForms.`repositories` ORDER BY id",
    );
  } catch (e) {
    logger.error(
      `The repositories' Designer files could not be read: ${e.message || e}`,
    );
    return;
  }
  // under each repository's write claim : never while a pull or a push runs git on it (loaded when
  // needed, the engine importing the models this one is imported by)
  const { withWriteClaim } = await import("./repoObjects/engine.js");
  for (const r of rows || []) {
    try {
      await withWriteClaim(r.name, () => importRepositoryContent(r.name));
    } catch (e) {
      logger.error(
        `Repository '${r.name}': its Designer files could not be read: ${e.message || e}`,
      );
    }
  }
}

export default { walk, importRepositoryContent, importAllRepositories };
