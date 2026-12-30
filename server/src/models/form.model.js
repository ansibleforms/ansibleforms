'use strict';
import { assertOneEveryoneRole, renameLegacyRole } from "../lib/defaultRole.js";
import appConfig from './../../config/app.config.js';
import logger from "../lib/logger.js";
import fs from "fs";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import fse from "fs-extra";
import moment from "moment";
import _ from "lodash";
import Errors from '../lib/errors.js';
import { hashOf, assertUnchanged } from '../lib/fileHash.js';
import { execFileSync } from 'child_process';
import yaml from "yaml";
import Ajv from 'ajv';
import quote from 'shell-quote/quote.js';
import Repository from './repository.model.js';
import { resolveTargetDir, configRepoFromPath, claimAllOrRollback } from "../lib/forms-git.js";
import Helpers from "../lib/common.js";
import Settings from './settings.model.js';
import AJVErrorParser from './ajvErrorParser.model.js';
import Repo, { repoFolder } from "./repo.model.js";
import { findOwner, formsSkipTest, realPathOf } from "../lib/repoObjects/ownedPaths.js";
import { isInside } from "../lib/projectFiles.js";
import { readableFile } from "../lib/readableFile.js";
import { approvalProblems } from "../lib/approvalStages.js";
import { keySources, composeConfig, deprecationNotice, writeConfigKeys, mergeIntoBase, assertKeysWritable, withoutHeldKeys, isTemplate, newLocalSources, seedKeyFiles } from "../lib/configKeys.js";
import { updateMapFile, savedYamlText, withoutSaveMarker, isRepositoryFile } from "../lib/repoObjects/yamlFile.js";
import { SELF_REPOSITORY } from "../lib/selfRepository.js";
import { canonicalJson } from "../lib/formEngine/output.js";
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

// The paths, read from appConfig each time they are used : the settings page changes
// FORMS_BACKUP_PATH, CONFIG_PATH and FORMS_FOLDER_PATH without a restart (lib/envSettings.js)
const backupPath = () => appConfig.formsBackupPath
const configFileName = () => path.basename(appConfig.configPath)
const formsPath = () => appConfig.formsFolderPath
const formsBackupPath = () => path.join(backupPath(),'forms')
const configFileBackupPath = () => path.join(backupPath(),configFileName())
// A snapshot is normally of the ACTIVE config, and a restore reinstates it into
// whatever source is active at that moment. The two writes that REPLACE one source
// with the other - Settings.exportConfig (database -> file) and
// Settings.importConfig (file -> database) - snapshot the source they are about to
// destroy, so such a snapshot belongs to a FIXED source and must be reinstated
// there, not into the active one : restoring an export's snapshot into the database
// would overwrite the live config with a stale disk copy, the exact opposite of
// undoing the export. The backup name therefore carries that source
// ('config.file.yaml.bak.<ts>', 'config.database.yaml.bak.<ts>'), which also keeps
// the two kinds apart in the backups list. They still end in 'yaml.bak.<ts>', so
// the backups list, the suffix parser and the retention cleanup keep working
// unchanged, and an 'active' snapshot keeps its plain historical name.
const configBackupPathForSource = function(source){
  if(source!=='file' && source!=='database') return configFileBackupPath()
  const parsed = path.parse(configFileName())
  return path.join(backupPath(),`${parsed.name}.${source}${parsed.ext}`)
}
// the snapshot sources that carry their name ; anything else is an 'active' snapshot
const fixedBackupSources = ['file','database']


const pathDelimiterRegex = new RegExp(`(?<!\\\\)${path.delimiter}`, 'g');

/**
 * Extracts the '.bak.<17 digit timestamp>' suffix of a backup name.
 *
 * The name comes straight from the URL of the restore / delete endpoints, so it is
 * validated here : a name without the suffix used to crash with a TypeError
 * (reading [1] of a null match), which surfaced as a 500 instead of a clear 400.
 *
 * Args:
 *   t (string): The backup name, e.g. 'config.yaml.bak.20261018120000000'.
 *
 * Returns:
 *   string: The suffix, e.g. '.bak.20261018120000000'.
 *
 * Raises:
 *   BadRequestError: When the name is not a string or carries no valid suffix.
 */
function getBackupSuffix(t){
  const match = typeof t === 'string' ? /(\.bak\.[0-9]{17})$/.exec(t) : null
  if(!match){
    throw new Errors.BadRequestError(`Invalid backup name '${String(t)}'`)
  }
  return match[1]
}
// Which source a stored snapshot was taken from, told by the artifact that exists
// for its timestamp : a 'file' / 'database' snapshot carries its source in the name,
// an older or plain one is an 'active' snapshot.
function backupConfigSource(backupName){
  const suffix = getBackupSuffix(backupName)
  for(const source of fixedBackupSources){
    if(fs.existsSync(configBackupPathForSource(source)+suffix)) return source
  }
  return 'active'
}
// Whether a config RESTORE must write into the database. The database only counts
// when it really holds a config : with an empty config_yaml the config is served
// from disk/repository (see getBaseConfig), and writing to the database anyway
// would flip the effective source to the database as a side effect.
// Form.restore and Form.restoreBackup MUST share this one expression : the former
// refuses a restore that would only touch local folders while git serves the
// forms, and if the latter disagreed it would take its disk branch anyway and
// write into a repository working tree - leaving an uncommitted change that breaks
// the next scheduled pull, which is exactly what that guard exists to forbid.
async function resolveRestoreInDatabase(){
  const settings = await Settings.findConfigYaml()
  return Settings.resolveConfigInDatabase(settings) && !!(settings.config_yaml && settings.config_yaml.trim())
}
// Copy a config snapshot onto the file the config is read from : a repository copy
// wins over the local one, exactly like the designer save and
// Settings.saveActiveConfig resolve it. When that file lives in a repository
// working tree, claim its write-lock so this write can't race a concurrent
// scheduled pull/sync (issue #414).
// text : the text to write in its place (the snapshot's base, its keys held by repositories
// written back to their files, restoreActiveSnapshot) ; none : the snapshot copied as it is
async function restoreConfigFile(snapshot, text){
  const targetConfigPath = (await Repository.getConfigPath()) || appConfig.configPath
  logger.debug(`Copying config file '${snapshot}'->'${targetConfigPath}'`)
  const repoName = configRepoFromPath(targetConfigPath, appConfig.repoPath)
  const token = repoName ? await Repository.claimForWrite(repoName) : undefined
  try{
    fse.ensureDirSync(path.dirname(targetConfigPath))
    if(text === undefined) fse.copySync(snapshot,targetConfigPath)
    else fs.writeFileSync(targetConfigPath, text)
  }finally{
    if(repoName && token !== undefined){
      await Repository.releaseWrite(repoName, token).catch(e => logger.error(`Failed to release write-lock on '${repoName}': ${e.message}`))
    }
  }
}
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
 * The config file : a repository's config.yaml when one serves the config, else the
 * local CONFIG_PATH (created from the template when it does not exist yet).
 */
async function getConfigPath() {
  const repoConfigPath = await Repository.getConfigPath();
  if (repoConfigPath && fs.existsSync(repoConfigPath)) {
    logger.info(`Using config from repository: ${repoConfigPath}`);
    return repoConfigPath;
  }
  logger.info(`Using config file: ${appConfig.configPath}`);
  return appConfig.configPath;
}

// forms repositories are read AND write (issue #414) : the designer saves a
// form file back into the repository working tree it was loaded from. This
// resolves the write targets : the forms folders (with their repository name)
// and the config file path, mirroring where they are read from. In repository
// mode a staging folder is added : a brand new form (not yet in any repository)
// is written there and stays visible until a 'Push to repo' assigns it to a
// chosen repository.
async function getSaveTargets() {
  const repoFolders = await Repository.getFormsFolders()
  const repoMode = repoFolders.length > 0
  for (const folder of repoFolders) {
    // its checkout : cloned or not
    const repoDir = repoFolder(folder.name)
    if (!fs.existsSync(path.join(repoDir, ".git"))) {
      throw new Error(`The forms repository '${folder.name}' is not cloned yet ; clone it from the repositories settings first`)
    }
  }
  // config is written where it is read from : Repository.getConfigPath() (the same
  // resolution the READ path and Settings.saveActiveConfig use) wins over the local
  // file. It must be consulted regardless of repoMode : a use_for_config repository
  // holds the config even when it is not a forms repository, and writing to the
  // local config.yaml then silently discarded every category/role edit, because the
  // repository copy kept being served.
  var targetConfigPath = appConfig.configPath
  const repoConfigPath = await Repository.getConfigPath()
  if (repoConfigPath) {
    targetConfigPath = repoConfigPath
  } else if (repoMode && repoFolders.length === 1) {
    // no config in any repository yet : adopt the single forms repository root (the folder it
    // reads as its root)
    targetConfigPath = path.join(Repo.folderOf(repoFolders[0].name), "config.yaml")
  }
  // staging is the default target for new files in repository mode ; it is
  // listed last so an existing repository file is always matched first
  const stagingDir = { name: null, path: appConfig.formsStagingPath, staging: true }
  const formsDirs = repoMode ? [...repoFolders, stagingDir] : [{ name: null, path: formsPath() }]
  // the distinct git repositories this save writes into : the forms repos plus
  // the repo that holds config.yaml (it may be a separate use_for_config repo,
  // and then there are no forms repos at all - which is why this is not gated on
  // repoMode) ; used to lock them for the duration of the write (issue #414)
  const names = new Set(repoFolders.map(f => f.name).filter(Boolean))
  const configRepo = configRepoFromPath(targetConfigPath, appConfig.repoPath)
  if (configRepo) names.add(configRepo)
  // and the repositories that hold the roles, the categories or the constants (lib/configKeys.js)
  const sources = await keySources()
  for (const source of sources) if (!source.missing && source.repository) names.add(source.repository)
  const repoNames = [...names]
  return { configPath: targetConfigPath, formsDirs, repoMode, repoNames, keySources: sources }
}

// ===========================================================================
// YAML FILE WALK
// ===========================================================================
/**
 * Recursively lists the yaml files of a forms folder, relative to that folder.
 *
 * This ONE walk serves both the loader (Form.load) and the delete pass of a designer
 * save (listYamlFiles). They used to be two separate walks that disagreed about
 * symbolic links : the loader followed a symlinked folder while the delete pass did
 * not, so a form deleted in the designer stayed on disk when it lived inside a
 * symlinked folder. Sharing the walk keeps both sides seeing exactly the same set.
 *
 * Rules :
 * - the .git folder is skipped (a repository served from its root would otherwise
 *   re-stat the whole object store on every request for the form list) ;
 * - a symbolic link is resolved : a link to a folder is walked, a link to a yaml file
 *   is listed, a broken link is reported and skipped ;
 * - every folder is visited at most once, by its REAL path, so a link pointing back
 *   up the tree (a loop) cannot recurse forever ;
 * - a folder that cannot be read (permissions, vanished mid-walk) is reported and
 *   skipped on its own ; the files already collected from the other folders are
 *   kept. Before, one unreadable subfolder threw out of the whole walk and the
 *   complete forms folder looked empty.
 *
 * - a file or a folder skip says to skip (one a usage type of a repository owns, or a
 *   file giving a type's key : lib/repoObjects/ownedPaths.js formsSkipTest) is neither
 *   listed nor walked.
 *
 * Args:
 *   root (string): The forms folder to walk.
 *   onWarn (function): Optional callback receiving a human readable warning for
 *     every skipped folder or broken link. Defaults to logger.warning.
 *   skip (function|null): Optional (absolute path) => truthy for a file or a folder
 *     to leave out. Defaults to none.
 *
 * Returns:
 *   string[]: The yaml file paths, relative to root, in walk order.
 *
 * Raises:
 *   Error: When root itself cannot be read ; the callers treat that as "this forms
 *     folder failed to load" and skip it as a whole.
 */
function walkYamlFiles(root, onWarn = (m) => logger.warning(m), skip = null) {
  const files = []
  const visited = new Set()
  const walk = (dir, isRoot) => {
    // step 1 : loop guard on the real path (a symlink back up the tree)
    let real
    try {
      real = fs.realpathSync(dir)
    } catch (e) {
      if (isRoot) throw e
      onWarn(`Skipping folder '${dir}': it cannot be resolved (${e.code || e.message})`)
      return
    }
    if (visited.has(real)) {
      onWarn(`Skipping folder '${dir}': it was already visited (a symbolic link loop)`)
      return
    }
    visited.add(real)
    // step 2 : read the folder ; an unreadable subfolder is skipped on its own,
    // only the root itself is fatal for the caller
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      if (isRoot) throw e
      onWarn(`Skipping folder '${dir}': it cannot be read (${e.code || e.message})`)
      return
    }
    // step 3 : collect yaml files, descend into folders
    for (const entry of entries) {
      if (entry.name === ".git") continue
      const fullPath = path.join(dir, entry.name)
      // a file or a folder the caller leaves out (owned by a usage type) : never listed nor walked
      if (skip && skip(fullPath)) continue
      // A SYMLINK is neither isDirectory() nor isFile() - readdirSync does not follow
      // them - so resolve it. A symlinked form yaml is a normal way to share one form
      // between an app and a git checkout, and must be both listed and deletable.
      let isDir = entry.isDirectory()
      let isFile = entry.isFile()
      if (entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(fullPath) // follows the link
          isDir = st.isDirectory()
          isFile = st.isFile()
        } catch (e) {
          // a broken symlink : name it rather than dropping it silently
          onWarn(`Skipping '${fullPath}': it is a symbolic link that does not resolve (${e.code || e.message})`)
          continue
        }
      }
      if (isDir) {
        walk(fullPath, false)
      } else if (isFile && /\.(yaml|yml)$/i.test(entry.name)) {
        // relative to the root so getFormsFromFile(root, rel) and the save agree
        files.push(path.relative(root, fullPath))
      }
    }
  }
  walk(root, true)
  return files
}

// recursively list the yaml files of a forms folder, relative to it ; used to
// remove forms that were deleted in the designer (same walk as the loader, the files a
// usage type owns left out the same way : skip, formsSkipTest's)
function listYamlFiles(dir, skip = null) {
  return walkYamlFiles(dir, undefined, skip)
}

/**
 * A new install (no config.yaml, deprecated, and nothing giving the roles or the categories) : its
 * roles and categories written in files of their own (lib/configKeys.js seedKeyFiles).
 *
 * Raises:
 *   Error: a file could not be written.
 */
async function seedNewInstall() {
  try {
    for (const file of await seedKeyFiles()) logger.notice(`New install: ${file} written from the seed`)
  } catch (e) {
    logger.error(`Failed to write the seed's roles and categories.`, e);
    throw new Error(Helpers.getError(e, "The roles and the categories of a new install could not be written."), { cause: e })
  }
}

function copyFormsDirectoryTemplate(toDir) {
  // declared outside the try : the catch reports the path, and a const inside the
  // try block is not in scope there (a ReferenceError would then replace the real
  // copy error with a confusing one)
  const formsDirTemplatePath = path.join(__dirname, "../../templates/seed/forms.template");
  try {
    logger.warning("No forms directory found... creating empty one from template");
    fse.copySync(formsDirTemplatePath, toDir, { overwrite: false, errorOnExist: false });
    logger.warning("Directory copied");
  } catch (e) {
    logger.error(`Failed to copy forms directory from template '${formsDirTemplatePath}'.`, e);
    throw new Error(Helpers.getError(e, "There is no forms directory nor could there be one created from template."), { cause: e });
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
  if (appConfig.useYtt && !Settings.resolveConfigInDatabase(await Settings.findConfigYaml())) {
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
 * A configuration file's text : read, or rendered with ytt (USE_YTT), its lib folder beside it.
 *
 * Args:
 *   file (string): the file.
 *
 * Returns:
 *   string: its text.
 */
function renderConfigFile(file) {
  return appConfig.useYtt ? execYtt(file, path.join(path.dirname(file), "/lib")) : fs.readFileSync(file, 'utf8')
}

async function getBaseConfig() {
  var rawdata=''

  const settings = await Settings.findConfigYaml()
  const useDatabase = Settings.resolveConfigInDatabase(settings)

  if(useDatabase){
    if(settings.config_yaml && settings.config_yaml.trim()){
      logger.info(`Using config from database`)
      rawdata = settings.config_yaml
    }else{
      logger.warning("No config found in the database, falling back to disk file")
    }
  }

  if(!rawdata){
    const configPath = await getConfigPath();

    // no config.yaml (deprecated, never made any more) : the roles and the categories in files of
    // their own, written from the seed on a new install
    const hasBase = fs.existsSync(configPath)
    if (!hasBase) await seedNewInstall()
    
    // Also ensure the forms directory exists
    if (!fs.existsSync(formsPath())) {
      copyFormsDirectoryTemplate(formsPath());
    }
    // at this point we have a config file and forms directory

    if (!hasBase) {
      // nothing to read : every key comes from its files (composeConfig below)
    } else if (appConfig.useYtt) {
      // try to process ytt
      try{
        const yttLibDir=path.join(path.dirname(configPath),"/lib");
        rawdata = execYtt(configPath,yttLibDir);
      } catch (e) {
        logger.error(`Failed to load '${configPath}' with ytt.`,e);
        throw new Error(Helpers.getError(e,"Error processing the config file with ytt."), { cause: e })
      }
    } else {
      // try to read the file
      try{
        logger.info(`Using config from file: ${configPath}`)      
        rawdata = fs.readFileSync(configPath, 'utf8');
      } catch (e) {
        logger.error(`Failed to load '${configPath}'.`,e);
        throw new Error(Helpers.getError(e,"Error reading the config file."), { cause: e })
      }
    }
  }

  // the roles, the categories and the constants a repository holds, each from its own file (or its
  // config.yaml, deprecated), laid over the base (lib/configKeys.js)
  const sources = await keySources()
  rawdata = composeConfig(rawdata, sources, renderConfigFile)

  // now let's see if it's valid yaml - kept by the text's hash, a deep copy each time : the base
  // config is read on every Form.load and every role check
  try{
    const hash = crypto.createHash("sha256").update(String(rawdata)).digest("hex")
    if (baseConfigCache.hash === hash && !(baseConfigCache.retryAt <= Date.now())) return structuredClone(baseConfigCache.config)
    // a key read from a repository's config.yaml : said once per load, not on each request
    for (const source of sources.filter((x) => x.deprecated)) logger.deprecated(`Repository '${source.repository}': ${deprecationNotice(source)}`)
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
    const config = yaml.parse(rawdata)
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
  
  // Get vars files path from repository or default local path
  const varsFilesPath = await Repository.getVarsFilesPath();

  for (const varsFile of varsFiles) {
    // Support both absolute and relative paths
    // Relative paths are resolved against vars files path (from repository or local)
    const absPath = path.isAbsolute(varsFile) 
      ? path.resolve(varsFile)
      : path.resolve(varsFilesPath, varsFile);
    
    const ext = path.extname(absPath).toLowerCase();
    // Validate file extension
    if (ext !== '.yml' && ext !== '.yaml') {
      logger.warning(`Skipping varsFile '${varsFile}': must end with .yml or .yaml`);
      problems.push(`'${varsFile}' was skipped: a varsFile must end with .yml or .yaml`);
      continue;
    }

    try {
      logger.debug(`Loading varsFile: ${varsFile} (resolved to ${absPath})`);

      // (a link to a file holding the server's own secrets is refused : lib/readableFile.js)
      const rawData = fs.readFileSync(readableFile(absPath), 'utf8');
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
      // a form that turns relaunch off : the jobs list reads it from this list (Job.markRelaunchable)
      ...(form.allowRelaunch === false ? { allowRelaunch: false } : {}),
      // a form whose jobs only an admin aborts : read from this list too (Job.unabortableForms)
      ...(form.abortable === false ? { abortable: false } : {}),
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

function fileKey(formPath) {
  try {
    const st = fs.statSync(formPath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function cachedForms(formPath, read) {
  if (appConfig.useYtt) return read();
  const key = fileKey(formPath);
  const hit = key && parsedFiles.get(formPath);
  if (hit && hit.key === key) return cloneTagged(hit.forms, hit.key, formPath);
  const forms = read();
  if (key) {
    if (parsedFiles.size >= MAX_CACHED_FILES) parsedFiles.delete(parsedFiles.keys().next().value);
    parsedFiles.set(formPath, { key, forms: structuredClone(forms) });
  }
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

function getFormsFromFile(formsPath,filename){
  const formPath = path.join(formsPath, filename);
  return cachedForms(formPath, () => readFormsFile(formsPath, filename));
}

function readFormsFile(formsPath,filename){
  var rawData;
  const formPath = path.join(formsPath, filename);
  if (appConfig.useYtt) {
    try{
      // process with ytt
      const yttLibDir=path.join(path.dirname(formsPath),"/lib");
      rawData = execYtt(formPath, yttLibDir);
    } catch (e) {
      throw new Error(`Failed to load '${formPath}' and process with ytt.`,{ cause: e });

    }
  } else {
    try{
      // read the file
      rawData =fs.readFileSync(formPath,'utf8');
    } catch (e) {
      throw new Error(`Failed to load '${formPath}'.`,{ cause: e });
    }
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
    throw new Error(`Failed to parse '${formPath}' as yaml.`,e);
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
 * The folders the forms are read from, in the order they are read : each forms repository's
 * (in the order they were added, Repository.getFormsFolders), then the staging folder (new forms not pushed yet) ; the
 * local forms folder when no repository is used for forms.
 *
 * Returns:
 *   Promise<object[]>: [{ name (the repository, null for a local folder), path, staging }].
 */
async function formsFolders() {
  const repoFolders = await Repository.getFormsFolders()
  const stagingPath = appConfig.formsStagingPath
  return repoFolders.length > 0
    ? [...repoFolders, ...(fs.existsSync(stagingPath) ? [{ name: null, path: stagingPath, staging: true }] : [])]
    : [{ name: null, path: appConfig.formsFolderPath }]
}

/**
 * Where a form file is, as people read it : its repository and its path in it
 * (forms-ops/forms/deploy.yaml), the staging folder's (staging/deploy.yaml), or the local file.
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
  if (dir.name) return `${dir.name}/${path.relative(Repo.folderOf(dir.name), path.join(dir.path, source)).split(path.sep).join("/")}`
  if (dir.staging) return `staging/${source}`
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
  const owned = await formsSkipTest()
  // when several forms repos exist, tag each form with the repo it came from so a save writes it
  // back there even if another repo has a same-named file
  const tagRepository = formsdirs.filter((d) => d.name).length > 1
  for (const formsdir of formsdirs) {
    const formsdirpath = formsdir.path
    var files;
    try {
      // walk directory recursively and collect relative paths for .yml/.yaml files ;
      // walkYamlFiles skips an unreadable subfolder on its own (with a warning) and
      // guards against symbolic link loops
      if (fs.existsSync(formsdirpath)) {
        files = walkYamlFiles(formsdirpath, warn, owned);
      } else {
        warn(`Failed to load forms directory '${formsdirpath}'.`);
        continue; // skip this directory
      }
    } catch (e) {
      warn(`Failed to load forms directory '${formsdirpath}'.`, e);
      continue; // skip this directory
    }
    if (!files?.length) continue
    logger.debug(`Found ${files.length} form file(s) in '${formsdirpath}'`)
    // sort for deterministic order
    files.sort();
    for (const item of files) {
      logger.debug(`Loading forms from file ${item} in ${formsdirpath}`);
      try{
        const fileForms = getFormsFromFile(formsdirpath,item) // get the forms from the file, including subpaths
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
 *   Promise<object>: { skipped, unchecked, templates } : each by the file's absolute path, the
 *     copies in it by their key (copyKey : the name, and its appVersion when it has one) -
 *     skipped, the duplicates ; unchecked, the copies this version does not load (appVersion),
 *     which the designer has as they are ; templates, the files that are ytt templates, each
 *     { source, forms (the ones the designer has) }.
 */
async function skippedCopies(formsDirs) {
  const entries = await collectForms(formsDirs.filter((d) => fs.existsSync(d.path)), () => {}, () => {})
  const status = statusesOf(entries)
  const skipped = new Map()
  const unchecked = new Map()
  const templates = new Map()
  // each file's text tested once
  const tested = new Map()
  for (const [i, e] of entries.entries()) {
    const file = path.resolve(e.dir.path, e.file)
    if (!tested.has(file)) tested.set(file, isTemplateFile(file))
    if (tested.get(file)) {
      if (!templates.has(file)) templates.set(file, { source: e.file, forms: [] })
      // the ones the designer has : not a duplicate, nor a form that does not load (Form.load)
      if (e.form?.name && status[i] !== DUPLICATE && (status[i] !== USED || formLoads(e.form))) templates.get(file).forms.push(e.form)
    }
    if (!e.form?.name || status[i] === USED) continue
    // a duplicate is skipped ; a copy for another version (appVersion) is not : the designer has
    // it, unvalidated (Form.load)
    const into = status[i] === DUPLICATE ? skipped : unchecked
    const abs = path.resolve(e.dir.path, e.file)
    if (!into.has(abs)) into.set(abs, new Set())
    into.get(abs).add(copyKey(e.form))
  }
  return { skipped, unchecked, templates }
}

/**
 * Whether a form loads : it is validated as the loader validates it, one that loads answered from
 * its cache.
 *
 * Args:
 *   form (object): the form, as read.
 *
 * Returns:
 *   boolean: true when it does.
 */
function formLoads(form) {
  try {
    validatedForm(form)
    return true
  } catch {
    return false
  }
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
  return [...first.values()].filter((e) => !formLoads(e.form)).map((e) => ({ form: e.form, source: e.file, repository: e.repository }))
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
  const existing = await collectForms(formsDirs.filter((d) => fs.existsSync(d.path)), () => {}, () => {})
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
  
  // the forms folders with their repository name, in the order they are read (formsFolders) :
  // the forms repositories in the order they were added, then the staging folder ; or the local folder
  const formsdirs = await formsFolders()

  logger.debug(`Loading forms from ${formsdirs.length} folder(s): ${formsdirs.map(d => d.path).join(", ")}`)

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

// load the forms config
Form.backups = function() {
  logger.info(`Loading backups`)
  var files
  var backups=[]
  try{
    files = fs.readdirSync(backupPath())
    if(files){
      // filter only backups
      files=files.filter((item)=>item.match(/y[a]{0,1}ml\.bak\.[0-9]{17}$/g))
      // parse the backup data
      backups=files.map(file => {
        var item=file.substring(file.length-17)
        // snapshots taken before the timestamp fix were written with 'kk' (1-24), so
        // a backup made at midnight carries hour '24' on its own date. Moment refuses
        // to parse that ('Invalid date' in the list, and a broken sort), so read it
        // back as hour 00 of the same day - which is the moment it was really taken
        var hour=item.slice(8,10)==='24' ? '00' : item.slice(8,10)
        var dt=moment(item.slice(0,8)+"T"+hour+item.slice(10,14)+","+item.slice(14))
        return {'file':file,'date':dt.format("YYYY-MM-DD HH:mm:ss")}
      }).sort((a, b) => a.date < b.date && 1 || -1);
    }
  }catch(e){
    logger.warning("Failed to load backups. "+e)
  }
  return backups
};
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
 * What is wrong with the approvals of a form beyond the schema (lib/approvalStages.js) : its own
 * and its steps'.
 *
 * Args:
 *   form (object): the form.
 *
 * Returns:
 *   string[]: the problems ; none when its approvals are right.
 */
function formApprovalProblems(form) {
  if (!form || typeof form !== 'object') return []
  const name = `Form '${form.name}'`
  const found = [...approvalProblems(form.approval, name)]
  if (Array.isArray(form.steps)) {
    for (const s of form.steps) if (s && typeof s === 'object') found.push(...approvalProblems(s.approval, `Step '${s.name}' of form '${form.name}'`))
  }
  return found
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
      logger.deprecated(multistep)
    }

    const removed = removedIn7(obj)
    if (removed.length) {
      logger.error(removed)
      throw new Error(removed.join("\r\n"))
    }
    for (const line of deprecatedIn7_3(obj)) logger.deprecated(line)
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
      // its approvals, beyond the schema : stages and their approvers
      const problems = formApprovalProblems(obj)
      if (problems.length) {
        logger.error(problems)
        throw new Error(problems.join("\r\n"))
      }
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
      // the approvals of the forms, beyond the schema : stages and their approvers
      const problems = (Array.isArray(forms.forms) ? forms.forms : []).flatMap(formApprovalProblems)
      if (problems.length) {
        logger.error(problems)
        throw new Error(problems.join("\r\n"))
      }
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
Form.removeOld=function(days=60){
  // 0 KEEPS EVERYTHING, like every other retention setting in this product.
  //
  // `old > days` with days=0 deleted every restore point more than a day old - so the one
  // value an operator would reach for to mean "never prune" was the most destructive one
  // available, and it applies to the snapshots taken before each config-replacing write,
  // which are the only way back from a bad import.
  //
  // The Status page already asserted the opposite in as many words: it prints
  // 'restore points never' for 0 with the note "0 deletes nothing, for every one of
  // these". That page's whole premise is that it never claims a fact it has not
  // established, so the code is what was wrong here, not the note.
  //
  // A non-numeric value already behaved this way by accident (`old > NaN` is false);
  // it is explicit now rather than incidental.
  const keep = parseInt(days, 10)
  if(!(keep >= 1)){
    logger.debug("Config restore point retention is disabled (OLD_BACKUP_DAYS), keeping all snapshots")
    return
  }
  days = keep
  var items = fs.readdirSync(backupPath())
  if(items && items.length){
    // filter only backup yamls
    items=items.filter((item)=>item.match(/\.bak\.[0-9]{17}$/g))
    // read files
    items.forEach((item) => {
      var dt=item.substring(item.length-17) // get time part
      var iso=moment(dt.slice(0,8)) // get date part
      var old=moment().diff(moment(iso),"days") // how old ?
      if(old>days){ // date is older than x days ?
        logger.debug("Removing old backup item")
        fse.removeSync(path.join(backupPath(),item)) // remove backup
      }else{
        //logger.debug(`Keeping ${file} [${old} days]`)
      }
    });
  }
}
// configOnly : snapshot only the base config (repo mode keeps forms in git, so
// the forms directories are never snapshotted ; only the DB/disk config is).
// source : 'active' snapshots the config that is really being served (database,
// repository or local file) ; 'file' snapshots the on-disk config file and
// 'database' the database copy, even when that is not the active source - see
// below. A 'file' / 'database' snapshot is named after its source
// (configBackupPathForSource) so the restore reinstates it there.
Form.backup = async function(configOnly=false,source='active'){
  logger.info(configOnly ? "Making backup of config" : "Making backup of config and forms")
  const sourceFormsPath = formsPath()
  // 'HH' (00-23), not 'kk' (1-24) : with 'kk' a backup taken at midnight was named
  // hour '24', which moment can no longer reparse (see Form.backups)
  var timestamp=moment().format("YYYYMMDDHHmmssSSS")
  var backupformsdir=formsBackupPath() +".bak."+timestamp
  var backupconfigfile=configBackupPathForSource(source) +".bak."+timestamp
  var backupfile=path.parse(backupconfigfile).base
  Form.removeOld(appConfig.oldBackupDays) // read now : OLD_BACKUP_DAYS changes without a restart

  // Back up the ACTIVE base config, whatever serves it : the database (when
  // config_source or the env default says so and config_yaml is not empty), a
  // repository working tree, or the local config.yaml - Settings.getActiveConfig
  // resolves exactly that, the same way the designer save does. Snapshotting
  // appConfig.configPath instead would write nothing at all in repository mode
  // (that file is then stale or absent), while still reporting a backup name.
  var activeConfig
  const sourceLabel = source==='file' ? 'config file' : (source==='database' ? 'database config' : 'active config')
  if(source==='file'){
    // source 'file' : snapshot the on-disk config file itself, for a write that
    // REPLACES that file with the database copy (Settings.exportConfig). There the
    // active config is the database, so an 'active' snapshot would only preserve
    // what is being written and the disk contents would be lost. The path is
    // resolved exactly like the one that write targets, and Form.restoreBackup
    // reinstates the snapshot onto that same file.
    const diskConfigPath = (await Repository.getConfigPath()) || appConfig.configPath
    logger.debug(`Backing up the config file '${diskConfigPath}'`)
    activeConfig = fs.existsSync(diskConfigPath) ? fs.readFileSync(diskConfigPath,'utf8') : ''
  }else if(source==='database'){
    // source 'database' : snapshot the database copy itself, for a write that
    // REPLACES it with the config file (Settings.importConfig). In file mode the
    // ACTIVE config IS that file, so an 'active' snapshot would preserve the very
    // content being imported and lose the database copy unrecoverably.
    logger.debug("Backing up the database config")
    const dbSettings = await Settings.findConfigYaml()
    activeConfig = dbSettings.config_yaml || ''
  }else{
    activeConfig = await Settings.getActiveConfig()
  }
  var configBackedUp = false
  // an empty (or whitespace-only) source is not a restore point : a fresh install
  // with no config yet must not leave a bogus empty snapshot behind
  if(activeConfig && activeConfig.trim()){
    logger.debug(`Snapshotting the ${sourceLabel} -> '${backupconfigfile}'`)
    fse.ensureDirSync(path.dirname(backupconfigfile))
    fs.writeFileSync(backupconfigfile, activeConfig)
    configBackedUp = true
  }else{
    logger.warning(`There is no ${sourceLabel} to back up`)
  }

  // in config-only mode (repo mode + DB config) the forms live in git : only the
  // base config is snapshotted, the forms directory is left to git
  if(!configOnly){
    // Back up forms directory
    if(fs.existsSync(sourceFormsPath)){
      logger.debug(`Copying forms directory '${sourceFormsPath}'->'${backupformsdir}'`)
      fse.removeSync(backupformsdir) // just in case, remove it (unlikely hit)
      fse.ensureDirSync(backupformsdir) // make backupdir
      fse.copySync(sourceFormsPath,backupformsdir) // make backup
    }
  }
  // the returned name IS the config backup file name : it is what the backup list
  // shows and what Form.restore uses as its rollback point. Never report one for a
  // file that was not written, or a failed restore would silently not be undone.
  if(!configBackedUp){
    logger.warning("No config snapshot was written, so no backup is reported")
    // the forms directory above was already written under a timestamp nobody is
    // ever handed : Form.restore sees no rollback point and never calls Form.remove
    // for it, so it would linger for the whole retention period.
    // Named exactly like Form.remove names it, so nothing can be left behind
    for(const orphan of [backupformsdir]){
      if(fs.existsSync(orphan)){
        logger.debug(`Removing orphaned forms backup '${orphan}'`)
        fse.removeSync(orphan)
      }
    }
    return null
  }
  return backupfile
}
// remove unique backupname with forms folder
Form.remove = function(backupName){
  logger.debug(`Removing old backup '${backupName}'`)
  var backupformsdir=formsBackupPath()+getBackupSuffix(backupName)

  // Remove the config.yaml backup, whichever source it was taken from (a timestamp
  // only ever carries one of them, see configBackupPathForSource ; all are tried so
  // no orphan can be left behind)
  for(const source of ['active',...fixedBackupSources]){
    const backupconfigfile=configBackupPathForSource(source)+getBackupSuffix(backupName)
    if(fs.existsSync(backupconfigfile)){
      logger.debug(`Removing config file '${backupconfigfile}'`)
      fse.removeSync(backupconfigfile)
    }
  }

  // Remove forms directory backup
  if(fs.existsSync(backupformsdir)){
    logger.debug(`Removing forms directory '${backupformsdir}'`)
    fse.removeSync(backupformsdir)
  }
}
/**
 * The keys of an 'active' config snapshot a repository holds now (the roles, the categories, the
 * constants : lib/configKeys.js), each written back to its file - its claim taken - when the
 * snapshot's differs from what is served : the snapshot is the configuration as it was served,
 * the base with those keys laid over it. Copied whole onto the base, those keys would land in the
 * base, where the repository's file hides them, and the restore would change nothing of them.
 *
 * Args:
 *   snapshot (string): the snapshot file.
 *   toDatabase (boolean): whether the base is the database copy (else the config file).
 *
 * Returns:
 *   Promise<string|null|undefined>: the base's text to write ; null when the base's keys are the
 *     ones there (nothing to write) ; undefined when no repository holds a key, or the snapshot is
 *     a ytt template (the snapshot written as it is, as before).
 *
 * Raises:
 *   Errors.ConflictError: a key that cannot be written (its repository not cloned, its file or the
 *     base a ytt template).
 */
async function restoreHeldKeys(snapshot, toDatabase){
  const sources = await keySources()
  const text = fs.readFileSync(snapshot,'utf8')
  if(!sources.length || isTemplate(text)) return undefined
  const doc = yaml.parse(text) || {}
  let served
  let servedText
  try{
    servedText = (await Settings.getActiveConfig()) || ''
    served = yaml.parse(servedText) || {}
  }catch{
    served = undefined
    servedText = undefined
  }
  const targetConfigPath = (await Repository.getConfigPath()) || appConfig.configPath
  const baseText = toDatabase ? (await Settings.findConfigYaml()).config_yaml : (fs.existsSync(targetConfigPath) ? fs.readFileSync(targetConfigPath,'utf8') : '')
  // the base's text first : a change it refuses (a ytt template) refused before a file is written
  const base = mergeIntoBase(baseText, withoutHeldKeys(doc, sources), served, { text, servedText, held: sources.map((s) => s.key) })
  await writeConfigKeys(doc, sources, { claim: true, served, text })
  return base
}
Form.restoreBackup = async function(backupName,configOnly=false){
  const targetFormsPath = formsPath()
  const suffix = getBackupSuffix(backupName)
  var backupformsdir=formsBackupPath()+suffix
  // a snapshot taken from a FIXED source lives under its own name and goes back to
  // that source ; only a plain 'active' snapshot follows whatever is serving the
  // config at restore time
  const configSource = backupConfigSource(backupName)
  var backupconfigfile=configBackupPathForSource(configSource)+suffix

  // Restore config.yaml
  if(fs.existsSync(backupconfigfile)){
    const toDatabase = configSource==='database' || (configSource==='active' && await resolveRestoreInDatabase())
    // an 'active' snapshot is the configuration as it was served : the keys a repository holds
    // now go back to their files, the rest to the base (null : the base unchanged)
    // a restore is no user's save : the files it writes keep the start they have (withoutSaveMarker)
    const text = configSource==='active' ? await withoutSaveMarker(() => restoreHeldKeys(backupconfigfile, toDatabase)) : undefined
    if(text === null){
      logger.debug(`The base config of '${backupconfigfile}' is the one there : not written`)
    }else if(toDatabase){
      // the base config lives in the database : reinstate the snapshot into the
      // settings row (writing only to disk would leave the DB config untouched). A
      // 'database' snapshot (Settings.importConfig) goes here even when a file is
      // what currently serves the config.
      logger.debug(`Restoring database config from '${backupconfigfile}'`)
      await Settings.update({ config_yaml: text ?? fs.readFileSync(backupconfigfile,'utf8') })
    }else{
      // a 'file' snapshot (Settings.exportConfig) goes back onto the config file,
      // which is what undoing that export means - reinstating it into the database
      // would replace the live config with a stale disk copy instead
      await restoreConfigFile(backupconfigfile, text)
    }
  }

  // in config-only mode (repo mode + DB config) the served forms come from git :
  // only the base config is reinstated, the forms directory is not touched
  if(!configOnly){

    // Restore forms directory
    if(fs.existsSync(backupformsdir)){
      logger.debug(`Copying forms directory '${backupformsdir}'->'${targetFormsPath}'`)
      fse.removeSync(targetFormsPath) // just in case, remove it (unlikely hit)
      fse.ensureDirSync(targetFormsPath) // make backupdir
      fse.copySync(backupformsdir,targetFormsPath) // make backup
    }
  }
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
/**
 * The key a forms file is known by in Form.fileHashes and a save's hashes : its repository (''
 * for none) and its path in its forms folder.
 *
 * Args:
 *   repository (string|null): its repository.
 *   source (string): its path in its forms folder.
 *
 * Returns:
 *   string: the key.
 */
const formsFileKey = (repository, source) => `${repository ?? ""}\0${source}`

/**
 * The text of each forms file the forms given come from, as it is written.
 *
 * Args:
 *   forms (object[]): the forms, as loaded (each with its source, and its repository).
 *
 * Returns:
 *   Promise<object>: { "<repository>\0<source>": text } of the files there.
 */
async function formsFileTexts(forms) {
  const dirs = await formsFolders()
  const out = {}
  for (const f of forms || []) {
    if (!f?.source) continue
    const key = formsFileKey(f.repository ?? null, f.source)
    if (key in out) continue
    const dir = resolveTargetDir(f.repository ?? null, f.source, dirs, (d, src) => fs.existsSync(path.join(d.path, src)))
    const abs = dir && path.join(dir.path, f.source)
    if (abs && fs.existsSync(abs)) out[key] = fs.readFileSync(abs, "utf8")
  }
  return out
}

/**
 * The hash of each forms file the forms given come from (lib/fileHash.js) : what the designer
 * sends back with its save, so a file changed since it was read is refused.
 *
 * Args:
 *   forms (object[]): the forms, as loaded (each with its source, and its repository).
 *
 * Returns:
 *   Promise<object>: { "<repository>\0<source>": hash } of the files there.
 */
Form.fileHashes = async function (forms) {
  return Object.fromEntries(Object.entries(await formsFileTexts(forms)).map(([key, text]) => [key, hashOf(text)]))
}

/**
 * The forms files that are ytt templates (isFormsTemplate), of the ones the forms given come from :
 * the designer has their result, so it shows them read only.
 *
 * Args:
 *   forms (object[]): the forms, as loaded (each with its source, and its repository).
 *
 * Returns:
 *   Promise<string[]>: their keys ("<repository>\0<source>", as in Form.fileHashes).
 */
Form.templatedFiles = async function (forms) {
  return Object.entries(await formsFileTexts(forms)).filter(([, text]) => isFormsTemplate(text)).map(([key]) => key)
}

/**
 * Whether a forms file is a ytt template : a line of it starts with a directive (isTemplate), or,
 * as ytt is run on it (USE_YTT), one is at the end of a line (name: #@ data.values.name).
 *
 * Args:
 *   text (string): the file's text, as it is written.
 *
 * Returns:
 *   boolean: true when it is one.
 */
function isFormsTemplate(text) {
  return isTemplate(text) || (!!appConfig.useYtt && /\s#@/.test(text))
}

/**
 * Whether a forms file on disk is a ytt template (isFormsTemplate).
 *
 * Args:
 *   file (string): the file's path.
 *
 * Returns:
 *   boolean: true when it is one ; false when it is not there or cannot be read.
 */
function isTemplateFile(file) {
  try {
    return isFormsTemplate(fs.readFileSync(file, "utf8"))
  } catch {
    return false
  }
}

/**
 * Refuses a save that changes a forms file that is a ytt template : the designer has its result,
 * which written would replace the template. A form of it edited, added, renamed, moved, or left out
 * (deleted, or its file renamed) is a change ; its forms sent as they were loaded are not, and the
 * file is then left as it is.
 *
 * Args:
 *   groups (object[]): the save's groups, each { source, dir, forms }.
 *   templates (Map): the templates' forms as they are loaded (skippedCopies).
 *
 * Raises:
 *   Errors.ConflictError: a template would change.
 */
function assertTemplatesKept(groups, templates) {
  // step 1 : the forms sent into each template, one no form is loaded from included
  const sent = new Map()
  for (const g of groups) {
    if (!g.dir) continue
    const abs = path.resolve(g.dir.path, g.source)
    if (!templates.has(abs) && !isTemplateFile(abs)) continue
    sent.set(abs, { source: g.source, forms: [...(sent.get(abs)?.forms || []), ...g.forms] })
  }
  // step 2 : the same forms as loaded, whatever their order
  const contents = (forms) => canonicalJson((forms || []).map((f) => canonicalJson(_.omit(f, ["source", "repository"]))).sort())
  for (const abs of new Set([...templates.keys(), ...sent.keys()])) {
    if (contents(sent.get(abs)?.forms) === contents(templates.get(abs)?.forms)) continue
    const source = sent.get(abs)?.source ?? templates.get(abs).source
    throw new Errors.ConflictError(`The form file '${source}' is a ytt template: change it where it is kept`)
  }
}

/**
 * Refuses a save over a forms file changed since the designer read it : the file each group is
 * written to, its hash now against the one sent back (none sent for a file : not checked).
 *
 * Args:
 *   groups (object[]): the save's groups, each { repository, source, dir }.
 *   hashes (object|undefined): { "<repository>\0<source>": hash } the designer read.
 *
 * Raises:
 *   Errors.ConflictError: a file changed meanwhile.
 */
function assertFormsFilesUnchanged(groups, hashes) {
  if (!hashes || typeof hashes !== "object") return
  for (const g of groups) {
    const key = formsFileKey(g.repository, g.source)
    if (!(key in hashes) || !g.dir) continue
    const abs = path.join(g.dir.path, g.source)
    assertUnchanged(fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null, hashes[key], `Form file '${g.source}'`)
  }
}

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
  const { configPath: targetConfigPath, formsDirs, repoMode, repoNames, keySources: keySourcesFound } = await getSaveTargets()
  // the categories or the constants of the base configuration the designer puts in files of their
  // own : their files made in their local folder (CATEGORIES_PATH, CONSTANTS_PATH), their key taken out of the base (lib/configKeys.js)
  // no base configuration (deprecated, a new install has none) : every key no source gives goes to
  // its local folder, never into a new config.yaml
  const noBase = !fs.existsSync(targetConfigPath) && !String((await Settings.findConfigYaml())?.config_yaml ?? '').trim()
  const splitOut = newLocalSources(keySourcesFound, options.homes, noBase ? formsConfig : null)
  const keySourcesHeld = [...keySourcesFound, ...splitOut]
  // the configuration served now : a key a repository holds is written only when the save changes
  // it (the designer sends every key with each save of a form), the base only when one of its keys
  // changed (lib/configKeys.js)
  const served = keySourcesHeld.length ? await getBaseConfig().catch(() => undefined) : undefined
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
    const probe = path.resolve(formsPath(), g.source)
    if (g.source.includes("\0") || path.isAbsolute(g.source) || path.win32.isAbsolute(g.source) || g.source.split(/[\\/]/).includes("..") || !probe.startsWith(path.resolve(formsPath()) + path.sep)) {
      throw new Errors.BadRequestError(`Invalid form source '${g.source}': must be a path inside the forms folder`)
    }
  }

  // the folders other usages own inside a forms repository serving its forms from its root : its
  // playbooks folder, its vars folder (Repository.getAnsiblePath, getVarsFilesPath)
  const otherFolders = formsDirs.some((d) => d.name && !d.dedicated)
    ? [await Repository.getAnsiblePath(), await Repository.getVarsFilesPath()].filter(Boolean).map((f) => path.resolve(f))
    : []

  // resolve the target folder per group (own repo, then existing holder, then staging)
  for (const g of Object.values(groups)) {
    g.dir = resolveTargetDir(g.repository, g.source, formsDirs, (d, src) => fs.existsSync(path.join(d.path, src)))
    // A new file goes to the staging folder, and a Push moves it into the forms repository pushed
    // (Repository.flushStagingInto) : each check below is made where it is written, and in each one
    const into = [...(g.dir ? [g.dir] : []), ...(g.dir?.staging ? formsDirs.filter((d) => d.name) : [])]
    for (const d of into) {
      const target = path.join(d.path, g.source)
      // a file a usage type of a repository owns (a file giving roles:, credentials:, general:
      // ... of a repository holding them, config.yaml : lib/repoObjects/ownedPaths.js), in
      // whichever repository the file really lands (links followed) : never written as a forms
      // file
      const owner = await findOwner(target)
      if (owner) throw new Errors.ConflictError(`The form file '${g.source}' belongs to the ${owner.label} of repository '${owner.repository}': save the form to another file`)
      // a link of the repository, its file or a folder above it, never takes the save out of it, nor
      // into its .git folder ; one whose forms the save does not change is not written, so it passes
      if (d.name && !isRepositoryFile(Repo.checkoutOf(d.name), target) && !holdsForms(target, g.forms)) {
        throw new Errors.BadRequestError(`The form file '${g.source}' is a link that leads out of repository '${d.name}': save the form to another file`)
      }
      // the playbooks or the vars files of a repository serving its forms from its root, or a file
      // there holding no form (a playbook, an inventory) : not the forms', saving a form named
      // like one of its plays would replace it. A forms folder of its own holds forms only.
      if (!d.name || d.dedicated) continue
      if (otherFolders.some((f) => isInside(path.resolve(d.path), f) && (isInside(f, target) || isInside(f, realPathOf(target))))) {
        throw new Errors.ConflictError(`The form file '${g.source}' is in the playbooks or the vars files folder: save the form to another file`)
      }
      // (a ytt template is no such file : its forms are its result's, assertTemplatesKept below)
      const onDisk = fs.existsSync(target) && !isTemplateFile(target) ? readFileForms(target, g.source) : null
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

  // determine write target before locking to avoid querying settings inside the lock
  const configSettings = await Settings.findConfigYaml()
  const useDatabase = Settings.resolveConfigInDatabase(configSettings)

  // lock the working trees for the duration of the write so a concurrent
  // pull/sync/clone/reset can't run git on the same files (issue #414). All-or-
  // nothing : a failed claim rolls back the ones already taken and throws a
  // 'busy, try again' error before anything is written.
  const held = await claimAllOrRollback(repoNames,
    name => Repository.claimForWrite(name),
    (name, token) => Repository.releaseWrite(name, token))

  // declared once for both branches below : two `var backupfile` in the same
  // function scope is the same variable, so only the branch that runs assigns it
  let backupfile
  try {
    // a forms file changed since the designer read it (another tab, a pull) : refused before
    // anything is written, its hash the one the read gave (Form.fileHashes, lib/fileHash.js)
    assertFormsFilesUnchanged(Object.values(groups), options.hashes)
    // the copies the loader skipped (a form name another forms folder defines first) : never in
    // the payload, so a file holding one with other forms would lose it when written again ; kept
    const { skipped, unchecked: uncheckedOnDisk, templates } = await skippedCopies(formsDirs)
    // a forms file that is a ytt template : its change refused, before anything is written too
    assertTemplatesKept(Object.values(groups), templates)
    if (!repoMode) {
      // local mode : snapshot before overwriting (in repo mode the git history is the backup)
      backupfile=await Form.backup()
      logger.debug(backupfile ? `Succesfull backup to ${backupfile}` : "No backup was made, there is no config yet")
    } else if (useDatabase) {
      // repo mode, but the base config lives in the database : git covers the
      // forms, yet the DB config has no git history, so snapshot it (config only)
      // before overwriting so a bad config save can still be rolled back
      backupfile=await Form.backup(true)
      logger.debug(backupfile ? `Succesfull config backup to ${backupfile}` : "No config backup was made, there is no config yet")
    }

    // every form name the save is writing, across ALL folders - a file is only a deletion
    // candidate when none of the names it defines survive anywhere
    const savedFormNames = new Set(
      Object.values(groups).flatMap(g => (g.forms || []).map(f => f?.name)).filter(Boolean)
    )
    // the copies this version does not load (appVersion), by their key : saved without the check
    // of a form that loads
    const savedStatus = copyStatuses(Object.values(groups).flatMap(g => g.forms || []), appVersion)
    const unchecked = new Set(Object.values(groups).flatMap(g => g.forms || [])
      .filter((f, i) => savedStatus[i] !== undefined && savedStatus[i] !== USED && savedStatus[i] !== DUPLICATE)
      .map(f => copyKey(f)))
    // what the usage types own, and the files giving a type's key : never a candidate for removal,
    // as the loader never reads them
    const owned = await formsSkipTest()
    for (const dirEntry of formsDirs) {
      const dirGroups = Object.values(groups).filter(g => g.dir === dirEntry)
      const dirFiles = dirGroups.map(g => g.source)
      // write the surviving form files FIRST, then delete the leftovers : a crash
      // mid-write then leaves the old files intact (no hole) rather than a folder
      // that was emptied before the replacements were written.
      for (const g of dirGroups) {
        const target = path.join(dirEntry.path, g.source)
        // a ytt template, its forms sent as they were loaded (assertTemplatesKept) : left as it is
        if (templates.has(path.resolve(target))) continue
        const forms = g.forms
        // the forms of this file the designer never received (no name, failing validation)
        // are written back as they were, in their places : saving another form of the file
        // must not drop them (formsToKeep)
        let kept = []
        if (fs.existsSync(target)) {
          const onDisk = readFileForms(target, g.source)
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
        // ensure parent directory exists for nested paths
        fse.ensureDirSync(path.dirname(target));
        // step 1 : the file's text as the save makes it, and the one it has now (null : a new file)
        const next = formsFileText(forms, kept)
        const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
        // step 2 : a file whose forms the save does not change is not written at all : its text,
        // its comments and its start stay as they are
        if (before !== null && sameYaml(before, next)) continue
        // step 3 : written, starting with the document start marker (---), given it when it has
        // none : the save changes the file (savedYamlText)
        fs.writeFileSync(target, savedYamlText(next, before));
      }
      // a dedicated forms folder is fully managed : the yaml files of deleted
      // forms are removed ; a repository ROOT serving forms can hold unrelated
      // yaml files, there nothing is ever deleted. The staging folder is always
      // fully managed.
      // dirEntry.dedicated, NOT the basename : a repository named 'forms' has a ROOT path
      // ending in /forms, which the old test could not tell from a dedicated subfolder.
      const managed = !repoMode || dirEntry.staging || dirEntry.dedicated === true
      if (managed && fs.existsSync(dirEntry.path)) {
        for (const existing of listYamlFiles(dirEntry.path, owned)) {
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
            // a file a link of the repository reaches outside it is not the repository's to remove
            if (dirEntry.name && !isRepositoryFile(Repo.checkoutOf(dirEntry.name), fullPath)) {
              logger.warning(`Not removing '${existing}' from '${dirEntry.path}': a link leads to it, out of repository '${dirEntry.name}'`)
              continue
            }
            // a ytt template none of whose forms load : the designer never had them, and the names
            // in its text are not its forms'
            if (isTemplateFile(fullPath)) continue
            const onDisk = readFileForms(fullPath, existing)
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
                fs.writeFileSync(fullPath, savedYamlText(kept.map(k => k.text).join(""), fs.readFileSync(fullPath, 'utf8')))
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
            fse.removeSync(fullPath)
          }
        }
      }
    }

    // the base config only : categories, roles, constants - the forms are in their files
    delete formsConfig.forms
    // the base as it is now : its database copy, or its file (none : null, a new one)
    const baseNow = useDatabase ? configSettings.config_yaml : (fs.existsSync(targetConfigPath) ? fs.readFileSync(targetConfigPath, 'utf8') : null)
    // written whole : a base the save changes starts with the document start marker (---), given
    // it when it has none ; one it does not change stays as it is (savedYamlText)
    let configYaml = savedYamlText(yaml.stringify(formsConfig), baseNow)
    // the keys a repository holds : each written back to the file it was read from (its claim held
    // above), the rest into the base config, its other keys kept (lib/configKeys.js)
    if (keySourcesHeld.length) {
      const baseText = baseNow ?? ''
      // the base's text first : a change it refuses (a ytt template) refused before a file is
      // written ; null : none of its keys changed, nothing to write
      configYaml = mergeIntoBase(baseText, withoutHeldKeys(formsConfig, keySourcesHeld), served)
      // split out of the base : its key no longer there, never in two places
      if (splitOut.length && String(configYaml ?? baseText).trim()) configYaml = updateMapFile(configYaml ?? baseText, Object.fromEntries(splitOut.map((s) => [s.key, undefined])))
      await writeConfigKeys(formsConfig, keySourcesHeld, { claim: false, served, homes: options.homes })
    }

    // null, or the text the base has already : not written (a file the save does not change is
    // never touched)
    if (configYaml === null || (!useDatabase && configYaml === baseNow)) {
      logger.debug("The base config is unchanged: not written")
    } else if (noBase && !Object.values(yaml.parse(String(configYaml)) || {}).some(v => Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : v != null)) {
      // no base configuration, and nothing left for one : none made (config.yaml is deprecated)
      logger.debug("No base config, and nothing for one: not written")
    } else if (useDatabase) {
      logger.debug("Writing base config to database")
      await Settings.update({ config_yaml: configYaml })
    } else {
      logger.debug(`Writing base file '${targetConfigPath}'`)
      fse.ensureDirSync(path.dirname(targetConfigPath));
      fs.writeFileSync(targetConfigPath, configYaml);
    }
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
 *   fullPath (string): the file.
 *   filename (string): the file, relative to its forms folder.
 *
 * Returns:
 *   object|null: { forms: [{ name, notLoaded, isForm (of a form type, FORM_TYPES), text }],
 *   single (the file holds one form, not a list) } ; null when the file cannot be read or parsed as forms (the loader then left
 *   the whole file out).
 */
function readFileForms(fullPath, filename) {
  let raw
  let doc
  try {
    raw = fs.readFileSync(fullPath, "utf8")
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
 * Whether a forms file already holds the forms a save sends for it, so the save leaves it as it is.
 *
 * Args:
 *   abs (string): the file.
 *   forms (object[]): the forms sent for it, with their placement fields (repository, source).
 *
 * Returns:
 *   boolean: true when it does ; false when it is not there.
 */
function holdsForms(abs, forms) {
  if (!fs.existsSync(abs)) return false
  // eslint-disable-next-line no-unused-vars
  const written = forms.map(({ repository, source, ...form }) => form)
  return sameYaml(fs.readFileSync(abs, 'utf8'), formsFileText(written, []))
}

/**
 * The roles a configuration backup holds, for a check before it is restored.
 *
 * Args:
 *   backupName (string): the backup.
 *
 * Returns:
 *   object[]|null: its roles ; null when the backup holds no base configuration.
 */
Form.backupRoles = function(backupName){
  const suffix = getBackupSuffix(backupName)
  const file = configBackupPathForSource(backupConfigSource(backupName))+suffix
  if(!fs.existsSync(file)) return null
  return yaml.parse(fs.readFileSync(file,'utf8'))?.roles || []
}

Form.restore = async function(backupName,backupBeforeRestore){
  logger.info(`Restoring backup '${backupName}'`)
  var tmpbackup
  const { repoMode } = await getSaveTargets()
  // the SAME expression Form.restoreBackup routes on : with a different one this
  // guard could pass while the restore below still took the disk branch and wrote
  // config.yaml into a repository working tree (issue : config_source='database'
  // with a config_yaml that is still empty, e.g. right after switching source)
  const useDatabase = await resolveRestoreInDatabase()
  if (repoMode && !useDatabase) {
    // forms live in git repositories and no config is in the database : the
    // snapshots only cover the local folders, restoring them would not affect
    // the served forms
    throw new Error("Forms are managed in git repositories ; restore a previous state from the git history instead")
  }
  // in repo mode only the DB base config is restorable ; the forms stay in git
  const configOnly = repoMode
  try {
    // first backup current (config only in repo mode : no repo working tree is touched)
    // ; a null means nothing was snapshotted, so there is no rollback point either.
    // Snapshot the same source the restore is about to write : undoing a failed
    // restore of a 'file' / 'database' snapshot must reinstate that source, not
    // whatever happens to be the active one.
    tmpbackup=await Form.backup(configOnly,backupConfigSource(backupName))
    if(!tmpbackup){
      logger.warning("Could not snapshot the current config before restoring ; this restore can not be undone")
    }
    await Form.restoreBackup(backupName,configOnly)
    if(!backupBeforeRestore && tmpbackup)
      Form.remove(tmpbackup)
    return true
  }catch(e){
    logger.error(`Failed to restore '${backupName}'.` + e)
    if(tmpbackup){
      try{
        await Form.restoreBackup(tmpbackup,configOnly)
      }catch(err){
        logger.error(`Failed to undo failed restore '${tmpbackup}' !!`)
      }
    }
    return false
  }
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
// create the backup path, and clear backups past their retention
Form.initBackupFolder=function(){
  try{
    fs.mkdirSync(backupPath(), { recursive: true })
  }catch(e){
    logger.error("Failed to init backup folder\n",e)
  }
  Form.removeOld(appConfig.oldBackupDays) // read now : OLD_BACKUP_DAYS changes without a restart
}
export default  Form;
// the form file cache, for the tests
export { getFormsFromFile, walkYamlFiles };
