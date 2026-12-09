import logger from "../lib/logger.js";
import Settings from '../models/settings.model.js';
import { DEFAULT_LOGO } from '../lib/defaultlogo.js';
import Ssh from '../models/ssh.model.js';
import Job from '../models/job.model.js';
import Schema, { importSsoEnvOnce } from '../models/schema.model.js';
import mysql from "../models/db.model.js";
import Repository from '../models/repository.model.js';
import Schedule from '../models/schedule.model.js';
import RepoObjects from '../lib/repoObjects/index.js';
import { importAllRepositories } from '../lib/repoContent.js';
import { importLocalContent } from '../lib/contentImport.js';
import BackupModel from '../models/backup.model.js';
import cronService from '../services/cron.service.js';
import appConfig from "../../config/app.config.js";
import User from "../models/user.model.js";
import Group from "../models/group.model.js";
import Token from "../models/token.model.js";
import { applyConfigSeed } from "../lib/seed.js";
import { rotateEncryptionKey } from "../lib/keyRotation.js";
import { importVaultFromEnvOnce } from "../secrets/importVaultEnv.js";
import { importSyslogFromEnvOnce } from "../lib/syslogServers.js";
import { nodeId } from "../lib/role.js";
import { die } from "../lib/die.js";
import { abandonAndResumeOnce } from "../lib/jobResume.js";
import { confirmWorkerLock } from "../lib/workerLock.js";
import { ENABLED } from "../lib/enabledRecords.js";

// The worker's start : the database bootstrap and every background task. It runs only in the
// process holding the worker lock (lib/workerLock.js) - AF_ROLE unset, or a worker - so
// whatever runs here runs once per database, however many app nodes share it.
//
// The bootstrap half (schema, admin, default rows, ssh key, vault import, seed) may run again :
// POST /api/v2/schema re-enters it after creating the schema, and a worker that started on a
// database without one retries it (init/worker.js). The background half (the boot sweeps, the
// cron registry, the schedule queue) starts once per process : starting it again doubled
// every loop and left the first set of system tasks running next to the second.
let backgroundStarted = false;

export async function sleep(millis) {
  return new Promise(resolve => setTimeout(resolve, millis));
}

// don't start until mysql is ready
export async function waitForDatabase() {
  var MYSQL_IS_READY = false
  while(!MYSQL_IS_READY){
    try{
      logger.info("Waiting for mysql to start")
      await mysql.do("SELECT 1")
      MYSQL_IS_READY = true
    }catch(e){
      logger.warning("Mysql not ready yet")
      await sleep(5000)
    }
  }
  logger.info("Mysql is ready")
}

/**
 * @returns {Promise<boolean>} whether the schema is ready
 * @param {object} [opts]
 * @param {boolean} [opts.boot] True only on the worker's start (init/worker.js). A seed
 *   failure is FATAL there - the process must not come up misconfigured. It must NOT be
 *   fatal when init() is re-entered from POST /api/v2/schema, because process.exit()
 *   inside a request handler kills the server in response to an API call - and that
 *   endpoint is unauthenticated while the database has no accounts. There the failure is
 *   thrown so the caller answers with an error instead.
 */
// One run at a time in a process : the worker's schema retry, POST /api/v2/schema and the boot
// can each ask for it. A second caller waits for the run in progress and gets its result,
// rather than patching the schema and applying the seed next to it.
let initRun = null;
/**
 * Reads the Designer's files into the database : the repositories' (forms, categories,
 * constants, roles, vars, inventories, workflows, runtime environments : what changed in git
 * while no worker ran, lib/repoContent.js), then once the local files of before 7.11.0 (the
 * local folders, the base configuration's roles, categories and constants, the staged forms ; a
 * new install gets the seed's files, lib/contentImport.js). Runs on a ready schema only : at the
 * start, or when the worker's retry has just created or upgraded it.
 *
 * Returns:
 *   Promise<void>: a failure of the local import is logged ; the next start tries it again.
 */
async function importContent(){
  logger.info("Reading the repositories' Designer files into the database")
  await importAllRepositories()
  try {
    await importLocalContent()
  } catch (e) {
    logger.error(`The Designer's local files could not be imported into the database: ${e.message}`)
  }
}

const init = function(opts = {}){
  if (!initRun) initRun = initOnce(opts).finally(() => { initRun = null; });
  return initRun;
};

const initOnce = async function({ boot = false } = {}){


  let adminGroupId = undefined;

  await waitForDatabase()

  // Bootstrap an empty database.
  //
  // Until now a fresh install started, logged "please create the schema via the
  // /schema endpoint" and waited for somebody to call it. A declarative deployment
  // (kubernetes/ArgoCD) cannot express "and then a human clicks", so an empty
  // database provisions itself here.
  //
  // isEmpty() is the ONLY safe precondition : create_schema_and_tables.sql DROPs all
  // 16 tables first. It deliberately does not use schemaIsReady (false for a single
  // missing column, or a patch that could not apply) nor isProvisioned() (false for a
  // database full of forms and jobs whose users table happens to be empty) - driving
  // an automatic create from either would destroy a live database to fix a small gap.
  if(appConfig.allowSchemaCreation){
    try{
      if(await Schema.isEmpty()){
        logger.notice("The database holds no AnsibleForms tables: creating the schema")
        // asked again under the schema lock : POST /api/v2/schema on an app node may be
        // creating it at this very moment
        await Schema.createTables({ onlyIf: () => Schema.isEmpty() })
      }
    }catch(err){
      // not fatal : hasSchema() below reports what is missing, and the /schema
      // endpoint is still there as the manual route
      logger.error("Failed to create the schema automatically: " + (err.message || err))
    }
  }

  // check Schema
  var schemaIsReady
  // why the upgrade of an existing schema did not complete (its backup failed, or a patch did) :
  // null when it did, or when there was nothing to upgrade. Everything below that writes with the
  // new schema (the seed) is skipped then, and this is what the log names, not what fails next
  let upgradeFailed = null
  try{
    var schemaresult = await Schema.hasSchema()
    if(schemaresult.data.failed.length>0){
      logger.warning("Schema is not up to date")
      for(let i=0;i<schemaresult.data.success.length;i++){
        logger.info(schemaresult.data.success[i])
      }
      for(let i=0;i<schemaresult.data.failed.length;i++){
        logger.error(schemaresult.data.failed[i])
      }
      // Schema exists but has issues - continue with caution
      schemaIsReady = false
    }else{
      logger.info("Schema is up to date")
      schemaIsReady = true
    }

  }catch(err){
    var result = err.result
    if(result?.data){
      if(result.data.failed.length>0){
        for(let i=0;i<result.data.success.length;i++){
          logger.info(result.data.success[i])
        }
        for(let i=0;i<result.data.failed.length;i++){
          logger.error(result.data.failed[i])
        }
      }
    }else{
      logger.error("Fatal error: " + err)
      throw err
    }
    // step : the schema is there, but its upgrade did not complete - name the real cause
    if(err.message === "Patching failed"){
      upgradeFailed = result.data.backupFailed
        ? "the backup before the upgrade failed, so the database was not upgraded. Fix the backup (MYSQLDUMP_COMMAND, BACKUP_PATH, the backup's error is logged above), or set UPGRADE_BACKUP=0 to upgrade without one"
        : `a patch failed (${result.data.failed.slice(0, 3).join("; ")}${result.data.failed.length > 3 ? "; ..." : ""}). Fix what it names; the backup before the upgrade can be skipped with UPGRADE_BACKUP=0`
    }
    // Schema is missing - stop initialization here
    schemaIsReady = false
  }

  // Only continue with group/user creation if schema is ready
  if(upgradeFailed){
    logger.error(`The database upgrade did not complete: ${upgradeFailed}. The worker tries it again every 30 seconds`)
  }else if(!schemaIsReady){
    logger.warning("Schema is not ready, skipping group and user initialization")
    logger.warning("Please create the schema via the /schema endpoint")
    // Continue to start the app so the /schema endpoint is available
  }else{
    // check admins groups
    logger.info("Checking admins group exists")
    try{
      var adminGroupName = "admins"
      var adminGroup = await Group.findByName(adminGroupName)
      if(!adminGroup){
        logger.info(`Group ${adminGroupName} not found, creating it`)
        adminGroupId = await Group.create({name:adminGroupName})
        logger.info(`Created admins group with id ${adminGroupId}`)
      }else{
        adminGroupId = adminGroup.id
        logger.info(`Found admins group with id ${adminGroupId}`)
      }
    }catch(err){
      logger.error("Failed to check/create admins group: " + err)
    }

    // check admin user
    logger.info("Checking admin user exists")
    try{
      var adminUsername = appConfig.adminUsername
      var adminUser = await User.findByUsername(adminUsername)
      if(!adminUser){
        logger.info(`Admin user ${adminUsername} not found, creating it`)
        var adminPassword = appConfig.adminPassword
        await User.create({username:adminUsername,email:'',password:adminPassword,group_id:adminGroupId})
        logger.info(`Created admin user ${adminUsername}`)
      }else if(appConfig.reinitAdmin){
        // Recovery hatch: REINIT_ADMIN=1 was set. Force-reset the admin
        // password and re-attach to the admins group. Logged loudly so the
        // operator notices if it stays enabled across restarts.
        logger.warning(`REINIT_ADMIN=1 detected: resetting password and group for admin user '${adminUsername}'`)
        try{
          await User.update({password:appConfig.adminPassword,group_id:adminGroupId}, adminUser.id)
          logger.warning(`REINIT_ADMIN: admin user '${adminUsername}' has been recreated. UNSET REINIT_ADMIN now.`)
        }catch(e){
          logger.error(`REINIT_ADMIN: failed to reset admin user '${adminUsername}': ${e.message || e}`)
        }
      }else{
        logger.info(`Admin user ${adminUsername} already exists`)
      }
    }catch(err){
      logger.error("Failed to check/create admin user: " + err)
    }
  }

  // let's check other database records like settings,ldap. if no record exists, create them, this is for fresh install
  logger.info("Checking database records")
  const records = {
    ldap:{name:(await import('../lib/ldapDirectories.js')).DEFAULT_NAME,position:1,server:'',port:389,ignore_certs:1,enable_tls:0,cert:'',ca_bundle:'',bind_user_dn:'',bind_user_pw:'',search_base:'',username_attribute:'sAMAccountName',groups_attribute:'memberOf',enable:0,groups_search_base:'',group_class:'',group_member_attribute:'',group_member_user_attribute:'',groupfilter:''},    
    settings:{url:'',config_yaml:''},
    chat_settings:{provider:'',api_key:'',base_url:'',model:'',max_turns:20,max_tool_rounds:6,timeout_seconds:60,allow_job_status:1,auth_type:'',api_version:'',request_user:'',extra_headers:'',ignore_certs:0}
  }
 
  for(let record in records){
    try{
      const result = await mysql.do(`SELECT * FROM AnsibleForms.${record}`)
      if(result.length==0){
        logger.warning(`No record found for ${record}, creating it`)
        var obj = records[record]
        var keys = Object.keys(obj)
        var values = keys.map((key)=>{return obj[key]})
        var sql = `INSERT INTO AnsibleForms.${record}(${keys.join(",")}) VALUES(${values.map(()=>{return "?"}).join(",")})`
        await mysql.do(sql,values)
      }
    }catch(err){
      logger.error(`Failed to check/create ${record}: ` + err)
    }
  }

  // seed the default logo on fresh installs and on upgrades that just added
  // the logo column ; afterwards it is never null again (removing a custom
  // logo resets it to the default instead)
  try{
    if(await Settings.getLogo()===null){
      logger.warning("No logo found, seeding the default AnsibleForms logo")
      await Settings.setLogo(DEFAULT_LOGO)
    }
  }catch(err){
    logger.error("Failed to check/seed the default logo: " + err)
  }

  logger.info("All database records are checked")

  // Refusing to start says why on stderr too (lib/die.js) - but only at boot : never exit the
  // process for an API call (POST /api/v2/schema re-enters init), throw instead
  async function refuseToStart(message){
    if(!boot){
      logger.error(message)
      throw new Error(message)
    }
    await die(message)
  }

  logger.info("Checking ssh keys")
  Ssh.generate(false)
    .catch((err)=>{
      logger.warning("Failed to generate ssh keys: " + err)
    })

  // the folder each repository reads as its root (models/repo.model.js folderOf) : known before
  // the seed, the boot pulls and the read of the objects below
  await Repository.refreshPaths()

  const startBackground = !backgroundStarted
  if(startBackground){
    backgroundStarted = true

    // the jobs this process followed before it restarted, and the jobs nobody follows (from
    // before 7, when no job named its node). A job another app node follows is left alone :
    // that node is alive, or the worker's dead-node sweep ends it (Job.abandonDeadNodes).
    // Once per process : a dedicated worker did its own at its start already, and abandoning
    // them again would take back the jobs it just followed again (only the untracked ones go) ;
    // the ones still running on their runner (an AWX template) are followed again (#1084)
    logger.info("Checking old jobs")
    abandonAndResumeOnce(nodeId, { untracked: true })
    .then(({ abandoned })=>{
      if(abandoned) logger.warning(`Abandoned ${abandoned} jobs`)
    })
    .catch((err)=>{
      logger.error("Failed to abandon jobs: " + err)
    })

    logger.info("Checking stale repository claims")
    // awaited : the boot clone/pull below use the atomic status='running' claim, so a
    // stale one must be released first or they'd be rejected. Only the stale ones : this
    // worker's own from before it restarted, those of nodes that went away, and those from
    // before 7 - an app node's live claim (a designer sync) is left alone.
    try {
      const reset = await Repository.releaseStaleClaims({ atStart: true })
      if(reset) logger.warning(`Released ${reset} stale repository claim(s)`)
    } catch(err) {
      logger.error("Failed to release stale repository claims: " + err)
    }
  }

  // Declarative config seed (CONFIG_SEED_PATH).
  //
  // It MUST come after releaseStaleClaims and before the cron/rebase bootstrap below.
  // Creating a seeded repository fires Repository.clone WITHOUT awaiting it, and that
  // clone takes the atomic status='running' claim. Run earlier, the release then
  // wiped the claim of a clone that was still running - marking a healthy repository
  // 'failed' and letting the rebase_on_start block start a SECOND git process in the
  // same directory. In this position the claim survives, so that block is correctly
  // rejected for a repository the seed is already cloning, and a seeded cron is still
  // registered by initializeAll() in this same boot.
  //
  // A broken seed refuses to start, on purpose : running on the previous configuration
  // would mean an instance that no longer matches the manifest describing it, with
  // nothing saying so. Only the worker applies it, so app nodes may run as replicas ;
  // a second worker waits for the worker lock.
  // the VAULT_* variables of before 7 become the secret store `vault`, once. Before the
  // seed, so a seed that declares `vault` takes the imported row over.
  if(schemaIsReady){
    // the stored secrets on ENCRYPTION_SECRET : re-encrypted when it changed. First : the
    // imports and the seed below write secrets with it
    try{
      // secrets encrypted with a key that is not given : running would read every one of them
      // as garbage, so it does not start, and says what to set
      const rotated = await rotateEncryptionKey()
      if(rotated.unknownKey) await refuseToStart("The stored secrets were encrypted with another key than ENCRYPTION_SECRET: set ENCRYPTION_SECRET_PREVIOUS to it, nothing was changed")
    }catch(err){
      await refuseToStart("Could not re-encrypt the stored secrets with ENCRYPTION_SECRET, nothing was changed: " + (err.message || err))
    }
    try{
      await importVaultFromEnvOnce()
    }catch(err){
      logger.error("Could not import the VAULT_* environment variables: " + (err.message || err))
    }
    // the LOG_SYSLOG_* variables of before 7 become the syslog server `syslog`, once
    try{
      await importSyslogFromEnvOnce()
    }catch(err){
      logger.error("Could not import the LOG_SYSLOG_* environment variables: " + (err.message || err))
    }
    // ENABLE_SSO and SSO_AUTO_LOGIN, removed in 7.3, become the SSO providers' Enabled and
    // Skip the login page, once ; while either is still set every start says it is ignored
    try{
      await importSsoEnvOnce()
    }catch(err){
      logger.error("Could not import the ENABLE_SSO and SSO_AUTO_LOGIN environment variables: " + (err.message || err))
    }
  }

  // the seed writes with this release's schema : on a schema whose upgrade did not complete it
  // failed on the first missing column, and that seed error is what the process died with,
  // hiding the cause (the backup before the upgrade, most often). Skipped instead, said why ; the
  // worker retries this bootstrap (init/worker.js), and the seed applies once the upgrade has
  if(upgradeFailed){
    if(appConfig.configSeedPath){
      logger.error(`The config seed was not applied: the database upgrade did not complete (${upgradeFailed}). It is applied once the upgrade has run`)
    }
  }else{
    try {
      await applyConfigSeed({ schemaIsReady })
    } catch (err) {
      await refuseToStart("Config seed failed, refusing to start: " + (err.message || err))
    }
  }

  if(!startBackground){
    // re-entered : the background below is running already, but a schema created or upgraded
    // just now has the Designer's files still to import (the first start's import found no
    // table), and schedules and repository crons the registry has not seen
    if(schemaIsReady) await importContent()
    await cronService.resync()
    return schemaIsReady
  }

  // the repositories' objects read in first, in their fixed order (credentials, secret stores,
  // what signs in with them, then the others) : what changed in git while no worker ran is what
  // the app starts with, and the schedules what the cron service registers
  logger.info("Synchronizing the objects of the repositories (credentials, runners, schedules ...)")
  await RepoObjects.syncAll()

  // the Designer's files into the database, on a schema that has their table
  if(schemaIsReady) await importContent()

  logger.info("Initializing cron service for scheduled tasks")
  // Initialize all cron jobs from database (repositories, schedules)
  await cronService.initializeAll();

  logger.info("Initializing system maintenance tasks")
  // Initialize system maintenance cron jobs (abandoned jobs, token cleanup, backups, etc.)
  await cronService.initializeSystemTasks(Job, Token, BackupModel, appConfig);

  logger.info("Pulling repositories")
  mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE rebase_on_start=1 AND ${ENABLED}`)
  .then((repositories)=>{
    repositories.map((repo)=>{
      logger.info("Pulling " + repo.name)
      Repository.clone(repo.name).catch((e)=>{
        logger.warning(`Failed to pull repository ${repo.name}: ${e.message || e}`)
      })
    })
  })
  .catch((e)=>{
    logger.warning(`Failed to query repositories for rebase_on_start: ${e.message || e}`)
  })

  // the schedules : a queue in the database, processed one at a time

  async function checkSchedules(){
    try{
      // only while this process holds the worker lock, confirmed on the lock's connection : a
      // worker that lost it (another took over, the database unreachable) launches nothing,
      // and picks the queue up again once the lock is its own again
      if(!(await confirmWorkerLock().catch(() => false))){
        logger.debug("Not holding the worker lock, the schedule queue waits")
        return
      }
      // logger.info("Checking schedules")
      // one schedule at a time : wait while one is still launching
      const running = await mysql.do("SELECT id FROM AnsibleForms.`schedule` WHERE state='running'",undefined,true)
      if(running.length>0){
        logger.debug("A schedule is still launching, checking again later")
        return
      }
      // logger.info("No schedule is running, checking for queued schedules")
      const schedules = await mysql.do("SELECT id, name FROM AnsibleForms.`schedule` WHERE state='queued' ORDER BY queue_id LIMIT 1",undefined,true)
      if(schedules.length>0){
        logger.info("Found queued schedule")
        const schedule = schedules[0]
        logger.info(`Importing schedule '${schedule.name}'`)
        try{
          await Schedule.launch(schedule.id)
        }catch(e){
          logger.error(`Failed to launch schedule '${schedule.name}': ` + e)
        }
      }
    }catch(e){
      logger.error(e)
    }finally{
      // Schedule the next execution
      setTimeout(checkSchedules,10000)
    }
  }

  // Initial call to start the process, after releasing what a crash left 'running' : the
  // check above refuses to dequeue anything while one is, so leaving it would disable every
  // scheduled run (the expired stored jobs are swept by the system task at 4:00, cron.service.js)
  Schedule.releaseStale({ atStart: true })
    .then((released) => { if (released) logger.warning(`Released ${released} schedule(s) left at 'running' by a previous run`) })
    .catch((e) => logger.error("Failed to release stale running schedules: " + e))
    .finally(() => setTimeout(checkSchedules,10000))

  return schemaIsReady
}

export default init