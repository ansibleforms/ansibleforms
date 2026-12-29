'use strict';
import Form from "../../models/form.model.js";
import Lock from "../../models/lock.model.js";
import Help from "../../models/help.model.js";
import Settings from "../../models/settings.model.js";
import path from "path";
import logger from "../../lib/logger.js";
import helpers from "../../lib/common.js";
import RestResult from "../../models/restResult.model.v2.js";
import os from "os";
import i18n from "../../lib/i18n.js";
import { auditConfigChange } from "../../lib/configAudit.js";
import EnvSettings from "../../lib/envSettings.js";
import Audit from "../../models/audit.model.js";
import { getStore, checkStore, listMounts, VAULT_STORE_NAME } from "../../secrets/providers/index.js";
import appConfig from "../../../config/app.config.js";

import { fileURLToPath } from 'url';
import Errors from '../../lib/errors.js';
import { keyEntryFiles, adoptKeyFiles } from '../../lib/configKeys.js';
import { readKeyedFile, writeKeyedFile } from '../../lib/keyedFiles.js';
import Repository from '../../models/repository.model.js';
import { configRepoFromPath } from '../../lib/forms-git.js';
import { formLinks, formCredentials } from '../../lib/formLinks.js';
import { workflowCredentials } from '../../models/workflowRun.js';
import yaml from 'yaml';
import { isAdminRequest, assertKeepsOwnAdmin } from '../../lib/adminGrants.js';
import { canonicalJson } from '../../lib/formEngine/output.js';
import { mayEnvVar } from '../../lib/settingsSections.js';
import { saveEnvValues, EnvSaveError, ENV_MASK } from '../../lib/envSave.js';
import RepoObjects from '../../lib/repoObjects/index.js';
import { formsIndex, formsOfFile, sentFileKeys, withUnsentFiles } from '../../lib/formsIndex.js';
import { designsAllForms, designsEverything, designerConfig, designerWarnings, designerForms, designerWorkflowFiles, designerSave, assertFilesShown, assertServerCodeKept } from '../../lib/designerForms.js';

/**
 * Refuses to a non-admin a configuration whose roles differ from the active ones. The roles
 * decide who is an admin and what every role may do : a designer who could edit them could
 * make themselves admin. Forms, categories and constants stay the designer's.
 *
 * Args:
 *   req (object): the request (the signed-in user).
 *   roles (object[]|null): the roles of the configuration about to be written ; null when it
 *     holds no base configuration.
 *
 * Raises:
 *   Errors.AccessDeniedError: a non-admin changes the roles.
 */
async function assertRolesUnchanged(req, roles) {
  if (roles === null || isAdminRequest(req)) return;
  const active = yaml.parse((await Settings.getActiveConfig().catch(() => '')) || '')?.roles || [];
  if (canonicalJson(active) !== canonicalJson(roles || [])) {
    throw new Errors.AccessDeniedError('Only an admin can change the roles');
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


const findList = async function(req,res){
  try{
    var userRoles = req?.user?.user?.roles || []
    logger.info("Getting forms list for roles " + userRoles.join(","))
    var formConfig = await Form.load(userRoles)
    // filter forms based on user roles, only return the forms, only return the properties
    // icon, image, name, description, tileClass
    // remove roles and remove constants
    delete formConfig.roles
    delete formConfig.constants
    // the forms are the user's roles' already ; the loader's warning of a name defined twice is
    // not, so without designAllForms the ones naming a form hidden from them are left out
    // (lib/designerForms.js)
    formConfig.warnings = await designerWarnings(formConfig.warnings, req?.user?.user)
    // this is sufficient for frontend to display the forms
    res.json(RestResult.single(formConfig))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsList'), helpers.getError(err)))
  }
}
const findOne = async function(req,res){
  try{
    var userRoles = req?.user?.user?.roles || []
    var formName = req.query.name
    if(!formName){
      return res.status(400).json(RestResult.error(i18n.t(req, 'config.formNameNotProvided')))
    }
    logger.info("Getting form config for " + formName)
    var formConfig = await Form.load(userRoles,formName)
    delete formConfig.roles
    delete formConfig.categories
    res.json(RestResult.single(formConfig))

  }catch(err){
    // Form.load throws AccessDeniedError for a form the caller's roles do not grant. A
    // bare 500 told the user the server had broken, and auditMiddleware files only
    // 401/403 as 'denied' - so a refused form open was recorded as a failure. 403, never
    // 401: a 401 makes the client's global interceptor drop the session.
    if (err.name === 'AccessDeniedError') {
      return res.status(403).json(RestResult.error(helpers.getError(err)))
    }
    if (err.name === 'NotFoundError') {
      return res.status(404).json(RestResult.error(helpers.getError(err)))
    }
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormConfig'), helpers.getError(err)))
  }
}
/**
 * The files the designer puts the categories and the constants in, as sent : { name: file } for
 * each, anything else left out (lib/configKeys.js checks each file).
 *
 * Args:
 *   homes (any): the request's homes.
 *
 * Returns:
 *   object: { categories, constants } ; each {} when not sent.
 */
const homesOf = (homes) => {
  const one = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).filter(([, f]) => typeof f === 'string' && f)) : {})
  return { categories: one(homes?.categories), constants: one(homes?.constants) }
}
// where the categories and the constants are : their repository, its files and each one's file
// ... and baseRepository : the repository the base configuration's file is in (a forms repository's
// config.yaml), null when it is local (the CONFIG_PATH file, the database copy) - a key no
// repository holds is then local too, and its Push moves it into one (adoptKeys)
const keyFiles = async function(req,res){
  try{
    const files = await keyEntryFiles()
    let baseRepository = null
    try{
      baseRepository = configRepoFromPath(await Repository.getConfigPath(), appConfig.repoPath) || null
    }catch(e){
      logger.warning(`Cannot tell where the base configuration is: ${helpers.getError(e)}`)
    }
    res.json(RestResult.single({ ...files, baseRepository }))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsConfig'), helpers.getError(err)))
  }
}

/**
 * Moves the local categories or constants (no repository held them) into the repository now used
 * for them, before the designer pushes it (lib/configKeys.js adoptKeyFiles) : only for the user
 * holding the designer lock.
 *
 * Args:
 *   req (object): the request ; body { key ('categories' or 'constants'), repository }.
 *   res (object): the response : { key, repository, files }.
 */
const adoptKeys = async function(req,res){
  try{
    const lock = await Lock.status(req.user.user)
    if(!lock.match){
      return res.status(423).json(RestResult.error(i18n.t(req, 'config.designerLocked'), lock.free ? 'Start the designer first' : i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username })))
    }
    const key = req.body?.key
    // the value served now : written to the repository when no local file gives it
    let served
    try{
      served = (await Form.load(undefined, '', true, true))?.[key]
    }catch(e){
      logger.warning(`Cannot read the base configuration's ${key}: ${helpers.getError(e)}`)
    }
    res.json(RestResult.single(await adoptKeyFiles(key, req.body?.repository, { served })))
  }catch(err){
    Errors.ReturnError(res, err)
  }
}
/**
 * A file of the categories or the constants as it is on disk, whole (the Designer's YAML tab of a
 * file : its top key, every entry, its comments), with the hash its save sends back
 * (lib/keyedFiles.js).
 *
 * Args:
 *   req (object): the request ; query { key ('categories' or 'constants'), repository ('' : the
 *     local forms folder), file }.
 *   res (object): the response : { usage, repository, file, text, hash }.
 */
const keyFile = async function(req,res){
  try{
    const { key, repository, file } = req.query || {}
    if(!['categories','constants'].includes(key)) throw new Errors.BadRequestError(`'${key}' is neither the categories nor the constants`)
    res.json(RestResult.single(await readKeyedFile({ usage: key, repository, file })))
  }catch(err){
    Errors.ReturnError(res, err)
  }
}

/**
 * Writes a file of the categories or the constants whole, as the Designer's YAML tab has it, once
 * checked (lib/keyedFiles.js writeKeyedFile) : only for the user holding the designer lock.
 *
 * Args:
 *   req (object): the request ; query { key, repository, file } ; body { text (the file's text,
 *     '' to remove it), hash (the hash its read gave, '' for a new file) }.
 *   res (object): the response : { usage, repository, file, text, hash, removed }.
 */
const saveKeyFile = async function(req,res){
  try{
    const lock = await Lock.status(req.user.user)
    if(!lock.match){
      return res.status(423).json(RestResult.error(i18n.t(req, 'config.designerLocked'), lock.free ? 'Start the designer first' : i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username })))
    }
    const { key, repository, file } = req.query || {}
    if(!['categories','constants'].includes(key)) throw new Errors.BadRequestError(`'${key}' is neither the categories nor the constants`)
    res.json(RestResult.single(await writeKeyedFile({ usage: key, repository, file }, req.body?.text, req.body?.hash)))
  }catch(err){
    Errors.ReturnError(res, err)
  }
}
/**
 * The configuration as the Designer is given it : every form (loadFullConfig), and without
 * designAllForms only the forms of the user's roles, the subforms they use read only
 * (lib/designerForms.js).
 *
 * Args:
 *   user (object): the user, their roles and options.
 *
 * Returns:
 *   Promise<object>: { categories, roles, constants, forms }.
 */
async function shownConfig(user){
  var forms = await Form.load(undefined,undefined,true) // true means load all forms, not just the ones for the user
  return designsAllForms(user) ? forms : await designerConfig(forms, user, await Form.unloaded())
}
const findAll = async function(req,res){
  try{
    var user = req?.user?.user || {}
    if(!user.roles.includes("admin") && !user.options?.showDesigner){
      return res.status(403).json(RestResult.error(i18n.t(req, 'config.onlyAdminsOrDesigners')))
    }
    // the base configuration's categories and constants into files of their own first, when the
    // start could not move them yet (a config.yaml made from the template since) : the designer
    // shows each file whole ; a failure is said, the read goes on
    await Settings.moveBaseKeysToFilesQuietly()
    const shown = await shownConfig(user)
    // the hash of each forms file shown, sent back with a save : a file changed meanwhile refused
    // (Form.fileHashes)
    const fileHashes = await Form.fileHashes(shown?.forms)
    // the forms files that are ytt templates : the designer shows them read only
    const templatedFiles = await Form.templatedFiles(shown?.forms)
    // ?index : each form summarized, its file read whole when it is opened (GET /config/formsfile,
    // lib/formsIndex.js)
    const forms = req.query?.index ? formsIndex(shown?.forms) : shown?.forms
    res.json(RestResult.single({ ...shown, forms, fileHashes, templatedFiles }))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsConfig'), helpers.getError(err)))
  }
}

/**
 * The forms of one forms file, whole, as the Designer is given them, with the file's hash : the
 * Designer reads a file when one of its forms is opened (lib/formsIndex.js).
 *
 * Args:
 *   req (object): the request : its query { repository (none : the local forms folder), source }.
 *   res (object): the response : { forms, hash } (no hash : the file is not on disk).
 */
const formsFile = async function(req,res){
  try{
    var user = req?.user?.user || {}
    if(!user.roles.includes("admin") && !user.options?.showDesigner){
      return res.status(403).json(RestResult.error(i18n.t(req, 'config.onlyAdminsOrDesigners')))
    }
    const { repository, source } = req.query || {}
    if(typeof source !== 'string' || !source) throw new Errors.BadRequestError('A forms file is required (source)')
    const shown = await shownConfig(user)
    const forms = formsOfFile(shown?.forms, repository || null, source)
    const hashes = await Form.fileHashes(forms)
    res.json(RestResult.single({ forms, hash: Object.values(hashes)[0] }))
  }catch(err){
    Errors.ReturnError(res, err)
  }
}

const backups = function(req,res){
  try{
    var backups = Form.backups()
    res.json(RestResult.single(backups))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetBackups'), helpers.getError(err)))
  }
}
// Writes the managed env file. Values already set in the real environment are refused
// rather than written : dotenv will not overwrite them, so the save would look like it
// worked and change nothing.
const saveEnv = async function(req,res){
  try{
    const updates = req.body || {}
    const names = Object.keys(updates)
    if(names.length === 0){
      return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedSaveEnvVars'), i18n.t(req, 'config.noEnvVarsGiven')))
    }
    // a part of the settings on its own (lib/settingsSections.js) : only its variables change
    const outside = names.filter((name) => !mayEnvVar(req, name))
    if(outside.length){
      return res.status(403).json(RestResult.error(i18n.t(req, 'config.failedSaveEnvVars'), `${i18n.t(req, 'errors.noSettingsAccess')} (${outside.join(', ')})`))
    }
    // the general, defaults, links, MCP and chat assistant repositories' files, before (the
    // language is the defaults', the Designer's link the links', the MCP switches the MCP's, the
    // chat's switch the chat assistant's) : their changed variables written into them after, each
    // into its own page's file only, under their repositories' write claims, taken first
    // (RepoObjects.holding)
    const restart = await RepoObjects.holding(['general', 'defaults', 'links', 'mcp', 'chat_assistant'], async () => {
      const before = await RepoObjects.snapshots(['general', 'defaults', 'links', 'mcp', 'chat_assistant'])
      // checked, written, applied, audited : as a General repository's pull (lib/envSave.js)
      const { restartRequired } = await saveEnvValues(updates, { user: req.user?.user, ip: req.ip })
      await RepoObjects.appUpdatedAll(before)
      return restartRequired
    })
    return res.json(RestResult.single({ message: i18n.t(req, 'config.envVarsSaved'), changed: names, restartRequired: restart }))
  }catch(err){
    if(err instanceof EnvSaveError){
      return res.status(err.status).json(RestResult.error(i18n.t(req, 'config.failedSaveEnvVars'), err.message))
    }
    logger.error(helpers.getError(err))
    return res.status(err.status || 500).json(RestResult.error(i18n.t(req, 'config.failedSaveEnvVars'), helpers.getError(err)))
  }
}

// the secrets' names : their values never leave the server (lib/envSettings.js)
const SECRET_ENV_NAME = EnvSettings.SECRET_ENV_NAME;
const MASK = ENV_MASK;
// the state an unset secret is in : the page says it instead of the mask
const SECRET_STATES = { ENCRYPTION_SECRET: 'default', ACCESS_TOKEN_SECRET: 'random' };

// Deprecated since 7 (removed in 8) : the Vault page these served is replaced by the
// secret stores page (/api/v2/secretstore/:id/check and /mounts). They now answer for the
// store named `vault`, which is what the old page configured.
//
// Connection test. Read only : token/lookup-self proves the address, token and namespace
// without touching a secret.
let vaultEndpointsWarned = false;
function warnVaultEndpoints(){
  if (vaultEndpointsWarned) return;
  vaultEndpointsWarned = true;
  logger.deprecated("/api/v2/config/vault/* is deprecated since 7 and removed in 8 - use /api/v2/secretstore/{id}/check and /mounts");
}

const vaultCheck = async function(req,res){
  warnVaultEndpoints()
  try{
    const info = await checkStore(await getStore(VAULT_STORE_NAME))
    Audit.log({ user: req.user?.user, ip: req.ip, action: 'vault.check', outcome: 'success', targetType: 'vault', target: info.addr })
    return res.json(RestResult.single(info))
  }catch(err){
    const message = helpers.getError(err)
    // the address is what was tested, and it is known even when the test failed - the
    // success branch records it, so leaving it off here made the failures the only vault
    // rows with no target. VAULT_ADDR is an address, not a credential (that is VAULT_TOKEN)
    Audit.log({ user: req.user?.user, ip: req.ip, action: 'vault.check', outcome: 'failure', targetType: 'vault', target: 'vault', detail: { reason: message } })
    return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedVaultCheck'), message))
  }
}

// The KV mounts the configured token can see. Read only, and deliberately quiet: the page
// falls back to a text field when this fails, so a 403 or an unreachable Vault is not an
// error worth shouting about.
const vaultMounts = async function(req,res){
  warnVaultEndpoints()
  try{
    return res.json(RestResult.list(await listMounts(await getStore(VAULT_STORE_NAME))))
  }catch(err){
    logger.debug(`Could not list vault mounts: ${helpers.getError(err)}`)
    return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedVaultMounts'), helpers.getError(err)))
  }
}

const env = async function(req,res){
  try{
    // get help
    var help = await Help.get()
    // only get the environment variables
    var envSection = help.filter(x => x.name=='Environment Variables')[0]
    if(!envSection){
      logger.error("Could not find 'Environment Variables' section in help.yaml")
      return res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetEnvVars'), i18n.t(req, 'config.envVarsNotFound')))
    }
    help = envSection.items
    const managed = await EnvSettings.readManaged()
    // cleanup a bit (hide passwords and secrets and set default values)
    var env = help.map(x => {
      var item={}
      item.name = x.name
      if(process.env[x.name]){
        item.set=true
        item.value=process.env[x.name]
      }else{
        item.set=false
        item.value=x.default
        if(item.name=='HOME_PATH'){
          item.value=os.homedir()
        }        
        if(item.value && item.value.toString().includes('PERSISTENT')){
          item.value=item.value?.replace("%PERSISTENT_FOLDER%",path.resolve(__dirname + "/../../persistent"))
        }        
      }
      item.secret = SECRET_ENV_NAME.test(x.name)
      if(item.secret){
        item.value = item.set ? MASK : null
      }
      // the two secrets an admin should see the state of, never the value : set, or the
      // public default (ENCRYPTION_SECRET : stored passwords readable with the source code), or
      // a random one each start (ACCESS_TOKEN_SECRET : every session ends at a restart)
      if(SECRET_STATES[x.name]){
        item.secretState = item.set ? 'set' : SECRET_STATES[x.name]
      }
      // The documentation from help.yaml, which the settings page renders under each
      // variable. It is public by nature - help.yaml ships in the repo and is published
      // on the docs site - so only the VALUE is ever redacted, never the description.
      item.short = x.short || null
      // an optional one-line hint, written for the settings page : the full description
      // is often a paragraph shared by several variables, which reads as boilerplate
      item.hint = x.hint || null
      // editing metadata : 'refused' (never editable, with the reason), 'live' (takes
      // effect on save), 'rte' (read by an RTE, set where it runs) or 'restart' (saved, but
      // needs a restart). `overridden` means the
      // real environment holds this value, so writing the managed file cannot change it.
      item.editable = EnvSettings.classify(x.name)
      item.refusedReason = EnvSettings.REFUSED[x.name] || null
      // read by a socket-mode RTE from its runner page as well (the RTE tab) : said beside it
      item.runnerPage = EnvSettings.RUNNER_PAGE.has(x.name)
      item.overridden = item.editable !== 'refused' && EnvSettings.isOverridden(x.name, managed)
      // With ALLOW_ENV_EDIT=0 the store itself is not ours to write, so nothing on the
      // page is editable. Reported per variable, with a reason, rather than by hiding the
      // fields : an operator still needs to read the values in force. Applied AFTER
      // `overridden` is computed - doing it before made every row look merely refused and
      // lost the more specific "this value comes from the real environment" signal.
      if(!appConfig.allowEnvEdit){
        item.editable = 'refused'
        item.refusedReason = item.refusedReason
          || (item.overridden ? null : EnvSettings.ENV_EDIT_DISABLED_REASON)
      }
      // a restart applies a new path but does not move what is already at the old one
      item.relocates = EnvSettings.RELOCATES.has(x.name)
      // another page's or the deployment's : not shown on this page (lib/envSettings.js)
      item.ownedElsewhere = EnvSettings.OWNED_ELSEWHERE.test(x.name)
      item.description = x.description || null
      item.type = x.type || null
      item.allowed = x.allowed || null
      // a list of some of its choices : ticked in a dropdown (the client's BsPickList)
      item.pick = x.multiple ? (x.choices || []).map((choice) => choice.name) : null
      // a list of one's own, added and removed (BsPickList's own) : the alternatives of a regular
      // expression (pattern, words), or names with commas between (list), and what an empty one is
      item.pickOwn = typeof x.multiple === 'string' ? x.multiple : ''
      item.pickEmpty = x.empty || 'none'
      // the values that mean an empty one ('0' : no proxy), the first the one written
      item.pickNone = (x.none || []).map(String)
      // its choices in words, in their order ; one only the environment may set (not in allowed) is
      // offered while it is the value
      const allowed = String(x.allowed || '').split(',').map((name) => name.trim())
      const titled = (x.choices || []).filter((choice) => choice.title)
      const listed = titled.some((choice) => allowed.includes(String(choice.name)))
      item.options = titled
        .filter((choice) => !listed || allowed.includes(String(choice.name)) || String(choice.name) === String(item.value))
        .map((choice) => ({ value: String(choice.name), label: String(choice.title) }))
      // the values that make the instance less safe, and what to say then
      item.risk = x.risk ? { values: x.risk.values.map(String), text: x.risk.text } : null
      // replaced by another : shown only while it is set
      item.deprecated = /\(deprecated\)$/.test(x.short || '')
      // the documented default, kept separate from item.value : for an unset variable
      // the two are the same, but for one that IS set the default is still worth showing
      item.default = x.default ?? null
      return item
    });
    // a part of the settings on its own (lib/settingsSections.js) : only its variables
    res.json(RestResult.single(env.filter((item) => mayEnvVar(req, item.name))))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetEnvVars'), helpers.getError(err)))
  }
}
const restore = async function(req,res){
  var lock
  var user=req.user.user
  // a backup replaces every form : not for a designer limited to the forms of their roles
  if(!designsAllForms(user)){
    return res.status(403).json(RestResult.error(i18n.t(req, 'config.failedRestoreForms'), "Restoring a backup replaces every form: it needs the role option designAllForms"))
  }
  // whether THIS request took the lock. A restore replaces the whole config, so it
  // must not run next to a designer session ; but when the caller is not already in
  // the designer the lock is ours only for the duration of the write and has to be
  // handed back - a stranded lock makes every later config write answer 423.
  var lockAcquired=false
  try{
    lock = await Lock.status(user)
    if(lock.free){
      try{
        await Lock.set(user)
        lockAcquired=true
      }catch(err){
        // fail silent : a disabled designer must not block a restore
      }
    }
  }catch(err){
    logger.error("Failed to get lock: ",err)
    return res.status(500).json(RestResult.error(i18n.t(req, 'config.failedRestoreForms'), helpers.getError(err,"Failed to get lock: ")))
  }
  if(lock.match || lock.free){
    try{
      var backupName=req.params.backupName
      var backupBeforeRestore=(req.query.backupBeforeRestore=="true")?true:false
      if(!backupName){
        return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedRestoreNoName')))
      }
      try {
        await assertRolesUnchanged(req, Form.backupRoles(backupName))
      } catch (err) {
        if (err instanceof Errors.AccessDeniedError) return res.status(403).json(RestResult.error(i18n.t(req, 'config.failedRestoreForms'), err.message))
        throw err
      }
      var restore = await Form.restore(backupName,backupBeforeRestore)
      if(restore) {
        res.json(RestResult.single(null));
      }else{
        res.status(500).json(RestResult.error(i18n.t(req, 'config.failedRestoreBackup', { name: req.params.backupName })))
      }
    }catch(err){
      // an invalid backup name (no '.bak.<timestamp>' suffix) is the caller's
      // mistake : answer 400, not a server error
      if (err instanceof Errors.BadRequestError) {
        return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedRestoreForms'), err.message))
      }
      res.status(500).json(RestResult.error(i18n.t(req, 'config.failedRestoreForms'), helpers.getError(err)))
    }finally{
      // release ONLY when we took it : lock.match means the designer already held
      // it before this call and expects to keep it
      if(lockAcquired){
        try{
          await Lock.delete(user, { onlyMine: true })
        }catch(err){
          logger.error(`Failed to release the designer lock after the restore: ${helpers.getError(err)}`)
        }
      }
    }
  }else{
    res.status(423).json(RestResult.error(i18n.t(req, 'config.designerLocked'), i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username })))
  }
}
const save = async function(req,res){
  var lock
  var user=req.user.user
  // Checked BEFORE the lock is taken. It used to sit after it, so an empty body
  // returned 400 having already claimed the lock and left it claimed.
  if(req.body.constructor === Object && Object.keys(req.body).length === 0){
      return res.status(400).json(RestResult.error(i18n.t(req, 'errors.requiredFields')));
  }
  // whether THIS request took the lock. The designer already holds it (lock.match)
  // and expects to keep it ; any other caller - the config editor, an import - only
  // borrows it for the write and must hand it back, or every later config write
  // answers 423 and needs a manual unlock. Same rule as restore() above.
  var lockAcquired=false
  try{
    lock = await Lock.status(user)
    if(lock.free){
      try{
        await Lock.set(user)
        lockAcquired=true
      }catch(err){
        // fail silent : a disabled designer must not block a save
      }
    }
  }catch(err){
    logger.error("Failed to get lock: ",err)
    return res.status(500).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), helpers.getError(err,"Failed to get lock")))
  }
  if(lock.match || lock.free){
    const newConfig = new Form(req.body);
    try{
      // files : the forms of these files only were sent (the Designer reads a file when it is
      // opened) ; every other file's forms put back as they are on disk, so the rest of the save
      // sees the whole document (lib/formsIndex.js)
      const files = sentFileKeys(req.body?.files)
      if(files){
        try {
          newConfig.forms = withUnsentFiles(newConfig.forms, (await shownConfig(user))?.forms, files)
        } catch (err) {
          return res.status(400).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), helpers.getError(err)))
        }
      }
      // the roles are the admin's : a designer saves forms, categories and constants
      let incomingRoles = null
      try { incomingRoles = Form.parse(newConfig)?.roles || [] } catch { incomingRoles = null }
      try {
        await assertRolesUnchanged(req, incomingRoles)
        // an admin's save never takes admin away from them
        await assertKeepsOwnAdmin(req, incomingRoles)
      } catch (err) {
        if (err instanceof Errors.AccessDeniedError) return res.status(403).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), err.message))
        if (err instanceof Errors.ConflictError) return res.status(409).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), err.message))
        throw err
      }
      // without designAllForms : what the user sent laid over the forms they do not see, kept as
      // they are ; a hidden form's name, a changed read-only subform, a form without one of their
      // roles refused (lib/designerForms.js)
      // and without designAllPlaybooks or designAllWorkflows : a form naming a playbook or a workflow
      // hidden from the user refused, by the forms as they are before this save ; and without any of
      // the three, a new or changed expression or query the server runs (lib/designerForms.js)
      try {
        let sent = null
        let unread = null
        try { sent = Form.parse(newConfig) || {} } catch (e) { sent = null; unread = e }
        if(!designsEverything(user)){
          // not read : refused as Form.save would refuse it (a 400), nothing laid over
          if(sent === null) throw new Errors.BadRequestError(helpers.getError(unread))
          const stored = await Form.load(undefined,undefined,true)
          // no expression nor query the forms do not have already (it would read the hidden files)
          assertServerCodeKept(sent.forms, stored.forms, user)
          if(!designsAllForms(user)) newConfig.forms = yaml.stringify({ ...sent, forms: designerSave(sent.forms, stored.forms, user, await Form.unloaded()) })
        }
        if(sent) await assertFilesShown(sent.forms, user)
      } catch (err) {
        if (err instanceof Errors.ApiError) return res.status(err.status).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), err.message))
        throw err
      }
      // the designer writes the whole document, so the previous one has to be read
      // before the save to get a role delta out of it
      var previousConfig = await Settings.getActiveConfig().catch(() => '')
      // a name taken said without where, to a designer limited to some forms
      // homes : the file the designer puts each category and constant in
      const homes = homesOf(req.body?.homes)
      var forms = await Form.save(newConfig, { conceal: !designsAllForms(user), homes, hashes: req.body?.hashes })
      if(forms) {
        // read back what was actually written rather than re-serializing req.body :
        // the stored document is what the recorded hash has to describe
        var savedConfig = await Settings.getActiveConfig().catch(() => '')
        auditConfigChange({
          user,
          ip: req.ip,
          oldYaml: previousConfig,
          newYaml: savedConfig,
          source: 'designer',
        })
        res.json(RestResult.single(null));
      }else{
        res.status(500).json(RestResult.error(i18n.t(req, 'config.failedSaveForms')))
      }
    }catch(err){
      // a refusal of what the user sent (lib/errors.js) answers with its own status and
      // message : an invalid form 400, a forbidden change 403, a duplicate form name 409.
      // Only a real failure (a disk, a database, a repository) stays a 500.
      if (err instanceof Errors.ApiError && err.status) {
        return res.status(err.status).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), helpers.getError(err)))
      }
      res.status(500).json(RestResult.error(i18n.t(req, 'config.failedSaveForms'), helpers.getError(err)))
    }finally{
      // release ONLY when we took it, exactly as restore() does
      if(lockAcquired){
        try{
          await Lock.delete(user, { onlyMine: true })
        }catch(err){
          logger.error(`Failed to release the designer lock after the save: ${helpers.getError(err)}`)
        }
      }
    }
  }else{
    res.status(423).json(RestResult.error(i18n.t(req, 'config.designerLocked'), i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username })))
  }

}
const validate = function(req,res){
  const newConfig = new Form(req.body);
  //handles null error
  if(req.body.constructor === Object && Object.keys(req.body).length === 0){
      return res.status(400).json(RestResult.error(i18n.t(req, 'errors.requiredFields')));
  }
  try{
    // convert to object
    var formsConfig = Form.parse(newConfig)
    // validate against json schema ; the copies this version does not load (appVersion) left out,
    // as a save leaves them out
    formsConfig = Form.validate(formsConfig, { skipUnchecked: true })
    if(formsConfig) {
      res.json(RestResult.single(null));
    }else{
      res.status(400).json(RestResult.error(i18n.t(req, 'config.failedValidateForms')))
    }
  }catch(err){
    // what parse and validate refuse is the user's mistake, as on a save (Form.save) : a 400
    // with its message, where a 500 read as a broken server
    const status = err instanceof Errors.ApiError && err.status ? err.status : 400
    res.status(status).json(RestResult.error(i18n.t(req, 'config.failedValidateForms'), helpers.getError(err)))
  }
}

// every form's name, for the datasources' and the schedules' form dropdown : reached only with
// showSettings or allowScheduledJobs, the rights over every form's datasources and schedules (the
// schedules list names every schedule's form), so the designer's role options designAllForms,
// designAllPlaybooks and designAllWorkflows do not narrow it
/**
 * The names of the forms a dropdown picks from (a schedule's, a stored job's) : every form for a
 * user of the settings or the schedules, only those their roles open for a user who may only
 * store jobs (a stored job is only ever made of such a form). Subforms are left out : they are
 * never launched on their own.
 *
 * Args:
 *   req (object): the request, its user's options and roles.
 *   res (object): the response : the list of { name }.
 */
const formNames = async function(req,res){
  try{
    const user = req?.user?.user || {}
    const everyForm = !!(user.options?.showSettings || user.options?.allowScheduledJobs)
    // Step 1 : every form, or only those the user's roles open
    var formConfig = everyForm ? await Form.load(undefined,undefined,true) : await Form.load(user.roles || [])
    // loadFullConfig=true keeps subforms in the list, but they can't be launched
    // standalone, so exclude them from the schedules form dropdown
    const names = [...new Set((formConfig.forms || [])
      .filter(f => f.type !== 'subform')
      .map(f => f.name)
      .filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
    res.json(RestResult.list(names.map(n => ({ name: n }))))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsList'), helpers.getError(err)))
  }
}

// every form with the roles that open it and where its jobs run (lib/formLinks.js) : the Forms
// tabs of the settings pages (a role, a group, a user, a runner)
const formsLinked = async function(req,res){
  try{
    var formConfig = await Form.load(undefined,undefined,true)
    // reached with a part of the settings only, and designAllForms off : the forms their designer
    // shows, never the hidden ones (lib/designerForms.js)
    res.json(RestResult.list(formLinks(designerForms(formConfig.forms, req?.user?.user))))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsList'), helpers.getError(err)))
  }
}

// the credentials each form names (subforms included), and the forms that build one at launch :
// a credential's Used by tab
const formsCredentials = async function(req,res){
  try{
    var formConfig = await Form.load(undefined,undefined,true)
    // with the connections settings only, and designAllForms off : the forms their designer shows
    // (lib/designerForms.js)
    res.json(RestResult.list(formCredentials(designerForms(formConfig.forms, req?.user?.user))))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsList'), helpers.getError(err)))
  }
}

// the credentials each of the designer's workflows names (its job template nodes') : a
// credential's Used by tab
const workflowsCredentials = async function(req,res){
  try{
    // with the connections settings only, and designAllWorkflows off : the workflow files their
    // designer shows (lib/designerForms.js)
    res.json(RestResult.list(await workflowCredentials(await designerWorkflowFiles(req?.user?.user))))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsList'), helpers.getError(err)))
  }
}

// designer-accessible config mode: whether the active config lives in the
// database. Uses the shared Settings.resolveConfigInDatabase helper (the same
// config_source/env resolution used across the models) so designers (who may
// not have settings access) can learn the mode without hitting the settings
// endpoint.
const configMode = async function(req,res){
  try{
    const settings = await Settings.findConfigYaml()
    const configInDatabase = Settings.resolveConfigInDatabase(settings)
    res.json(RestResult.single({ configInDatabase }))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsConfig'), helpers.getError(err)))
  }
}

// Designer-accessible: is the STORED config a ytt template?
//
// The designer must know, because a save writes the ytt EXPANSION and would destroy the
// template. It could only ask GET /api/v2/settings/config, which needs settings access -
// so a designer without it got a 403, the client assumed "not templated" and the save went
// through. Same reasoning as configMode above.
//
// Only the boolean is returned, never the config text, so this grants a designer nothing
// they could not already get from the designer's own load.
const configTemplated = async function(req,res){
  try{
    // its base and each file a repository holds a key in, as they are written (Settings.isTemplated)
    res.json(RestResult.single({ templated: await Settings.isTemplated() }))
  }catch(err){
    res.status(500).json(RestResult.error(i18n.t(req, 'config.failedGetFormsConfig'), helpers.getError(err)))
  }
}

export default {
  keyFile,
  saveKeyFile,
  findList,
  formsLinked,
  formsCredentials,
  workflowsCredentials,
  findOne,
  findAll,
  formsFile,
  keyFiles,
  adoptKeys,
  backups,
  env,
  saveEnv,
  vaultCheck,
  vaultMounts,
  restore,
  save,
  validate,
  formNames,
  configMode,
  configTemplated
};

export { assertRolesUnchanged };
