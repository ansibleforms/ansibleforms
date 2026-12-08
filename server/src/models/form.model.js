'use strict';
import { varsRoot, readIn } from "../lib/contentRoots.js";
import { assertOneEveryoneRole, renameLegacyRole } from "../lib/defaultRole.js";
import appConfig from './../../config/app.config.js';
import logger from "../lib/logger.js";
import fs from "fs";
import crypto from "crypto";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import _ from "lodash";
import Errors from '../lib/errors.js';
import { execFileSync } from 'child_process';
import yaml from "yaml";
import Ajv from 'ajv';
import quote from 'shell-quote/quote.js';
import Repository from './repository.model.js';
import { resolveTargetDir, claimAllOrRollback } from "../lib/forms-git.js";
import Helpers from "../lib/common.js";
import Settings from './settings.model.js';
import AJVErrorParser from './ajvErrorParser.model.js';
import Repo, { repoFolder } from "./repo.model.js";
import { findOwner, ownerTest, realPathOf } from "../lib/repoObjects/ownedPaths.js";
import { isInside } from "../lib/projectFiles.js";
import { keySources, composeConfig, deprecationNotice, writeConfigKeys, assertKeysWritable, CLOSED_ROLES } from "../lib/configKeys.js";
import { ContentSnapshot, rootPath, diskPathOf } from "../lib/contentFs.js";
import { textHoldsTypeKeys } from "../lib/repoObjects/repoFiles.js";
import { contentBackups, readContentBackup, restoreContentBackup } from "../lib/contentBackup.js";
import { savedYamlText } from "../lib/repoObjects/yamlFile.js";
import { SELF_REPOSITORY } from "../lib/selfRepository.js";
import { appVersion } from "../lib/version.js";
import { copyStatuses, copyKey, clashingCopies, copiesClash, USED, DUPLICATE } from "../lib/formEngine/appVersion.js";


const ajv = new Ajv({allErrors: true, allowUnionTypes: true});

// Construct __dirname for ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load JSON schemas synchronously
const baseSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "../../schema/base_schema.json"), "utf8"));
const formSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "../../schema/form_schema.json"), "utf8"));

// Generate formsSchema in-memory: base config wrapper + formSchema as array items.
// It validates what the designer saves : the base config (categories, roles,
// constants) and every form (forms[]) in one payload.
const formsSchema = (() => {
  const schema = JSON.parse(JSON.stringify(baseSchema)); // deep clone
  schema.required = [...schema.required, "forms"];
  // Use the per-form schema as-is. The per-type `oneOf` branches already
  // enforce `roles` where appropriate (ansible/awx/multistep) and forbid it
  // where it must not appear (subform). Forcing `roles` into the top-level
  // required list here would make subforms unsaveable.
  const formItems = JSON.parse(JSON.stringify(formSchema));
  schema.properties.forms = { type: "array", default: [], items: formItems };
  return schema;
})();
// the types a form is of (form_schema.json, one branch each) : a file whose entries are of none of
// them is not a forms file (a playbook's plays, an inventory)
const FORM_TYPES = new Set((formSchema.oneOf || []).flatMap((branch) => branch?.properties?.type?.enum || []));
const jsonSchemaDraft6 = JSON.parse(fs.readFileSync(path.join(__dirname, "../../node_modules/ajv/lib/refs/json-schema-draft-06.json"), "utf8"));

const pathDelimiterRegex = new RegExp(`(?<!\\\\)${path.delimiter}`, 'g');

ajv.addMetaSchema(jsonSchemaDraft6);
var Form=function(data){
  this.forms = data.forms;
};

/**
 * The ytt options for the library data values the environment names (YTT_LIB_DATA_*).
 *
 * Returns:
 *   string[]: the options and their values, one argument each.
 */
function getYttLibDataOpts() {
  const opts = [];
  for (const [libName, value] of Object.entries(appConfig.yttLibData)) {
    opts.push('--data-values-file', `@${libName}:data=${value}`);
  }
  return opts;
}

/**
 * The other ytt options the environment sets (YTT_VARS_PREFIX, the symlink destinations).
 *
 * Returns:
 *   string[]: the options and their values, one argument each.
 */
function getYttEnvDataOpts() {
  const opts = [];
  if (appConfig.yttVarsPrefix || false) {
    opts.push('--data-values-env', appConfig.yttVarsPrefix);
  }
  if (appConfig.yttAllowSymlinkDestinations || false) {
    // path.delimiter separated list of paths (delimiter can be escaped with '\')
    for (const allowedPath of appConfig.yttAllowSymlinkDestinations.split(pathDelimiterRegex)) {
      opts.push('--allow-symlink-destination', allowedPath.replace(/\\(.)/g, '$1'));
    }
  }
  if (appConfig.yttDangerousAllowAllSymlinkDestinations) {
    opts.push('--dangerous-allow-all-symlink-destinations');
  }
  return opts;
}

// ytt run on a config file : its program and arguments, no shell (a path or a value is one
// argument, never more)
function execYtt(file,libdir) {

  // database didn't deliver any forms, so let's load from file
  const args = ['-f', file, '-f', libdir, ...getYttEnvDataOpts(), ...getYttLibDataOpts()];
  logger.info(`interpreting ${file} with ytt.`);
  logger.debug(`executing 'ytt ${quote(args)}'`);
  var data = execFileSync('ytt', args, {
    env: process.env,
    encoding: 'utf-8'
  });
  if (!data) {
    throw new Error(`ytt did not return any data for file ${file}`);
  }
  return data;
}

/**
 * Where a designer save writes : the forms folders (formsFolders), and the repositories it writes
 * into, each cloned (a repository's file is written into its working tree too, so Push commits it) :
 * the forms repositories, and the ones holding the roles, the categories or the constants
 * (lib/configKeys.js keySources). They are claimed for the write (issue #414).
 *
 * Returns:
 *   Promise<object>: { formsDirs, repoMode (a repository is used for forms), repoNames, keySources }.
 *
 * Raises:
 *   Error: a forms repository is not cloned yet.
 */
async function getSaveTargets() {
  const formsDirs = await formsFolders()
  const repoMode = formsDirs.some((d) => d.name)
  for (const d of formsDirs.filter((x) => x.name)) {
    if (!fs.existsSync(path.join(repoFolder(d.name), ".git"))) {
      throw new Error(`The forms repository '${d.name}' is not cloned yet ; clone it from the repositories settings first`)
    }
  }
  const names = new Set(formsDirs.map((d) => d.name).filter(Boolean))
  const sources = await keySources()
  for (const source of sources) if (!source.missing && source.repository) names.add(source.repository)
  return { formsDirs, repoMode, repoNames: [...names], keySources: sources }
}

// ===========================================================================
// YAML FILE WALK
// ===========================================================================
/**
 * The yaml files of a forms folder, relative to it, sorted : its files in the database under its
 * path (formsFolders). Hidden files and folders are never listed (a repository's import leaves them
 * out too), nor a file skip says to leave out.
 *
 * Args:
 *   dir (object): the folder (formsFolders : { path, snap }).
 *   skip (function|null): (path, text) => truthy for a file to leave out (formsSkip) ; none : none.
 *
 * Returns:
 *   string[]: the files, relative to the folder.
 */
function listFormFiles(dir, skip = null) {
  return dir.snap.filesUnder(dir.path)
    .filter((f) => /\.(yaml|yml)$/i.test(f.file) && !f.file.split("/").some((seg) => seg.startsWith(".")))
    .filter((f) => !(skip && skip(path.join(dir.path, f.file), f.text)))
    .map((f) => f.file)
}

/**
 * What the forms loader leaves out, as a test made once for many files : a repository's file a
 * usage type owns (lib/repoObjects/ownedPaths.js ownerTest, on its path in the working tree), and
 * any file giving a type's key at its top level (credentials:, roles: ...) : a form never gives one.
 *
 * Returns:
 *   Promise<function>: (path, text) => truthy when the file is left out.
 */
async function formsSkip() {
  const owned = await ownerTest()
  return (p, text) => {
    const disk = diskPathOf(p)
    return (disk && owned(disk)) || textHoldsTypeKeys(text)
  }
}

// the base config last parsed, by its text's hash (getBaseConfig)
let baseConfigCache = { hash: null, config: null, retryAt: undefined };

// a refused rename was said already (saveRenamedRole)
let renameRetried = false

/**
 * Writes back a config whose `public` role renameLegacyRole renamed `default` : to the database
 * or the file it is read from (a repository's working tree too, the change then waits to be
 * pushed). A ytt template is never rewritten : its output only is renamed. The designer's lock
 * does not hold it back ; only a failed write (a repository busy pulling, a full disk) does, and
 * the next load a minute later tries again.
 *
 * Args:
 *   renamed (string): the config, its role renamed.
 *
 * Returns:
 *   Promise<object>: { text (the config to use, renamed whether or not it could be written),
 *   saved (false : the write was refused) }.
 */
async function saveRenamedRole(renamed) {
  if (await Settings.isTemplated()) {
    logger.warning("Role 'public' is renamed 'default' in the config loaded: rename it in the ytt template too")
    return { text: renamed, saved: true }
  }
  try {
    await Settings.saveActiveConfig(renamed, { ignoreDesignerLock: true })
    logger.notice("Role 'public' renamed 'default' in the config ('public' is its name before 7)")
    return { text: renamed, saved: true }
  } catch (e) {
    // said once, then quietly : until the write goes through, every minute tries again
    const log = renameRetried ? logger.debug : logger.warning
    renameRetried = true
    log.call(logger, `Role 'public' could not be renamed 'default' in the config yet, tried again in a minute: ${e.message}`)
    return { text: renamed, saved: false }
  }
}

/**
 * A Designer file's text as served : as it is in the database, or rendered with ytt (USE_YTT), the
 * lib/ folder beside it in the same root with it. ytt reads files only : the file and that folder
 * are written to a private temporary folder for it, removed after.
 *
 * Args:
 *   text (string): the file's text, from the database.
 *   file (string): its path (lib/contentFs.js : /@content/repo/<name>/..., /@content/local/<kind>/...).
 *   source (object): its key's source (lib/configKeys.js keySources), or its forms folder
 *     (formsFolders), whose snapshot holds the lib/ folder's files ; none : the file is rendered
 *     alone.
 *   libDir (string): the lib/ folder's path ; none : the one beside the file.
 *
 * Returns:
 *   string: the text, rendered when ytt is on.
 */
export function renderContent(text, file, source, libDir) {
  if (!appConfig.useYtt) return text
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-ytt-"))
  try {
    fs.chmodSync(dir, 0o700)
    const main = path.join(dir, path.basename(file))
    fs.writeFileSync(main, text, { mode: 0o600 })
    const lib = path.join(dir, "lib")
    fs.mkdirSync(lib)
    for (const f of source?.snap ? source.snap.filesUnder(libDir || path.join(path.dirname(file), "lib")) : []) {
      const dest = path.join(lib, f.file)
      if (!dest.startsWith(lib + path.sep)) continue
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, f.text, { mode: 0o600 })
    }
    return execYtt(main, lib)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * The configuration's roles, categories and constants, each from its files in the database (a
 * repository's, else its local section's : lib/configKeys.js), parsed, as every Form.load and role
 * check reads them.
 *
 * Returns:
 *   Promise<object>: { roles, categories, constants }.
 *
 * Raises:
 *   Error: the text they make is not valid YAML.
 */
async function getBaseConfig() {
  const sources = await keySources()
  let rawdata = composeConfig('', sources, renderContent)

  // now let's see if it's valid yaml - kept by the text's hash, a deep copy each time : the base
  // config is read on every Form.load and every role check
  try{
    const hash = crypto.createHash("sha256").update(String(rawdata)).digest("hex")
    if (baseConfigCache.hash === hash && !(baseConfigCache.retryAt <= Date.now())) return structuredClone(baseConfigCache.config)
    // a key read from a repository's config.yaml : said once per load, not on each request
    for (const source of sources.filter((x) => x.deprecated)) logger.warning(`Repository '${source.repository}': ${deprecationNotice(source)}`)
    // a config from before 7 names the role every user has `public` : renamed `default`, and
    // written back where it came from - once per text, the cache below keeps the result ; a
    // refused write is tried again a minute later
    let retryAt
    const renamed = renameLegacyRole(rawdata)
    if (renamed !== null) {
      const result = await saveRenamedRole(renamed)
      rawdata = result.text
      if (!result.saved) retryAt = Date.now() + 60000
    }
    const parsed = yaml.parse(rawdata)
    // a key no file gives yet (a new install before its first files, every file of a key removed) :
    // the Default category (the base schema wants one), no constants, and the roles closed (the
    // admins' admin role and a default role without options) rather than none
    const config = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
    if (config.roles === undefined || config.roles === null) config.roles = structuredClone(CLOSED_ROLES)
    if (config.categories === undefined || config.categories === null) config.categories = [{ name: "Default", icon: "bars" }]
    if (config.constants === undefined || config.constants === null) config.constants = {}
    logger.debug("Base config loaded and is valid YAML")
    baseConfigCache = { hash, config: structuredClone(config), retryAt }
    return config;
  }catch(err){
    logger.error("Error",err)
    throw new Error(Helpers.getError(err,"Error parsing the base config, it's not valid yaml."), { cause: err })
  }  
}

async function loadVarsFiles(varsFiles) {
  if (!varsFiles || !Array.isArray(varsFiles) || varsFiles.length === 0) {
    return {};
  }

  let mergedVars = {};
  // Every failure below used to be logged and dropped, so this returned {} or a partial
  // merge and the caller's catch could never fire: the form loaded 200 with vars: {},
  // $vars.* resolved to nothing, defaults and enums came back empty, and the job ran with
  // the wrong extravars - with nothing on screen saying a file was missing. Collected and
  // handed back so the caller can put them in the errors the client renders.
  const problems = [];
  
  // the vars files' root : a forms repository's vars/ folder, else the local vars files (in the
  // database, lib/contentRoots.js)
  const root = await varsRoot();

  for (const varsFile of varsFiles) {
    // a path relative to the vars files ; an absolute one into the old folders read as the file
    // it is now (deprecated, lib/contentRoots.js readIn)
    const ext = path.extname(String(varsFile)).toLowerCase();
    // Validate file extension
    if (ext !== '.yml' && ext !== '.yaml') {
      logger.warning(`Skipping varsFile '${varsFile}': must end with .yml or .yaml`);
      problems.push(`'${varsFile}' was skipped: a varsFile must end with .yml or .yaml`);
      continue;
    }

    try {
      logger.debug(`Loading varsFile: ${varsFile} (from ${root.root})`);

      const rawData = await readIn(root, varsFile);
      if (rawData === null) throw new Error(`there is no such vars file`);
      const data = yaml.parse(rawData);

      // Validate that the file contains a dict/object
      if (typeof data !== 'object' || Array.isArray(data)) {
        logger.warning(`Skipping varsFile '${varsFile}': content must be a dictionary, not ${Array.isArray(data) ? 'a list' : typeof data}`);
        problems.push(`'${varsFile}' was skipped: its content must be a dictionary, not ${Array.isArray(data) ? 'a list' : typeof data}`);
        continue;
      }

      // Deep merge with existing vars
      mergedVars = _.merge(mergedVars, data);
      logger.debug(`Successfully loaded and merged varsFile: ${varsFile}`);
    } catch (err) {
      logger.error(`Failed to load varsFile '${varsFile}': ${err.message}`);
      // Continue with the other files, but REMEMBER this one - see `problems` above
      problems.push(`'${varsFile}' could not be loaded: ${err.message}`);
    }
  }

  return { vars: mergedVars, problems };
}

function getFormInfo(form,formName='',loadFullConfig=false) {
  // if we are loading full config, return the full form object
  if(loadFullConfig){
     return validatedForm(form); // validate the form and return
  }
  if(!formName){
    // list, only mimimal info
    return {
      icon: form.icon || undefined,
      iconSize: form.iconSize || "3x",
      iconColor: form.iconColor || undefined,
      overlayIcon: form.overlayIcon || undefined,
      overlayIconCircle: form.overlayIconCircle ?? true,
      overlayIconTransform: form.overlayIconTransform || undefined,
      overlayIconColor: form.overlayIconColor || undefined,
      overlayIconText: form.overlayIconText || undefined,
      overlayIconTextPosition: form.overlayIconTextPosition || undefined,
      overlayIconTextColor: form.overlayIconTextColor || undefined,
      image: form.image || '',
      name: form.name,
      categories: form.categories || [],
      description: form.description || '',
      tileClass: form.tileClass || '',
      order: form.order ?? Number.MAX_SAFE_INTEGER,
      // the chat assistant's allowlist and its button : read from this list (MCP list_forms,
      // the chat catalog), so they must survive the trimming to tile info
      enableForChat: form.enableForChat === true,
    };
  }
  else if(form.name == formName) {
    // validate the form and return
    return validatedForm(form);
  }
  // no match
  return null;
}


// The forms of a file, parsed, kept by the file's path, modification time and size : a file that
// did not change is not read and parsed again on every Form.load (every form list, every dynamic
// field's query). A changed file - a save, a repository pull, an edit on the volume - has another
// mtime or size, and is read again ; nothing has to invalidate this. Every caller gets a deep
// copy : the forms are changed downstream (defaults, vars, subforms). ytt renders from other files
// too, so with USE_YTT nothing is kept.
const parsedFiles = new Map();
const MAX_CACHED_FILES = 5000;

function cachedForms(formPath, key, read) {
  if (appConfig.useYtt) return read();
  const hit = parsedFiles.get(formPath);
  if (hit && hit.key === key) return cloneTagged(hit.forms, hit.key, formPath);
  const forms = read();
  if (parsedFiles.size >= MAX_CACHED_FILES) parsedFiles.delete(parsedFiles.keys().next().value);
  parsedFiles.set(formPath, { key, forms: structuredClone(forms) });
  return cloneTagged(forms, key, formPath);
}

// a copy of the file's forms, each tagged (not enumerable, so never saved nor sent) with where it
// comes from : the key its validation is kept under (validatedForm)
function cloneTagged(forms, key, formPath) {
  return structuredClone(forms).map((form, i) => {
    if (key && form && typeof form === "object") Object.defineProperty(form, "__cacheKey", { value: `${formPath}#${key}#${i}`, enumerable: false });
    return form;
  });
}

// A form's validation (AJV against the form schema, removedIn7), kept by its cache key : the same
// file content validates the same way. A deep copy each time, as above.
const validatedForms = new Map();
function validatedForm(form) {
  const key = form?.__cacheKey;
  if (!key) return Form.validateForm(form);
  const hit = validatedForms.get(key);
  if (hit) return structuredClone(hit);
  const valid = Form.validateForm(form);
  if (validatedForms.size >= MAX_CACHED_FILES * 4) validatedForms.delete(validatedForms.keys().next().value);
  validatedForms.set(key, structuredClone(valid));
  return valid;
}

/**
 * The forms of a file of a forms folder, each with its file as its source : kept by the text's
 * hash, a deep copy each time.
 *
 * Args:
 *   dir (object): the folder (formsFolders : { path, snap }).
 *   filename (string): the file, relative to it.
 *
 * Returns:
 *   object[]: the forms.
 *
 * Raises:
 *   Error: the file is not there, ytt failed, or it is not valid YAML.
 */
function getFormsFromFile(dir, filename){
  const formPath = path.join(dir.path, filename);
  let text;
  try {
    text = dir.snap.read(formPath);
  } catch (e) {
    throw new Error(`Failed to load '${formPlace(dir, filename)}'.`, { cause: e });
  }
  const key = crypto.createHash("sha256").update(text).digest("hex");
  return cachedForms(formPath, key, () => readFormsFile(dir, filename, text));
}

function readFormsFile(dir, filename, text){
  var rawData;
  if (appConfig.useYtt) {
    try{
      // processed with ytt, the lib folder beside the forms folder with it
      rawData = renderContent(text, path.join(dir.path, filename), dir, path.join(path.dirname(dir.path), "lib"));
    } catch (e) {
      throw new Error(`Failed to load '${formPlace(dir, filename)}' and process with ytt.`,{ cause: e });
    }
  } else {
    rawData = text;
  }

  logger.info(`merging file ${filename}`)
  try{
    const data = yaml.parse(rawData);
    var forms = [].concat(data || [])
    for(let form of forms){
      form.source = filename; // add source to the form
    }
    return forms;
  } catch (e) {
    throw new Error(`Failed to parse '${formPlace(dir, filename)}' as yaml.`, { cause: e });
  }  
}

// whether a user's roles reach a form (an admin reaches every one) : the Forms page's filter, and
// the designer's for a user without designAllForms (lib/designerForms.js)
Form.checkFormRole = (form, userRoles) => checkFormRole(form, userRoles)
function checkFormRole(form, userRoles) {
  if(!userRoles) {
    return true
  }
  if(userRoles.includes("admin")){
    return true
  }
  if(form.roles){
    for(var role of form.roles){
      if(userRoles.includes(role)){
        return true
      }
    }
  }
  return false
}

// ===========================================================================
// THE FORMS FOLDERS, AND A FORM NAME DEFINED TWICE
// ===========================================================================

/**
 * The folders the forms are read from, in the order they are read : each forms repository's (in
 * the order they were added, Repository.getFormsFolders), its forms/ folder when it has one, else
 * its root ; the local forms when no repository is used for forms. Each folder is a path in the
 * database (lib/contentFs.js), read through one snapshot shared by all of them.
 *
 * Returns:
 *   Promise<object[]>: [{ name (the repository, null for the local forms), path, dedicated (the
 *     folder holds forms only : a save may remove a file of a form deleted), snap }].
 */
async function formsFolders() {
  const repos = await Repository.getFormsFolders()
  if (!repos.length) {
    const snap = await new ContentSnapshot().load([{ kind: "forms" }])
    return [{ name: null, path: rootPath({ kind: "forms" }), dedicated: true, snap }]
  }
  const snap = await new ContentSnapshot().load(repos.map((r) => ({ repository: r.name })))
  return repos.map((r) => {
    const root = rootPath({ repository: r.name })
    const sub = `${root}/forms`
    return snap.exists(sub) ? { name: r.name, path: sub, dedicated: true, snap } : { name: r.name, path: root, dedicated: false, snap }
  })
}

/**
 * Where a form file is, as people read it : its repository and its path in it
 * (forms-ops/forms/deploy.yaml), or the local file.
 *
 * Args:
 *   dir (object): its folder (formsFolders).
 *   source (string): the file, relative to the folder.
 *
 * Returns:
 *   string: the place.
 */
function formPlace(dir, source) {
  // in the folder the repository reads as its root, as every path of it the app shows
  if (dir.name) return `${dir.name}/${path.posix.relative(rootPath({ repository: dir.name }), path.posix.join(dir.path, source))}`
  return source
}

/**
 * The notice of a form name defined twice : the copy used (the first read) and the one skipped.
 *
 * Args:
 *   name (string): the form.
 *   used (object): the copy used ({ place }).
 *   skipped (object): the copy skipped ({ place }).
 *
 * Returns:
 *   string: the notice.
 */
export function duplicateNotice(name, used, skipped) {
  return `Form '${name}' is defined twice: ${used.place} is used, ${skipped.place} is skipped (form names must be unique across forms repositories)`
}

/**
 * Every form of the folders, each with where it is, in the order they are read (the folders in
 * turn, the files of each sorted). A file a usage type of a repository owns, or any file giving a
 * type's key at its top level (credentials:, roles:, defaults: ... : lib/repoObjects/ownedPaths.js
 * formsSkipTest), is never read as forms : a form is a map with a type, and a repository holding
 * objects that serves its forms from its root would give each of them as a form that does not
 * validate.
 *
 * Args:
 *   formsdirs (object[]): the folders (formsFolders).
 *   warn (function): (message) => a warning (a folder that cannot be read).
 *   error (function): (message) => an error (a file that cannot be read or parsed).
 *
 * Returns:
 *   Promise<object[]>: [{ form, repository, place }].
 */
async function collectForms(formsdirs, warn, error) {
  const out = []
  // what the usage types own and the files giving a type's key, tested once for every folder
  const owned = await formsSkip()
  // when several forms repos exist, tag each form with the repo it came from so a save writes it
  // back there even if another repo has a same-named file
  const tagRepository = formsdirs.filter((d) => d.name).length > 1
  for (const formsdir of formsdirs) {
    const formsdirpath = formsdir.path
    // its yaml files in the database, sorted for a deterministic order
    const files = listFormFiles(formsdir, owned)
    if (!files.length) continue
    logger.debug(`Found ${files.length} form file(s) in '${formsdirpath}'`)
    for (const item of files) {
      logger.debug(`Loading forms from file ${item} in ${formsdirpath}`);
      try{
        const fileForms = getFormsFromFile(formsdir,item) // get the forms from the file, including subpaths
        // tag with the originating repository so a save writes it back there
        // (disambiguates same-named files across repos) ; only when needed
        if (tagRepository && formsdir.name) {
          for (const ff of fileForms) ff.repository = formsdir.name
        }
        const place = formPlace(formsdir, item)
        for (const form of fileForms) out.push({ form, repository: formsdir.name, dir: formsdir, place, file: item })
      }
      catch (e) {
        error(e.message);
      }
    }
  }
  return out
}

/**
 * What each form read is against the running version (lib/formEngine/appVersion.js copyStatuses) :
 * used, duplicate, otherVersion, replaced or invalid.
 *
 * Args:
 *   entries (object[]): the forms with where they are (collectForms), in the order read.
 *
 * Returns:
 *   string[]: per entry, by its index.
 */
function statusesOf(entries) {
  return copyStatuses(entries.map((e) => e.form), appVersion)
}

/**
 * The form names defined more than once across the forms folders : the copy used (the first
 * read, Form.load's) and each one skipped. Copies for other versions (appVersion) are not.
 *
 * Args:
 *   entries (object[]): the forms with where they are (collectForms).
 *
 * Returns:
 *   object[]: [{ name, used: { repository, place, roles }, skipped: { repository, place, roles },
 *     notice }].
 */
function duplicatesOf(entries) {
  // the copy each name resolves to, and the ones clashing with it (copyStatuses) : copies for
  // other versions of AnsibleForms (appVersion) are not duplicates
  const status = statusesOf(entries)
  const first = new Map()
  entries.forEach((e, i) => { if (status[i] === USED) first.set(e.form.name, e) })
  const out = []
  for (const [i, e] of entries.entries()) {
    const name = e.form?.name
    if (!name || status[i] !== DUPLICATE) continue
    const used = first.get(name)
    out.push({
      name,
      // the roles of each copy : a designer without designAllForms is told only of copies they reach
      used: { repository: used.repository, place: used.place, roles: used.form.roles || [] },
      skipped: { repository: e.repository, place: e.place, roles: e.form.roles || [] },
      notice: duplicateNotice(name, used, e),
    })
  }
  return out
}

/**
 * The form names a forms repository shares with another folder : for its page and its pull output.
 *
 * Args:
 *   repository (string): the repository ; none for every one.
 *
 * Returns:
 *   Promise<object[]>: the duplicates (duplicatesOf) it holds a copy of, used or skipped.
 */
Form.duplicates = async function(repository = null) {
  const all = duplicatesOf(await collectForms(await formsFolders(), () => {}, () => {}))
  return repository ? all.filter((d) => d.used.repository === repository || d.skipped.repository === repository) : all
}

/**
 * The lines a forms repository's pull output says of the form names it shares with another folder.
 *
 * Args:
 *   repository (string): the repository.
 *
 * Returns:
 *   Promise<string>: the lines, starting with a newline ; '' for none.
 */
Form.duplicateLines = async function(repository) {
  try {
    return (await Form.duplicates(repository)).map((d) => `\nWarning: ${d.notice}`).join("")
  } catch (e) {
    logger.debug(`Could not read the forms of repository '${repository}': ${e.message}`)
    return ""
  }
}

/**
 * The copies of a form the loader skips, by their file : a name a folder read before already
 * defines (duplicatesOf). The designer never sees them, so a save never sends them ; they are kept
 * in their files when the file is written again, as forms that do not load are (formsToKeep).
 *
 * Args:
 *   formsDirs (object[]): the forms folders, in the order they are read (formsFolders).
 *
 * Returns:
 *   Promise<object>: { skipped, unchecked } : each by the file's absolute path, the copies in it
 *     by their key (copyKey : the name, and its appVersion when it has one) - skipped, the
 *     duplicates ; unchecked, the copies this version does not load (appVersion), which the
 *     designer has as they are.
 */
async function skippedCopies(formsDirs) {
  const entries = await collectForms(formsDirs, () => {}, () => {})
  const status = statusesOf(entries)
  const skipped = new Map()
  const unchecked = new Map()
  for (const [i, e] of entries.entries()) {
    if (!e.form?.name || status[i] === USED) continue
    // a duplicate is skipped ; a copy for another version (appVersion) is not : the designer has
    // it, unvalidated (Form.load)
    const into = status[i] === DUPLICATE ? skipped : unchecked
    const abs = path.resolve(e.dir.path, e.file)
    if (!into.has(abs)) into.set(abs, new Set())
    into.get(abs).add(copyKey(e.form))
  }
  return { skipped, unchecked }
}

/**
 * Which paths are form files, as the loader reads them (formsFolders) : anything in a folder that
 * is the forms' own (a forms repository's forms folder, the staging folder, the local forms
 * folder, those two whether they are read now or not), and every yaml file of a forms repository serving its forms from its root. The
 * designer's other explorers (models/projectFiles.model.js) never write one : a form written there
 * skips every check of Form.save (its name, its roles, its validation, the forms hidden from a
 * designer).
 *
 * Returns:
 *   Promise<function>: (absolute path) => whether it is a form file, by the path as written and
 *     as the disk resolves it (links followed).
 */
Form.formsFileTest = async function() {
  const inside = (root, p) => {
    const rel = path.relative(root, p)
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel)
  }
  // the forms repositories' folders, and the staging and the local forms folders whether they are
  // read now or not (a file made there is a form once they are) ; a folder not configured holds none
  const folders = [...(await Repository.getFormsFolders()), { name: null, path: appConfig.formsStagingPath }, { name: null, path: appConfig.formsFolderPath }]
  const roots = folders.filter((d) => d.path).map((d) => ({ own: !d.name || !!d.staging || !!d.dedicated, paths: [path.resolve(d.path), realPathOf(d.path)] }))
  return (abs) => {
    const candidates = [path.resolve(abs), realPathOf(abs)]
    return roots.some((r) => candidates.some((p) => r.paths.some((root) => inside(root, p)) && (r.own || /\.(yaml|yml)$/i.test(p))))
  }
}

/**
 * The forms the loader leaves out because they do not load (no name aside : failing validation),
 * each the copy its name resolves to (a later copy of a name is a skipped one, duplicatesOf) : the
 * designer never receives them, a save keeps them (formsToKeep). A designer without designAllForms
 * is refused their names and their files when they are not theirs (lib/designerForms.js).
 *
 * Returns:
 *   Promise<object[]>: [{ form (as read), source (its file in its folder), repository (its
 *     repository, null for a local or the staging folder) }].
 */
Form.unloaded = async function() {
  const first = new Map()
  const entries = await collectForms(await formsFolders(), () => {}, () => {})
  // the copy each name resolves to for this version ; a copy for another version (appVersion) is
  // not validated by it, and the designer has it (Form.load)
  const status = statusesOf(entries)
  entries.forEach((e, i) => { if (status[i] === USED) first.set(e.form.name, e) })
  // validated as the loader validates them : a form that loads is answered from its cache
  const loads = (form) => {
    try {
      validatedForm(form)
      return true
    } catch {
      return false
    }
  }
  return [...first.values()].filter((e) => !loads(e.form)).map((e) => ({ form: e.form, source: e.file, repository: e.repository }))
}

/**
 * The error the loader records for a form failing validation : what a designer without
 * designAllForms is not shown of a form hidden from them (lib/designerForms.js).
 *
 * Args:
 *   name (string): the form.
 *   message (string): why it fails ; '' for the start every such error has.
 *
 * Returns:
 *   string: the error.
 */
Form.validationError = (name, message) => `Failed to validate form '${name}'.\r\n${message}`

/**
 * What a save says of a form name it cannot take, to a designer who is not told where it is.
 *
 * Args:
 *   name (string): the name.
 *
 * Returns:
 *   string: the message.
 */
Form.nameTaken = (name) => `The form name '${name}' is already taken`

/**
 * Refuses a save that would put a form new to its forms repository (or the staging folder) under
 * a name another forms repository already defines. A name twice in what is saved is refused
 * before, by assertUniqueFormNames. The copy the loader uses is saved where it is, as before.
 *
 * Args:
 *   groups (object[]): what is saved, by file ([{ dir (its folder), forms }]).
 *   formsDirs (object[]): the folders saved into.
 *   conceal (boolean): say only that the name is taken, not where (a designer without
 *     designAllForms : a copy may be one hidden from them).
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Errors.ConflictError: the names, and where each is already defined (a 409).
 */
async function assertNoDuplicateForms(groups, formsDirs, conceal = false) {
  // where each name is defined now, by folder
  const existing = await collectForms(formsDirs, () => {}, () => {})
  const clashes = []
  for (const g of groups) for (const f of g.forms || []) {
    // the copies of the name that could be loaded together with this one (appVersion : copies for
    // versions apart from each other do not clash)
    const copies = existing.filter((e) => e.form?.name === f.name && copiesClash(e.form, f))
    // in its own folder already (an edit, or a move to another file of it) : as before
    if (!copies.length || copies.some((e) => e.dir.path === g.dir?.path)) continue
    if (conceal) throw new Errors.ConflictError(Form.nameTaken(f.name))
    clashes.push(`'${f.name}' (already in ${copies.map((e) => e.place).join(", ")})`)
  }
  if (clashes.length) throw new Errors.ConflictError(`A form with this name already exists in another forms repository: ${clashes.join(", ")}. Form names must be unique across forms repositories.`)
}

// load the forms config
Form.load = async function(userRoles,formName='',loadFullConfig=false,baseOnly=false) {
  logger.debug(`Loading forms with userRoles=${userRoles}, formName=${formName}, loadFullConfig=${loadFullConfig}, baseOnly=${baseOnly}`)
  var errors = []
  var warnings = []

  function warn(message) {
    logger.warning(message);
    warnings.push(message);
  }
  function error(message) {
    logger.error(message);
    errors.push(message);
  }
  // let's load the base config
  const unvalidatedBase = await getBaseConfig();

  // a content-free config (an empty file, or one holding only comments) parses to
  // null, and a config that is not a yaml mapping parses to a scalar or an array :
  // reading categories/roles off that would throw a bare TypeError, so report it
  // as the config error it is
  if(!unvalidatedBase || typeof unvalidatedBase !== "object" || Array.isArray(unvalidatedBase)){
    const message = "The base config has no content. It must be a yaml mapping holding at least 'categories' and 'roles'."
    error(message)
    throw new Error(message)
  }

  // let's grab the base config and validate it, without it the app won't work
  var baseConfig = {
    categories: unvalidatedBase.categories || [],
    roles: unvalidatedBase.roles || [],
    constants: unvalidatedBase.constants || {}
  }
  // validate base config
  baseConfig = Form.validateConfig(baseConfig); // throws if not valid with the error messages
  logger.debug("Base config validated against schema")

  // just interested in the base config, no forms needed
  if(baseOnly){
    // if we only want the base config, return it now
    logger.debug("Returning base config only, no forms requested")
    return baseConfig;
  }

  baseConfig.forms = []; // initialize forms array  


  // Forms in the base config (the old forms.yaml layout) are no longer loaded since 7.0.0 :
  // every form lives in its own file in the forms folder. Say so, rather than silently
  // showing an empty form list.
  if (unvalidatedBase.forms !== undefined && unvalidatedBase.forms !== null && !(Array.isArray(unvalidatedBase.forms) && unvalidatedBase.forms.length === 0)) {
    error("The base config has a 'forms' section. Since 7.0.0 forms are no longer read from the base config - move each form to its own file in the forms folder (FORMS_FOLDER_PATH).")
  }
  // the forms folders with their repository name, in the order they are read (formsFolders) : the
  // forms repositories in the order they were added ; or the local forms
  const formsdirs = await formsFolders()
  logger.debug(`Loading forms from ${formsdirs.length} folder(s): ${formsdirs.map(d => d.path).join(", ")}`)
  // every form of the folders, with where it is, in the order they are read
  const entries = await collectForms(formsdirs, warn, error)
  // what each copy is for this version of AnsibleForms (appVersion, lib/formEngine/appVersion.js) :
  // a name resolves to its copy used ; a copy for another version, or replaced by a copy with a
  // range, is not loaded (the designer has it, unvalidated : this version cannot check it)
  const status = statusesOf(entries)
  // the forms a subform is looked up in : the copies used
  var unvalidatedForms = entries.filter((e, i) => status[i] === USED || !e.form?.name).map((e) => e.form);
  // the first copy of each name : the one used, named when another copy is skipped
  const firstOf = new Map()
  entries.forEach((e, i) => { if (status[i] === USED) firstOf.set(e.form.name, e) })

  // Process all collected forms
  for (const [index, entry] of entries.entries()) {
      const f = entry.form
      var form = null; // initialize form
      if(!f?.name){
        error(`Form found with no name.`)
        continue // skip this form, but keep loading the rest
      }
      if(formName && f.name != formName){
        logger.debug(`Skipping form ${f.name}, not requested.`)
        continue // skip this form if it is not the one we are looking for
      }
      // subform type forms are not standalone forms; they are only consumed
      // by "list" / "yaml" fields through the dedicated subform endpoint.
      // Hide them from the runtime form list (tiles) and from regular form
      // lookups, but keep them visible to the designer (loadFullConfig=true)
      // so they can be edited natively alongside their parent forms.
      if(!formName && !loadFullConfig && f.type === "subform"){
        logger.debug(`Skipping subform ${f.name} from form list.`)
        continue
      }
      if(status[index] === DUPLICATE){
        // both copies named : the one used (the first read : its repository added first) and
        // the one skipped
        warn(duplicateNotice(f.name, firstOf.get(f.name), entry))
        continue
      }
      if(status[index] !== USED){
        // a copy for another version (appVersion), replaced by a copy with a range, or with a
        // range that is not one : not loaded. The designer has it as it is, not validated : it
        // edits and saves it, warned that this version cannot check it
        if(status[index] === "invalid") error(`Form '${f.name}': its appVersion '${f.appVersion}' is not a version range (like >=7.9, <8 or 7.9.x) ; no version of AnsibleForms loads it`)
        else logger.debug(`Form '${f.name}' (${f.appVersion ? `appVersion ${f.appVersion}` : "no appVersion"}) is not for AnsibleForms ${appVersion} : not loaded`)
        if(loadFullConfig && !formName && checkFormRole(f,userRoles)) baseConfig.forms.push(structuredClone(f))
        continue
      }
      // The name is claimed BEFORE the role check, so a name resolves to exactly one
      // definition - the first in walk order - on every path.
      //
      // It used to be claimed after, which made the two ways through this loop disagree.
      // With two files defining `Deploy`, the first restricted to `ops` and the second to
      // `default`, any user got: the LIST path skipped copy 1 without registering the
      // name, so copy 2 passed the duplicate check and the tile appeared; the SINGLE-form
      // path hit copy 1 first and threw AccessDenied, so copy 2 was never reached. The
      // form was listed and then failed to open. Claiming the name first makes both paths
      // answer "denied", and the designer edits the same copy the loader resolves.
      // (firstOf holds the copy this name resolves to, set above for every name)
      if(!checkFormRole(f,userRoles)){
        logger.debug(`User has no access to form ${f.name}.`)
        if(formName) { // if we are looking for a specific form, and no access, throw an error
          throw new Errors.AccessDeniedError(`Access denied to form ${f.name}.`); 
        } 
        continue // skip this form if user has no access to it
      }
      
      logger.debug(`adding form ${f.name}`)
      try{
        form = getFormInfo(f,formName,loadFullConfig); // retreive only the necessary form info
      } catch (e) {
        // convert e to proper string
        error(Form.validationError(f.name, e.message));
      }  
      if(form){
        // a form running its playbook from its own repository (playbookRepository: __self__) :
        // that repository's name, so the launch runs from its root
        if(formName && !loadFullConfig) resolveSelfRepository(form, entry.repository, error)
        // Load varsFiles if this is a single form request and varsFiles is defined
        if(formName && form.varsFiles){
          logger.debug(`Loading varsFiles for form ${f.name}`);
          try {
            const loaded = await loadVarsFiles(form.varsFiles);
            form.vars = loaded.vars;
            // A varsFile that could not be read is not a detail: the form still renders,
            // but $vars.* is empty and the job runs with the wrong extravars. Say so.
            for (const p of loaded.problems) {
              error(`Form '${f.name}': ${p}`);
            }
          } catch (e) {
            error(`Failed to load varsFiles for form '${f.name}'.\r\n${e.message}`);
          }
        }
        // When loading a single form, inline every subform referenced by a
        // "list" field (recursively) so the client has a self-contained
        // definition and no extra API calls are required. Authorization is
        // implicit: we already validated the caller has access to this form,
        // and subforms can only be reached through that form's field tree.
        if(formName){
          form.subforms = collectSubformsForForm(form, unvalidatedForms, errors)
        }
        // the repository the form is in, as its fields read it ($(__repository__.name), .path) :
        // its subforms (list rows, wizard steps) read the same
        if(formName && !loadFullConfig) attachOwnRepository(form, entry.repository)
        baseConfig.forms.push(form);   // merge the form into the base forms
        // if we are loading full config, we can return the form right away
        if(formName){
          baseConfig.errors = errors; // add errors to the base config
          baseConfig.warnings = warnings; // add warnings to the base config
          return baseConfig // exit early if we found the form we are looking for
        }                
      }
    }

  baseConfig.errors = errors; // add errors to the base config
  baseConfig.warnings = warnings; // add warnings to the base config
  return baseConfig; // return the base config with the forms
};

/**
 * A form naming its own repository as its playbook's (playbookRepository: __self__, on the form or
 * on a step) : the repository the form is read from. A form in no repository (the local forms
 * folder, the staging folder) keeps __self__, and its launch is refused (Repository.playbookRepositoryRoot).
 *
 * Args:
 *   form (object): the form, as it runs (changed in place).
 *   repository (string|null): the repository the form is read from ; null : none.
 *   error (function): (message) => a load error.
 */
export function resolveSelfRepository(form, repository, error = () => {}) {
  const resolve = (holder) => {
    if (holder?.playbookRepository !== SELF_REPOSITORY) return
    if (repository) holder.playbookRepository = repository
    else error(`Form '${form.name}': playbookRepository ${SELF_REPOSITORY} names the repository the form is in, and the form is in none`)
  }
  resolve(form)
  for (const step of Array.isArray(form?.steps) ? form.steps : []) resolve(step)
}

/**
 * The repository a form is in, as its fields read it with $(__repository__.name) and
 * $(__repository__.path) : its name and its folder on the server. A form in no repository (the
 * local forms folder, the staging folder) reads both empty. Its subforms (list rows, wizard steps)
 * read the form's.
 *
 * Args:
 *   form (object): the form, as it runs, with its subforms inlined (changed in place).
 *   repository (string|null): the repository the form is read from ; null : none.
 */
export function attachOwnRepository(form, repository) {
  // its folder : the one the repository reads as its root (its whole checkout without one)
  const own = { name: repository || "", path: repository ? path.resolve(Repo.folderOf(repository)) : "" }
  form.ownRepository = own
  for (const sub of Array.isArray(form.subforms) ? form.subforms : []) if (sub && typeof sub === "object") sub.ownRepository = own
}

// Walk a field tree and collect every subform name referenced by a "list"
// field. Recurses into subform definitions as well so we pick up nested
// lists. `visited` guards against cycles (A -> B -> A).
function collectSubformNames(fields, unvalidated, collected, visited){
  if(!Array.isArray(fields)) return
  for(const field of fields){
    if((field?.type === "list" || field?.type === "yaml") && field?.subform){
      const name = field.subform
      if(!visited.has(name)){
        visited.add(name)
        collected.add(name)
        const sub = unvalidated.find(f => f.name === name && f.type === "subform")
        if(sub){
          collectSubformNames(sub.fields, unvalidated, collected, visited)
        }
      }
    }
    // multistep forms nest fields under step objects
    if(Array.isArray(field?.fields)){
      collectSubformNames(field.fields, unvalidated, collected, visited)
    }
  }
}

// Given a validated parent form, return the array of validated subform
// definitions referenced by its list fields (recursively). Missing subforms
// produce an error entry but do not throw, so the form itself can still be
// rendered (the client will show a placeholder).
/**
 * The subforms a form uses, by name : its list and yaml fields' (recursively) and its wizard steps'.
 *
 * Args:
 *   parentForm (object): the form.
 *   unvalidated (object[]): every form, as read.
 *
 * Returns:
 *   Set<string>: the subforms' names.
 */
function subformNamesOf(parentForm, unvalidated){
  const names = new Set()
  const visited = new Set()
  collectSubformNames(parentForm?.fields, unvalidated, names, visited)
  // wizard steps reference subforms by name too
  if(Array.isArray(parentForm?.wizard)){
    for(const step of parentForm.wizard){
      if(step?.subform && !visited.has(step.subform)){
        visited.add(step.subform)
        names.add(step.subform)
        const sub = unvalidated.find(f => f.name === step.subform && f.type === "subform")
        if(sub){
          collectSubformNames(sub.fields, unvalidated, names, visited)
        }
      }
    }
  }
  return names
}
Form.subformNamesOf = subformNamesOf

function collectSubformsForForm(parentForm, unvalidated, errors){
  const names = subformNamesOf(parentForm, unvalidated)
  const result = []
  for(const name of names){
    const raw = unvalidated.find(f => f.name === name && f.type === "subform")
    if(!raw){
      errors.push(`Subform '${name}' referenced by form '${parentForm.name}' was not found.`)
      continue
    }
    try{
      result.push(Form.validateForm(raw))
    } catch (e) {
      errors.push(`Failed to validate subform '${name}'.\r\n${e.message}`)
    }
  }
  return result
}

/**
 * The backups the Designer can restore from : the app's backups (Settings > Backups) holding its
 * local files (lib/contentBackup.js), the latest first.
 *
 * Returns:
 *   object[]: [{ file (the backup folder's name), date, description }].
 */
Form.backups = function() {
  return contentBackups()
}
/**
 * Reject duplicate role names.
 *
 * ajv has no "unique by property", and this is a privilege escalation rather than a typo:
 * getRolesAndOptions applies EVERY matching entry, so a second `- name: admin` grants
 * admin to that entry's groups too - while the roles editor, the designer and the audit
 * delta all key roles by name and only ever show one of them.
 *
 * Shared by validateConfig AND validate. It used to live inline in validateConfig only,
 * under a comment claiming every write path was covered - but Form.save (the DESIGNER
 * path, and POST /api/v2/config/check) goes through Form.validate, which had no such
 * check. So the designer happily saved a config that the next Form.load then refused,
 * 500ing every config endpoint and - until the user.model fix - hanging every login.
 */
function assertNoDuplicateRoles(obj){
  const seen = new Set()
  const duplicates = new Set()
  for(const role of (Array.isArray(obj?.roles) ? obj.roles : [])){
    const name = typeof role?.name === 'string' ? role.name.trim() : null
    if(name === null) continue
    if(seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  if(duplicates.size > 0){
    const message = `Duplicate role name(s): ${[...duplicates].join(", ")}. Each role must appear once.`
    logger.error(message)
    throw new Error(message)
  }
}

/**
 * Refuse a config that has lost the admin or the default role.
 *
 * The server derives admin rights from the role NAMED admin, and the schema requires a default
 * role : a save without one of them locks every administrator out, or breaks every config load.
 * The roles page greys them out, but the config can be written from the designer, the API or a
 * hand-edited YAML posted to the settings - so the save refuses it, whoever sends it.
 *
 * Checked on the saves only (Form.validate, the settings' config_yaml), never on the load : an
 * install whose config already lacks one keeps starting, and can be repaired from the pages.
 *
 * Args:
 *   obj (object): the config about to be saved ({ roles: [...] }).
 *
 * Raises:
 *   Error: a required role is missing.
 */
Form.assertRequiredRoles = function(obj){
  if(!Array.isArray(obj?.roles)) return
  const names = new Set(obj.roles.map(r => (typeof r?.name === 'string' ? r.name.trim() : '')))
  // the role every user has : default, or public its old name - one of them, not both
  const missing = ['admin'].filter(n => !names.has(n))
  if (!names.has('default') && !names.has('public')) missing.push('default')
  if(missing.length > 0){
    const message = `The role(s) ${missing.join(", ")} cannot be deleted: the app needs them.`
    logger.error(message)
    throw new Error(message)
  }
  assertOneEveryoneRole(obj.roles)
}

Form.validateConfig = function(obj){
  if(obj){
    logger.debug("validating base against schema")
    // default and public (its old name) are one role : not both
    assertOneEveryoneRole(obj.roles)
    const validate = ajv.compile(baseSchema)
    const valid = validate(obj)

    if (!valid){
      var ajvMessages = AJVErrorParser.parseErrors(validate.errors)
      ajvMessages=ajvMessages.map(x => {
        try{
          var tmp=`${x}`
          var category
          var role
          category = Helpers.friendlyAJVError(tmp,"categories","Category",obj.categories)
          if(category.changed){
            return category.value
          }
          role = Helpers.friendlyAJVError(tmp,"roles","Role",obj.roles)
          if(role.changed){
            return role.value
          }        
        }catch(e){
          logger.error(e)
          return x
        }     
        return tmp
      })
      logger.error(ajvMessages)
      throw new Error(`${ajvMessages.join("\r\n")}`)
    }else{
      // JSON Schema cannot express "unique by property", so duplicate role names get
      // past ajv - and they are a privilege escalation, not a cosmetic problem :
      // getRolesAndOptions iterates EVERY entry (user.model.js), so a second
      // `- name: admin` with different groups grants admin to those groups, while the
      // roles editor and the audit delta both key roles by name and only ever see one
      // of the two. Reject it here so every write path is covered (designer, config
      // editor, import, and a hand-edited file).
      assertNoDuplicateRoles(obj)
      logger.debug("Valid base")
      return obj
    }

  }
}
// What 7.0.0 removed, said in one line each : the schema alone answers a removed field type
// with a page of "must match exactly one schema" (it tries every other type and reports why
// each one does not fit), which hides the one thing to change.
const REMOVED_IN_7 = 'removed in 7.0.0, see https://ansibleforms.com/upgrade-7'
export function removedIn7(form){
  const found = []
  if (form && typeof form === 'object') {
    if (form.disableRelaunch !== undefined) found.push(`Form '${form.name}': disableRelaunch was ${REMOVED_IN_7} - use allowRelaunch: false`)
    for (const f of Array.isArray(form.fields) ? form.fields : []) {
      if (!f || typeof f !== 'object') continue
      if (f.type === 'table' || f.tableFields !== undefined) found.push(`Field '${f.name}': the table field was ${REMOVED_IN_7} - use a list field with a subform`)
      if (f.noOutput !== undefined) found.push(`Field '${f.name}': noOutput was ${REMOVED_IN_7} - use output: false`)
    }
  }
  return found
}
// Deprecated in 7.0.0, removed in 8.0.0 (DEPRECATED.md). hasApproval is accepted by the
// schema on a form and on a step, but nothing reads it : a form that sets it gets no
// approval point from it. The approval point is the approval property.
const DEPRECATED_IN_7 = 'deprecated since 7 and removed in 8'
export function deprecatedIn7_3(form){
  const found = []
  if (form && typeof form === 'object') {
    if (form.hasApproval !== undefined) found.push(`Form '${form.name}': hasApproval is ${DEPRECATED_IN_7} - it has no effect, an approval point is set with approval`)
    for (const s of Array.isArray(form.steps) ? form.steps : []) {
      if (s && typeof s === 'object' && s.hasApproval !== undefined) found.push(`Step '${s.name}' of form '${form.name}': hasApproval is ${DEPRECATED_IN_7} - it has no effect, an approval point is set with approval`)
    }
  }
  return found
}
// Deprecated in 7.0.0, removed in 8.0.0 (DEPRECATED.md) : a multistep form. A workflow does what
// it does - nodes on any runner (runner), a condition (if_extra_var), a step's own values
// (extra_vars_key), approval nodes - and more. Until 8 a multistep runs as it did ; the log says
// so once per form, not on every read of it.
const warnedMultistep = new Set()
export function deprecatedMultistep(form){
  if (form?.type !== 'multistep') return null
  return `Form '${form.name}': type multistep is ${DEPRECATED_IN_7} - use type workflow (Designer > Workflows), whose nodes run on any runner, with a condition (if_extra_var) and their own values (extra_vars_key)`
}
/**
 * The notification channels a form names (its notifications, its approval, its steps') :
 * channels: [...] of Connections > Notifications.
 *
 * Args:
 *   form (object): the form.
 *
 * Returns:
 *   string[]: the names, each once.
 */
export function channelsOfForm(form){
  const names = []
  const add = (list) => { if (Array.isArray(list)) names.push(...list.filter((n) => typeof n === 'string' && n.trim())) }
  if (form && typeof form === 'object') {
    add(form.notifications?.channels)
    add(form.approval?.channels)
    for (const s of Array.isArray(form.steps) ? form.steps : []) {
      add(s?.notifications?.channels)
      add(s?.approval?.channels)
    }
  }
  return [...new Set(names)]
}
// A form naming a channel that is not there (Connections > Notifications) : said in the log, once
// per form and name - never an error, the notification skips it when it is sent
const warnedChannels = new Set()
async function warnUnknownChannels(form){
  const names = channelsOfForm(form).filter((n) => !warnedChannels.has(`${form.name}\u0000${n}`))
  if (!names.length) return
  try {
    const { default: NotificationChannel } = await import('./notificationChannel.model.js')
    const known = new Set((await NotificationChannel.findAll()).map((c) => c.name))
    for (const name of names) {
      if (known.has(name)) continue
      warnedChannels.add(`${form.name}\u0000${name}`)
      logger.warning(`Form '${form.name}' names the notification channel '${name}', which is not there (Connections > Notifications): its notifications skip it`)
    }
  } catch (e) {
    logger.debug(`The notification channels of form '${form.name}' could not be checked: ${e.message}`)
  }
}
Form.validateForm = function(obj){
  if(obj){
    // not awaited : a check against the database, its outcome a log line
    warnUnknownChannels(obj)
    const multistep = deprecatedMultistep(obj)
    if (multistep && !warnedMultistep.has(obj.name)) {
      warnedMultistep.add(obj.name)
      logger.warning(multistep)
    }

    const removed = removedIn7(obj)
    if (removed.length) {
      logger.error(removed)
      throw new Error(removed.join("\r\n"))
    }
    for (const line of deprecatedIn7_3(obj)) logger.warning(line)
    logger.debug("validating form against schema")
    const validate = ajv.compile(formSchema)
    const valid = validate(obj)
    if (!valid){
      var ajvMessages = AJVErrorParser.parseErrors(validate.errors)
      ajvMessages=ajvMessages.map(x => {
        try{
          var tmp=`${x}`
          var field
          field = Helpers.friendlyAJVError(tmp,"fields","Field",obj.fields)
          if(field.changed){
            tmp = field.value
          }
        }catch(e){
          logger.error(e)
          return x
        }     
        return tmp
      })
      logger.error(ajvMessages)
      throw new Error(`${ajvMessages.join("\r\n")}`)
    }else{
      logger.debug("Validated")
      return obj
    }
  }
}
// options.skipUnchecked : the copies this version does not load (appVersion : another version's,
// replaced by a copy with a range, a range that is not one) are left out of the check - this version
// cannot know what another one accepts ; the designer saves them as they are, warned
Form.validate = function(forms, options = {}){
  if(forms && options.skipUnchecked && Array.isArray(forms.forms)){
    const status = copyStatuses(forms.forms, appVersion)
    const checked = forms.forms.filter((f, i) => status[i] === undefined || status[i] === USED || status[i] === DUPLICATE)
    const skipped = forms.forms.length - checked.length
    if (skipped) logger.info(`${skipped} form(s) not for AnsibleForms ${appVersion} (appVersion) : saved as they are, not validated`)
    // the forms checked are the same objects : what the check sets on them stays
    Form.validate({ ...forms, forms: checked })
    return forms
  }
  if(forms){
    logger.debug("validating the config and forms against the schema")
    // the designer saves through here ; see assertNoDuplicateRoles and assertRequiredRoles
    assertNoDuplicateRoles(forms)
    Form.assertRequiredRoles(forms)
    const validate = ajv.compile(formsSchema)
    const valid = validate(forms)
    if (!valid){
      var ajvMessages = AJVErrorParser.parseErrors(validate.errors)
      ajvMessages=ajvMessages.map(x => {
        try{
          var tmp=`${x}`
          var form
          var field
          var category
          var role
          category = Helpers.friendlyAJVError(tmp,"categories","Category",forms.categories)
          if(category.changed){
            return category.value
          }
          role = Helpers.friendlyAJVError(tmp,"roles","Role",forms.roles)
          if(role.changed){
            return role.value
          }        
          form = Helpers.friendlyAJVError(tmp,"forms","Form",forms.forms)
          if(form.changed){
            tmp = form.value
            field = Helpers.friendlyAJVError(tmp,"fields","Field",forms.forms[form.index].fields)
            if(field.changed){
              tmp = field.value
            }
          }   
        }catch(e){
          logger.error(e)
          return x
        }     

        return tmp

      })
      logger.error(ajvMessages)
      throw new Error(`${ajvMessages.join("\r\n")}`)
    }else{
      logger.debug("Config and forms are valid")
      return forms
    }
  }
}
Form.parse = function(data){
  var formsConfig
  try{
    logger.info("Parsing yaml data")
    formsConfig = yaml.parse(data.forms,{prettyErrors:true})
  }catch(err){
    logger.error("Error: ", err)
    throw new Error(Helpers.getError(err,"Failed to parse yaml"), { cause: err })
  }
  return formsConfig
}
/**
 * Refuses a designer save that names the same form twice.
 *
 * The loader keeps the first form of a name and skips the others (Form.load), so a
 * second form of the same name would be written and then never be seen again : the
 * designer would show the first one, and the edit made to the second one would be lost
 * on the next save. JSON Schema cannot say "unique by property", so it is checked here. Copies of
 * a name for other versions of AnsibleForms (appVersion) that never apply together are allowed.
 *
 * Args:
 *   forms (object[]): the forms of the save.
 *
 * Raises:
 *   Errors.ConflictError: a form name is used more than once (409).
 */
function assertUniqueFormNames(forms){
  // copies of a name for versions apart from each other (appVersion) are allowed : only copies one
  // version could load together clash (lib/formEngine/appVersion.js clashingCopies)
  const list = (Array.isArray(forms) ? forms : []).filter((form) => typeof form?.name === 'string')
  const duplicates = new Set(clashingCopies(list).map((i) => list[i].name))
  if (duplicates.size > 0) {
    throw new Errors.ConflictError(`A form named ${[...duplicates].map(n => `'${n}'`).join(", ")} already exists ; every form needs a name of its own`)
  }
}

// options.conceal : a refused name is said taken, never where it is (a designer without
// designAllForms, lib/designerForms.js) ; options.homes : { categories, constants : { name: file } },
// the file of its repository the designer puts each in (lib/configKeys.js writeItemsAcross)
Form.save = async function(data, options = {}){
  // The checks of what the user sent come first, and each answers as the user's mistake
  // (lib/errors.js) : the controller turns them into a 400 or a 409 with their message,
  // where a plain Error became a 500 that read as a broken server.
  var formsConfig
  try {
    formsConfig = Form.parse(data)
    formsConfig = Form.validate(formsConfig, { skipUnchecked: true })
  } catch (err) {
    if (err instanceof Errors.ApiError) throw err
    throw new Errors.BadRequestError(Helpers.getError(err))
  }
  assertUniqueFormNames(formsConfig.forms)
  const { formsDirs, repoNames, keySources: keySourcesHeld } = await getSaveTargets()
  // the configuration served now : a key is written only when the save changes it (the designer
  // sends every key with each save of a form) (lib/configKeys.js)
  const served = await getBaseConfig().catch(() => undefined)
  // a key changed that cannot be written (its repository not cloned, its file a ytt template) :
  // refused before anything is written
  assertKeysWritable(formsConfig, keySourcesHeld, served, options.homes)
  logger.info(`Saving forms to ${formsDirs.map(d => d.path).join(", ")}`)
  var groups={}  // key "<repository>\0<source>" -> { repository, source, forms:[] }

  // filter source-forms out of forms and group them by their physical file :
  // (repository, source). The repository field (set on load when several forms
  // repos exist) keeps a form in its own repo even when another repo holds a
  // file of the same name ; it is internal and stripped before writing.
  // every form lives in a file of its own (7.0.0) : one without a file is refused rather
  // than written into the base config
  const homeless = (formsConfig.forms || []).filter(item => !item.source).map(item => item.name || '(no name)')
  if (homeless.length) {
    throw new Errors.BadRequestError(`Every form must be saved to a file in the forms folder ; not in a file: ${homeless.join(", ")}`)
  }
  formsConfig.forms = formsConfig.forms.filter(item => {
    var src = item.source
    if(src){
      const repo = item.repository ?? null
      const key = (repo ?? '') + '\0' + src
      if(!groups[key]) groups[key] = { repository: repo, source: src, forms: [] }
      groups[key].forms.push(item)
      return false
    }else{
      return true
    }
  })

  // a form 'source' is client-controlled ; reject any that would escape its
  // forms folder (path traversal / absolute path) before it is used as a path.
  // No '..' part at all : the folder it is joined to may be a repository's root, where
  // '../other/roles.yaml' reached the next repository's files
  for (const g of Object.values(groups)) {
    if (g.source.includes("\0") || path.isAbsolute(g.source) || path.win32.isAbsolute(g.source) || g.source.split(/[\\/]/).some((seg) => seg === ".." || seg.startsWith(".")) || !path.posix.normalize(g.source.replace(/\\/g, "/")).replace(/^\.\//, "")) {
      throw new Errors.BadRequestError(`Invalid form source '${g.source}': must be a path inside the forms folder`)
    }
  }

  // the folders other usages own inside a forms repository serving its forms from its root : its
  // playbooks folder, its vars folder (Repository.getAnsiblePath, getVarsFilesPath)
  const otherFolders = formsDirs.some((d) => d.name && !d.dedicated)
    ? [await Repository.getAnsiblePath(), await Repository.getVarsFilesPath()].filter(Boolean).map((f) => path.resolve(f))
    : []

  // resolve the target folder per group : its own repository, then the folder holding the file,
  // then the first forms repository (the local forms when none)
  for (const g of Object.values(groups)) {
    g.dir = resolveTargetDir(g.repository, g.source, formsDirs, (d, src) => d.snap.exists(path.join(d.path, src)))
    for (const d of [g.dir]) {
      const target = path.join(d.path, g.source)
      // its place in the repository's working tree, where the disk's checks are made
      const disk = diskPathOf(target)
      // a file a usage type of a repository owns (a file giving roles:, credentials:, general:
      // ... of a repository holding them : lib/repoObjects/ownedPaths.js), in whichever
      // repository the file really lands (links followed) : never written as a forms file
      const owner = disk ? await findOwner(disk) : null
      if (owner) throw new Errors.ConflictError(`The form file '${g.source}' belongs to the ${owner.label} of repository '${owner.repository}': save the form to another file`)
      // the playbooks or the vars files of a repository serving its forms from its root, or a file
      // there holding no form (a playbook, an inventory) : not the forms', saving a form named
      // like one of its plays would replace it. A forms folder of its own holds forms only.
      if (!d.name || d.dedicated) continue
      if (otherFolders.some((f) => isInside(Repo.folderOf(d.name), f) && (isInside(f, disk) || isInside(f, realPathOf(disk))))) {
        throw new Errors.ConflictError(`The form file '${g.source}' is in the playbooks or the vars files folder: save the form to another file`)
      }
      const onDisk = d.snap.exists(target) ? readFileForms(d.snap.read(target), g.source) : null
      if (onDisk?.forms.length && !onDisk.forms.some((f) => f.isForm)) {
        throw new Errors.ConflictError(`The file '${g.source}' holds no forms: save the form to another file`)
      }
    }
  }

  // a form name defined twice, or new here and already another forms repository's : refused
  await assertNoDuplicateForms(Object.values(groups), formsDirs, options.conceal)

  // repository and source are internal placement fields : never write them to a form file or config
  // source is re-stamped from the filename on load ; repository pins a form to its repo
  for (const g of Object.values(groups)) for (const f of g.forms) { delete f.repository; delete f.source; }
  formsConfig.forms.forEach(f => { delete f.repository; delete f.source; })

  // lock the working trees for the duration of the write so a concurrent
  // pull/sync/clone/reset can't run git on the same files (issue #414). All-or-
  // nothing : a failed claim rolls back the ones already taken and throws a
  // 'busy, try again' error before anything is written.
  const held = await claimAllOrRollback(repoNames,
    name => Repository.claimForWrite(name),
    (name, token) => Repository.releaseWrite(name, token))

  try {
    // every form name the save is writing, across ALL folders - a file is only a deletion
    // candidate when none of the names it defines survive anywhere
    const savedFormNames = new Set(
      Object.values(groups).flatMap(g => (g.forms || []).map(f => f?.name)).filter(Boolean)
    )
    // the copies the loader skipped (a form name another forms folder defines first) : never in
    // the payload, so a file holding one with other forms would lose it when written again ; kept
    const { skipped, unchecked: uncheckedOnDisk } = await skippedCopies(formsDirs)
    // the copies this version does not load (appVersion), by their key : saved without the check
    // of a form that loads
    const savedStatus = copyStatuses(Object.values(groups).flatMap(g => g.forms || []), appVersion)
    const unchecked = new Set(Object.values(groups).flatMap(g => g.forms || [])
      .filter((f, i) => savedStatus[i] !== undefined && savedStatus[i] !== USED && savedStatus[i] !== DUPLICATE)
      .map(f => copyKey(f)))
    // what the usage types own, and the files giving a type's key : never a candidate for removal,
    // as the loader never reads them
    const owned = await formsSkip()
    // the snapshot every forms folder is read through : the files edited, saved at the end
    const snap = formsDirs[0].snap
    for (const dirEntry of formsDirs) {
      const dirGroups = Object.values(groups).filter(g => g.dir === dirEntry)
      const dirFiles = dirGroups.map(g => g.source)
      // write the surviving form files FIRST, then delete the leftovers : a crash
      // mid-write then leaves the old files intact (no hole) rather than a folder
      // that was emptied before the replacements were written.
      for (const g of dirGroups) {
        const target = path.join(dirEntry.path, g.source)
        const forms = g.forms
        // the forms of this file the designer never received (no name, failing validation)
        // are written back as they were, in their places : saving another form of the file
        // must not drop them (formsToKeep)
        let kept = []
        if (snap.exists(target)) {
          const onDisk = readFileForms(snap.read(target), g.source)
          if (onDisk === null) {
            // the loader left the whole file out, so none of its forms were in the designer :
            // writing over it would lose them all
            throw new Errors.BadRequestError(`The file '${g.source}' cannot be read as forms ; fix it, or save the form to another file`)
          }
          // the skipped copy of a form name another forms repository defines first : the designer
          // never had it either, so it stays as it is, in its place, like a form that does not load
          const skippedHere = skipped.get(path.resolve(target))
          if (skippedHere?.size) {
            for (const f of onDisk.forms) if (f.key && skippedHere.has(f.key)) f.notLoaded = true
          }
          // a copy this version does not load (appVersion) : the designer had it, unvalidated
          const uncheckedHere = uncheckedOnDisk.get(path.resolve(target))
          if (uncheckedHere?.size) {
            for (const f of onDisk.forms) if (f.key && uncheckedHere.has(f.key)) f.notLoaded = false
          }
          // the copies saved, by their key (the name, and its appVersion : copies for other
          // versions of a name are told apart)
          const savedNames = new Set(forms.map(f => copyKey(f)).filter(Boolean))
          // a form the designer never received, sent now : it is that form, edited. It must
          // load once saved, or the save is refused with the reason
          for (const f of onDisk.forms.filter(x => x.notLoaded && x.key && savedNames.has(x.key))) {
            const sent = forms.find(x => copyKey(x) === f.key)
            if (unchecked.has(f.key)) continue
            try {
              Form.validateForm({ ...structuredClone(sent), source: g.source })
            } catch (e) {
              throw new Errors.BadRequestError(`Form '${f.name}' is not valid: ${Helpers.getError(e)}`)
            }
          }
          kept = formsToKeep(onDisk, savedNames)
          if (kept.length) logger.info(`Keeping ${kept.map(k => k.name ? `'${k.name}'` : '(a form with no name)').join(", ")} in '${target}' as it was : it does not load or is a skipped duplicate, so the designer never had it`)
        }
        logger.debug(`saving ${forms.length==1 ? `single form '${forms[0].name}'` : `forms ${forms.map(x => x.name)}`} to '${target}'`)
        // step 1 : the file's text as the save makes it, and the one it has now (null : a new file)
        const next = formsFileText(forms, kept)
        const before = snap.exists(target) ? snap.read(target) : null
        // step 2 : a file whose forms the save does not change is not written at all : its text,
        // its comments and its start stay as they are
        if (before !== null && sameYaml(before, next)) continue
        // step 3 : written, starting with the document start marker (---), given it when it has
        // none : the save changes the file (savedYamlText)
        snap.write(target, savedYamlText(next, before));
      }
      // a dedicated forms folder (the local forms, a repository's forms/) is fully managed : the
      // yaml files of deleted forms are removed ; a repository ROOT serving forms can hold
      // unrelated yaml files, there nothing is ever deleted.
      // dirEntry.dedicated, NOT the basename : a repository named 'forms' has a ROOT path
      // ending in /forms, which the old test could not tell from a dedicated subfolder.
      if (dirEntry.dedicated === true) {
        for (const existing of listFormFiles(dirEntry, owned)) {
          if (!dirFiles.includes(existing)) {
            // "absent from the payload" is NOT the same as "the user deleted it".
            // Form.load silently drops a file it cannot parse, a form failing validation,
            // and a form whose name duplicates one already loaded - and the designer never
            // sees any of them, so they were never in the payload to begin with. Deleting
            // on absence alone therefore removed working files nobody touched: two forms
            // repositories both defining a form called 'Deploy' lost the second one's file
            // on the next save, and in repo mode Form.save takes no snapshot first.
            //
            // So only delete a file we can read AND whose form names have all genuinely
            // gone from the config. Anything unreadable, or still naming a form that
            // survived, is left alone and reported.
            const fullPath = path.join(dirEntry.path, existing)
            const onDisk = readFileForms(snap.read(fullPath), existing)
            if (onDisk === null) {
              logger.warning(`Not removing '${existing}' from '${dirEntry.path}': it could not be parsed, so it was never loaded and cannot have been deleted here`)
              continue
            }
            // a skipped copy of a form name another forms folder defines first : the designer
            // never had it either, so it cannot have been deleted in it, like a form that does
            // not load
            const skippedThere = skipped.get(path.resolve(fullPath))
            if (skippedThere?.size) {
              for (const f of onDisk.forms) if (f.name && skippedThere.has(f.name)) f.notLoaded = true
            }
            // a form the designer never received cannot have been deleted in it. Such a file
            // stays as it is when nothing else in it was deleted, and is written again without
            // the deleted forms only : the forms that do not load stay, and so does a form
            // whose name the configuration still has (see stillDefined below)
            if (onDisk.forms.some(f => f.notLoaded)) {
              const kept = onDisk.forms.filter(f => f.notLoaded || (f.name && savedFormNames.has(f.name)))
              if (kept.length < onDisk.forms.length) {
                logger.info(`Keeping ${kept.map(k => k.name ? `'${k.name}'` : '(a form with no name)').join(", ")} in '${existing}' : the designer never had it ; the other forms of the file were deleted`)
                // the save changes the file : it starts with the document start marker (---),
                // given it when it has none (savedYamlText)
                snap.write(fullPath, savedYamlText(kept.map(k => k.text).join(""), snap.read(fullPath)))
              } else {
                logger.warning(`Not removing '${existing}' from '${dirEntry.path}': its forms do not load or are skipped duplicates, so the designer never had them`)
              }
              continue
            }
            const definedNames = onDisk.forms.map(f => f.name).filter(Boolean)
            const stillDefined = definedNames.filter(n => savedFormNames.has(n))
            if (stillDefined.length > 0) {
              logger.warning(`Not removing '${existing}' from '${dirEntry.path}': it defines ${stillDefined.join(", ")}, which the configuration still has - most likely a duplicate form name that the loader skipped`)
              continue
            }
            logger.debug(`Removing deleted form file '${existing}' from '${dirEntry.path}'`)
            snap.remove(fullPath)
          }
        }
      }
    }

    // the forms saved : each file a compare-and-set on the file as read (a file changed meanwhile
    // refuses the save), a repository's written into its working tree too
    await snap.save({ user: options.user })

    // the configuration's keys : categories, roles, constants - each written back to the file it
    // is read from when the save changes it (lib/configKeys.js), their claims held above
    delete formsConfig.forms
    await writeConfigKeys(formsConfig, keySourcesHeld, { claim: false, served, homes: options.homes, user: options.user })
  }
  catch(err) {
    // handle error
    logger.error("Failed to save forms: ",err)
    // a refusal (lib/errors.js) keeps its class and its status ; only a real failure
    // becomes the generic "Failed to save forms"
    if (err instanceof Errors.ApiError) throw err
    throw new Error(Helpers.getError(err,"Failed to save forms"), { cause: err })
  }
  finally {
    // release the working-tree locks, restoring each repo's prior status (the
    // save is not a git op, so its status must reflect the last pull/sync)
    for (const h of held) {
      await Repository.releaseWrite(h.name, h.token).catch(e => logger.error(`Failed to release write-lock on '${h.name}': ${e.message}`))
    }
  }

  return true
}
// ===========================================================================
// FORMS THE DESIGNER NEVER SAW
// ===========================================================================
// The loader leaves out a form that has no name or fails validation (Form.load) : it is
// reported as an error, and the designer never receives it. A save rewrites a file from the
// forms the designer sent, so such a form was dropped from its file - and from git at the
// next push - by a save of ANOTHER form of the same file. These helpers find those forms on
// disk so the save writes them back exactly as they were.

/**
 * Tells whether the loader would leave a form of a file out (Form.load) : not a mapping, no
 * name, or a form failing validation.
 *
 * Args:
 *   item (any): one form of a file, as parsed.
 *   filename (string): the file, relative to its forms folder ; the loader validates a form
 *     with it as its source.
 *
 * Returns:
 *   boolean: true when the designer never received this form.
 */
function notLoaded(item, filename) {
  if (!item || typeof item !== "object" || Array.isArray(item) || !item.name) return true
  try {
    Form.validateForm({ ...structuredClone(item), source: filename })
    return false
  } catch {
    return true
  }
}

/**
 * Reads the forms of a file on disk, each with the text it is written in, and whether the
 * designer ever received it.
 *
 * The text of a form is the file's own bytes for that entry - its comments and the blank
 * lines before it included - when the file is a block list at the top level, which is how a
 * file of several forms is written. Otherwise (a single form, a flow list, an indented list)
 * the parsed node is kept, and written again with its comments and styles.
 *
 * Args:
 *   text (string): the file's text.
 *   filename (string): the file, relative to its forms folder.
 *
 * Returns:
 *   object|null: { forms: [{ name, notLoaded, isForm (of a form type, FORM_TYPES), text }],
 *   single (the file holds one form, not a list) } ; null when the file cannot be read or parsed as forms (the loader then left
 *   the whole file out).
 */
function readFileForms(text, filename) {
  let raw
  let doc
  try {
    raw = String(text)
    doc = yaml.parseDocument(raw)
  } catch {
    return null
  }
  if (doc.errors.length) return null
  const contents = doc.contents
  let nodes
  if (contents === null || contents === undefined) nodes = []
  else if (yaml.isSeq(contents)) nodes = contents.items
  else if (yaml.isMap(contents)) nodes = [contents]
  else return null
  const values = [].concat(doc.toJS() ?? [])
  const blockList = yaml.isSeq(contents) && !contents.flow
  let previousEnd = 0
  const forms = nodes.map((node, i) => {
    let text = null
    if (blockList && node?.range) {
      // the entry from the end of the previous one : its "- " marker, and the comments and
      // blank lines above it. A document marker or a directive there is not taken along.
      const lineStart = raw.lastIndexOf("\n", node.range[0] - 1) + 1
      let start = previousEnd
      const above = raw.slice(previousEnd, lineStart)
      if (!above.split("\n").every(line => /^\s*(#.*)?$/.test(line))) start = lineStart
      // the marker at the first column only : an indented list cannot be mixed with the
      // entries written at the first column
      if (/^-\s+$/.test(raw.slice(lineStart, node.range[0]))) {
        text = raw.slice(start, node.range[2])
        if (!text.endsWith("\n")) text += "\n"
      }
      previousEnd = node.range[2]
    }
    if (text === null) {
      // the node itself, as an entry of a list
      const one = new yaml.Document()
      one.contents = new yaml.YAMLSeq()
      one.contents.items.push(node)
      text = String(one)
    }
    const value = values[i]
    return { name: value?.name, key: copyKey(value), notLoaded: notLoaded(value, filename), isForm: FORM_TYPES.has(value?.type), text }
  })
  return { forms, single: !yaml.isSeq(contents) }
}

/**
 * The forms of a file a save keeps : the ones the designer never received, unless the save
 * writes a form of the same name into that file (it is then that form, edited).
 *
 * Args:
 *   onDisk (object|null): the file, as readFileForms returns it.
 *   savedNames (Set<string>): the forms the save writes into the file, by their key (copyKey).
 *
 * Returns:
 *   object[]: [{ index (its place in the file), name, text }].
 */
function formsToKeep(onDisk, savedNames) {
  if (!onDisk) return []
  return onDisk.forms
    .map((f, index) => ({ ...f, index }))
    .filter(f => f.notLoaded && !(f.key && savedNames.has(f.key)))
}

/**
 * Whether two texts of a forms file read as the same : a file the save would write with the forms
 * it has already is not written (its comments and its start kept). A text that cannot be read is
 * never the same.
 *
 * Args:
 *   a (string): one text.
 *   b (string): the other.
 *
 * Returns:
 *   boolean: true when both read as the same value, in the same order.
 */
function sameYaml(a, b) {
  try {
    return JSON.stringify(yaml.parse(a)) === JSON.stringify(yaml.parse(b))
  } catch {
    // not read : a change, written as before
    return false
  }
}

/**
 * The text of a forms file : the forms the designer sent, with the forms it never received
 * back in their places.
 *
 * Args:
 *   forms (object[]): the forms the save writes into the file, in their order.
 *   kept (object[]): the forms to keep, as formsToKeep returns them.
 *
 * Returns:
 *   string: the yaml text of the file.
 */
function formsFileText(forms, kept) {
  // nothing to keep : the file is written as it always was, a single form as a mapping
  if (!kept.length) return yaml.stringify(forms.length == 1 ? forms[0] : forms)
  const entries = forms.map(form => ({ text: yaml.stringify([form]) }))
  for (const k of kept) entries.splice(Math.min(k.index, entries.length), 0, k)
  return entries.map(e => e.text).join("")
}

/**
 * The roles a backup's local Designer files hold, for a check before they are restored.
 *
 * Args:
 *   backupName (string): the backup folder's name.
 *
 * Returns:
 *   Promise<object[]|null>: the roles served once restored ; null when a repository holds the
 *     roles (the local ones are then not served : the restore changes none).
 */
Form.backupRoles = async function(backupName){
  const files = readContentBackup(backupName).filter((f) => f.kind === "roles" && /\.(yaml|yml)$/i.test(f.path))
  if (!(await keySources()).find((k) => k.key === "roles")?.local) return null
  const roles = []
  for (const f of files) {
    try {
      const data = yaml.parse(f.content.toString("utf8")) || {}
      for (const v of [data.roles, data.controller_roles]) if (Array.isArray(v)) roles.push(...v)
    } catch {
      // a file that cannot be read gives none
    }
  }
  return roles
}

/**
 * Restores the Designer's local files (the local forms, categories, constants, roles, vars,
 * inventories and workflows) from one of the app's backups. A repository's files come from git and
 * are not touched.
 *
 * Args:
 *   backupName (string): the backup folder's name (Form.backups).
 *   backupBeforeRestore (boolean): a new backup of the app is made first.
 *   user (string): who restores.
 *
 * Returns:
 *   Promise<boolean>: true once restored.
 *
 * Raises:
 *   Errors.BadRequestError: the name is no backup folder's.
 *   Errors.NotFoundError: the backup holds no Designer files.
 */
Form.restore = async function(backupName, backupBeforeRestore, user){
  logger.info(`Restoring the Designer's files from backup '${backupName}'`)
  // checked first : a name that is not a backup's is refused before a backup is made
  readContentBackup(backupName)
  if (backupBeforeRestore) {
    const { default: Backup } = await import("./backup.model.js")
    await Backup.doBackup(`Before restoring the Designer's files from ${backupName}`)
  }
  await restoreContentBackup(backupName, { user })
  return true
}
// Form.loadByName = async function(form,user,forApproval=false){
//   var forms = await Form.load()
//   var formObj = forms?.forms.filter(x => x.name==form)
//   if(formObj.length>0){
//     if(forApproval){
//       return formObj[0]
//     }
//     logger.debug(`Form ${form} is found, checking access...`)
//     var access = formObj[0].roles.filter(role => user?.roles?.includes(role))
//     if(access.length>0 || user?.roles?.includes("admin")){
//       return formObj[0]
//       //logger.debug(`Form ${form}, access allowed...`)
//     }else {
//       logger.warning(`Form ${form}, no access...`)
//       return null
//     }
//   }else{
//     return null
//   }

// }
export default  Form;
// the form file cache, for the tests
export { getFormsFromFile };
