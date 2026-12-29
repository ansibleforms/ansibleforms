import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { normalizeBaseUrl } from "../src/lib/baseurl.js";

// the admin password of a new install when ADMIN_PASSWORD is not set : public, in the docs
// and this source, so a login with it must change it first (Middleware.passwordChangeGate)
export const DEFAULT_ADMIN_PASSWORD = "AnsibleForms!123";

/**
 * JOBS_LIST_SIZE : how many of the newest jobs the jobs list loads, 10 to 10000 (1000 when
 * unset or not a number).
 *
 * Args:
 *   value (string): the variable.
 *
 * Returns:
 *   number: the size.
 */
export function jobsListSize(value) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return 1000;
  return Math.min(10000, Math.max(10, n));
}

/**
 * RTE_FILES_MAX_MB : the biggest folder sent to an RTE that has no files of its own
 * (RTE_FILES=transfer), in MB. 512 when unset, not a number, or not above 0 : a typo must never
 * switch the limit off (Number("abc") is NaN, and any size compared with NaN passes).
 *
 * Args:
 *   value (string): the variable.
 *
 * Returns:
 *   number: the limit, in MB.
 */
export function rteFilesMaxMb(value) {
  const n = Number(value);
  if (value === undefined || value === null || String(value).trim() === "" || !Number.isFinite(n) || n <= 0) return 512;
  return n;
}

/**
 * AWX_WORKFLOW_POLL_MAX_SECONDS : the longest wait between two polls of a running AWX workflow
 * while none of its nodes changes. 15 when unset or not a number ; at least 1 (every second, the
 * tracker's pace before 7.9.1), at most 300, so a node's end is never seen minutes late.
 *
 * Args:
 *   value (string): the variable.
 *
 * Returns:
 *   number: the wait, in seconds.
 */
export function awxWorkflowPollMaxSeconds(value) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return 15;
  return Math.min(300, Math.max(1, n));
}

/**
 * AWX_WEBSOCKET : whether AWX workflows are followed through the AWX websocket (#1612), polling
 * as the fallback. Off when unset ; on for 1, true or yes.
 *
 * Args:
 *   value (string): the variable.
 *
 * Returns:
 *   boolean: true when on.
 */
export function awxWebsocketOn(value) {
  return ["1", "true", "yes"].includes(String(value ?? "").trim().toLowerCase());
}

/**
 * AWX_WEBSOCKET_FALLBACK_SECONDS : how long the AWX websocket may stay down before the workflows
 * it followed are polled again. 30 when unset or not a number ; 0 (at once) to 600.
 *
 * Args:
 *   value (string): the variable.
 *
 * Returns:
 *   number: the wait, in seconds.
 */
export function awxWebsocketFallbackSeconds(value) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return 30;
  return Math.min(600, Math.max(0, n));
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * The 32-byte AES key of a secret : the secret followed by a fixed pad, cut to 32 characters.
 * Without a secret it is the public default, in this source.
 *
 * Args:
 *   secret (string): ENCRYPTION_SECRET (or ENCRYPTION_SECRET_PREVIOUS) ; empty : the default.
 *
 * Returns:
 *   string: the key.
 */
function encryptionKeyOf(secret) {
  return ((secret || "undefinedvOVH6sdmpNWjRRIqCc7rdxs") + "vOVH6sdmpNWjRRIqCc7rdxs01lwHzfr3").substring(0, 32);
}

var app_config = {
  port: process.env.PORT || 8000,
  // host the app under a url subpath, for example behind a reverse proxy (issue #106)
  // BASE_URL=/ansibleforms => app is served under https://host/ansibleforms/
  // normalized to "" for root hosting, or "/subpath" (leading slash, no trailing slash)
  baseUrl: normalizeBaseUrl(process.env.BASE_URL),
  nodeEnvironment: process.env.NODE_ENV || "production",
  showObservability: (process.env.SHOW_OBSERVABILITY ?? 1) == 1,
  showDesigner: (process.env.SHOW_DESIGNER ?? 1) == 1,
  allowSchemaCreation: (process.env.ALLOW_SCHEMA_CREATION ?? 1) == 1,
  configPath: process.env.CONFIG_PATH || path.resolve(__dirname + "/../persistent/config.yaml"),
  // Declarative config seed for the admin objects (awx, credentials, oauth2 providers,
  // repositories, ldap, mail/url). Empty = feature off. NOT the same thing as configPath,
  // which holds the forms configuration - see https://ansibleforms.com/seed.
  configSeedPath: process.env.CONFIG_SEED_PATH || "",
  // When the seed file is re-read and re-applied when its content changed : a 5-field cron in
  // LOG_TZ (the system task configSeedReload, changed on its page, Jobs > System). Empty : its
  // default, every minute (server/src/lib/systemTasks.js SYSTEM_TASKS). A poll rather than a
  // watcher on purpose : a mounted ConfigMap is updated by swapping the ..data symlink, which
  // fs.watch on the file never sees, and kubelet takes up to a minute to do it anyway - so a
  // watcher would buy no time it could use.
  configSeedReloadCron: (process.env.CONFIG_SEED_RELOAD_CRON || "").trim(),
  // DEPRECATED since 7.8.0, removed in 8.0.0 : the same in seconds, as it was set before (0 :
  // off). Kept as set ("" : not set), read only while CONFIG_SEED_RELOAD_CRON is not set, as a
  // cron (server/src/lib/seedReloadCron.js).
  configSeedReloadSeconds: (process.env.CONFIG_SEED_RELOAD_SECONDS || "").trim(),
  // Whether the settings pages may write persistent/.env. Turn this off where the
  // environment is declared elsewhere (kubernetes ConfigMap, docker-compose, ArgoCD) :
  // there the file is either ephemeral, so a save is silently lost at the next restart,
  // or durable, so it drifts away from the manifest that is supposed to be authoritative.
  allowEnvEdit: (process.env.ALLOW_ENV_EDIT ?? 1) == 1,
  formsFolderPath: process.env.FORMS_FOLDER_PATH || path.resolve(__dirname + "/../persistent/forms"),
  // staging area for new forms in repository mode : they live here until a
  // 'Push to repo' assigns them to a chosen repository (issue #414)
  formsStagingPath: process.env.FORMS_STAGING_PATH || path.resolve(__dirname + "/../persistent/forms_staging"),
  nightlyBackupRetention: parseInt(process.env.NIGHTLY_BACKUP_RETENTION || "30", 10),
  // How long audit entries are kept. The trail is append only, so without a sweep
  // it grows for ever - set to 0 to disable the sweep and keep everything.
  auditRetentionDays: parseInt(process.env.AUDIT_RETENTION_DAYS || "365", 10),
  // How long finished jobs and their output are kept. Job output is longtext and
  // nothing pruned it before, so this is the table that grows without limit on a
  // busy instance.
  // DEFAULT 90 days since 7.6.0. Set to 0 to disable the sweep and keep every job;
  // the health page reports the size so the growth stays visible.
  jobRetentionDays: parseInt(process.env.JOB_RETENTION_DAYS || "90", 10),
  // How long a stored job may stay unused (no job launched from it) before the daily cleanup
  // removes it. DEFAULT 0 : never, so nothing changes on an upgrade. A stored job may ask for
  // fewer days of its own, never more (lib/storedJobExpiry.js).
  storedJobUnusedDays: parseInt(process.env.STORED_JOB_UNUSED_DAYS || "0", 10),
  // How long a job may stay paused (a workflow or a playbook, Job.pause) before the Paused jobs
  // system task aborts it, in hours. DEFAULT 24 : a paused playbook holds an RTE slot, its memory
  // and its connections, and its tokens may expire. 0 : never aborted.
  jobPauseMaxHours: parseInt(process.env.JOB_PAUSE_MAX_HOURS ?? "24", 10),
  // How long a job waits for an approval that has no timeout of its own (a form's approval.timeout,
  // a workflow node's) before the End expired approvals system task rejects it, in hours. DEFAULT 0 :
  // it waits until someone decides, so nothing changes on an upgrade.
  approvalMaxHours: Math.max(0, parseInt(process.env.APPROVAL_MAX_HOURS || "0", 10) || 0),
  // When the system tasks run, each a 5-field cron in LOG_TZ (changed on the task's page,
  // Jobs > System). Empty : the task's own default (server/src/lib/systemTasks.js SYSTEM_TASKS),
  // so the defaults are declared in one place only.
  abandonedJobsCron: (process.env.ABANDONED_JOBS_CRON || "").trim(),
  deadNodesCron: (process.env.DEAD_NODES_CRON || "").trim(),
  scheduleEndsCron: (process.env.SCHEDULE_ENDS_CRON || "").trim(),
  approvalTimeoutsCron: (process.env.APPROVAL_TIMEOUTS_CRON || "").trim(),
  scheduleResyncCron: (process.env.SCHEDULE_RESYNC_CRON || "").trim(),
  tokenCleanupCron: (process.env.TOKEN_CLEANUP_CRON || "").trim(),
  auditCleanupCron: (process.env.AUDIT_CLEANUP_CRON || "").trim(),
  jobCleanupCron: (process.env.JOB_CLEANUP_CRON || "").trim(),
  nightlyBackupCron: (process.env.NIGHTLY_BACKUP_CRON || "").trim(),
  storedJobCleanupCron: (process.env.STORED_JOB_CLEANUP_CRON || "").trim(),
  // Whether the system tasks that only tidy up run on their cron (changed on the task's page,
  // Jobs > System, beside its cron). DEFAULT true ; false or 0 turns one off, Run now still runs it
  // (server/src/lib/systemTasks.js canDisable : the others can never be turned off).
  nightlyBackupEnabled: !/^(false|0)$/i.test((process.env.NIGHTLY_BACKUP_ENABLED || "").trim()),
  jobCleanupEnabled: !/^(false|0)$/i.test((process.env.JOB_CLEANUP_ENABLED || "").trim()),
  auditCleanupEnabled: !/^(false|0)$/i.test((process.env.AUDIT_CLEANUP_ENABLED || "").trim()),
  storedJobCleanupEnabled: !/^(false|0)$/i.test((process.env.STORED_JOB_CLEANUP_ENABLED || "").trim()),
  tokenCleanupEnabled: !/^(false|0)$/i.test((process.env.TOKEN_CLEANUP_ENABLED || "").trim()),
  configSeedReloadEnabled: !/^(false|0)$/i.test((process.env.CONFIG_SEED_RELOAD_ENABLED || "").trim()),
  // How often the runner hub's own loops run, each a whole number of seconds (changed on the loop's
  // page, Jobs > System). Empty : the loop's own default (server/src/lib/systemTasks.js HUB_LOOPS),
  // so the defaults and the bounds are declared in one place only.
  runnerDispatchSeconds: (process.env.RUNNER_DISPATCH_SECONDS || "").trim(),
  runnerDialSeconds: (process.env.RUNNER_DIAL_SECONDS || "").trim(),
  runnerPruneSeconds: (process.env.RUNNER_PRUNE_SECONDS || "").trim(),
  pausedJobsCron: (process.env.PAUSED_JOBS_CRON || "").trim(),
  // Serve the MCP server for AI agents on /api/v2/mcp. Off by default : it is a new way
  // in, and an operator should opt in to it.
  enableMcp: (process.env.ENABLE_MCP ?? 0) == 1,
  // MCP : read only (no launch_job, no relaunch_job), and which forms it offers - all the
  // user's forms, or only those offered in the chat assistant (enableForChat)
  mcpReadOnly: (process.env.MCP_READ_ONLY ?? 0) == 1,
  mcpChatFormsOnly: (process.env.MCP_CHAT_FORMS_ONLY ?? 0) == 1,
  // The chat assistant in the browser (a model provider on the Chat assistant admin page
  // is needed too). Off by default : it sends form definitions and values to a model
  // provider, which an operator decides. It applies without a restart (envSettings.js).
  enableChat: (process.env.ENABLE_CHAT ?? 0) == 1,
  // Validate the field values of every launch from the browser or the REST API against the
  // form's rules (the same engine as the MCP server). enforce (default) = refuse, and run the
  // extravars the server builds ; log = log what would be refused ; off = no check at all.
  // Unset or unknown is enforce : a typo must not switch the check off. Read at every launch.
  launchValidation: ['off', 'log', 'enforce'].includes(String(process.env.LAUNCH_VALIDATION || '').trim().toLowerCase())
    ? String(process.env.LAUNCH_VALIDATION).trim().toLowerCase() : 'enforce',
  // failed logins (lib/loginThrottle.js) : an account locks after this many in a row, an
  // address after LOGIN_MAX_FAILURES_PER_IP, for LOGIN_LOCKOUT_MINUTES ; 0 turns a limit off
  loginMaxFailures: Math.max(0, parseInt(process.env.LOGIN_MAX_FAILURES ?? 5, 10) || 0),
  loginMaxFailuresPerIp: Math.max(0, parseInt(process.env.LOGIN_MAX_FAILURES_PER_IP ?? 30, 10) || 0),
  loginLockoutMinutes: Math.max(0, parseInt(process.env.LOGIN_LOCKOUT_MINUTES ?? 15, 10) || 0),
  // the shortest password a person may set through the API (lib/passwordPolicy.js) ; 0 : no length
  passwordMinLength: Math.max(0, parseInt(process.env.PASSWORD_MIN_LENGTH ?? 8, 10) || 0),
  // the Content-Security-Policy of the web app (lib/csp.js) ; 0 sends it report only. At startup.
  contentSecurityPolicy: (process.env.CONTENT_SECURITY_POLICY ?? 1) != 0,
  // requests a minute from one address on the authentication routes (lib/authRateLimit.js)
  authRateLimit: Math.max(0, parseInt(process.env.AUTH_RATE_LIMIT ?? 120, 10) || 0),
  useYtt: (process.env.USE_YTT ?? 0) == 1,
  yttDangerousAllowAllSymlinkDestinations: (process.env.YTT_DANGEROUS_ALLOW_ALL_SYMLINK_DESTINATIONS ?? 0) == 1,
  yttAllowSymlinkDestinations: process.env.YTT_ALLOW_SYMLINK_DESTINATIONS || "",
  yttLibData: {},
  yttVarsPrefix: process.env.YTT_VARS_PREFIX || "",
  helpPath: path.resolve(__dirname + "/../help.yaml"),
  encryptionSecret: encryptionKeyOf(process.env.ENCRYPTION_SECRET),
  // the key the stored secrets were encrypted with before ENCRYPTION_SECRET was changed : they
  // are re-encrypted with the new one on the next start (lib/keyRotation.js), then it is unused.
  // The public default is tried too, so setting ENCRYPTION_SECRET for the first time needs none.
  encryptionSecretPrevious: process.env.ENCRYPTION_SECRET_PREVIOUS ? encryptionKeyOf(process.env.ENCRYPTION_SECRET_PREVIOUS) : null,
  encryptionSecretDefault: encryptionKeyOf(""),
  // without ENCRYPTION_SECRET the key above is the fallback in this public source : index.js
  // warns at startup. The fallback itself stays - changing it would make every credential
  // already stored with it unreadable.
  encryptionSecretIsDefault: !process.env.ENCRYPTION_SECRET,
  homePath: process.env.HOME_PATH || os.homedir(),
  uploadPath: process.env.UPLOAD_PATH || path.resolve(__dirname + "/../persistent/uploads"),
  varsFilesPath: process.env.VARS_FILES_PATH || path.resolve(__dirname + "/../persistent/vars"),
  // the inventories a playbook form names (inventory: <name>) when no repository holds them
  inventoryPath: process.env.INVENTORY_PATH || path.resolve(__dirname + "/../persistent/inventories"),
  workflowsPath: process.env.WORKFLOWS_PATH || path.resolve(__dirname + "/../persistent/workflows"),
  // the roles, the categories and the constants no repository holds, in files of their own
  // (lib/configKeys.js) ; config.yaml's moved into them once (Settings.moveBaseKeysToFiles)
  rolesPath: process.env.ROLES_PATH || path.resolve(__dirname + "/../persistent/roles"),
  categoriesPath: process.env.CATEGORIES_PATH || path.resolve(__dirname + "/../persistent/categories"),
  constantsPath: process.env.CONSTANTS_PATH || path.resolve(__dirname + "/../persistent/constants"),
  repoPath: process.env.REPO_PATH || path.resolve(__dirname + "/../persistent/repositories"),
  formsBackupPath: process.env.FORMS_BACKUP_PATH || path.resolve(__dirname + "/../persistent/forms_backups"),
  // parseInt : a string here makes the age comparison in Form.removeOld either NaN
  // (prunes nothing) or, with "0", "older than today" - which deletes the snapshot
  // Form.restore is about to read
  oldBackupDays: parseInt(process.env.OLD_BACKUP_DAYS || "60", 10),
  filterJobOutputRegex: process.env.REGEX_FILTER_JOB_OUTPUT || "\\[low\\]",
  // how many of the newest jobs the jobs list loads (10 to 10000)
  jobsListSize: jobsListSize(process.env.JOBS_LIST_SIZE),
  // REINIT_ADMIN=1 forces a one-time recreation of the local `admin` user
  // (and its admins group) at startup, using ADMIN_USERNAME / ADMIN_PASSWORD.
  // Intended as a recovery hatch only — unset after use. NOT a runtime auth bypass.
  reinitAdmin: (process.env.REINIT_ADMIN ?? 0) == 1,
  // Cap on JSON / urlencoded request bodies (form designer, extravars, etc.).
  // Defaults to 50 MB; override via API_BODY_LIMIT_MB.
  apiBodyLimitMb: parseInt(process.env.API_BODY_LIMIT_MB ?? "50", 10) || 50,
  // Cap on a single uploaded file (in GB). Default 10 GB to allow upgrade
  // artifacts; override via UPLOAD_MAX_GB. Set to 0 to disable the cap.
  uploadMaxGb: parseInt(process.env.UPLOAD_MAX_GB ?? "10", 10),
  enableDbQueryLogging: (process.env.ENABLE_DB_QUERY_LOGGING ?? 0) == 1,
  enableConfigInDatabase: (process.env.ENABLE_CONFIG_IN_DATABASE ?? 0) == 1,
  // the playbook output an RTE stores per stream at most ; the playbook goes on past it
  processMaxBuffer: parseInt(process.env.PROCESS_MAX_BUFFER, 10) || 50 * 1024 * 1024,
  // the biggest folder (MB) packed for an RTE with RTE_FILES=transfer (lib/jobFiles.js)
  rteFilesMaxMb: rteFilesMaxMb(process.env.RTE_FILES_MAX_MB),
  adminUsername: process.env.ADMIN_USERNAME || "admin",
  adminPassword: process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD,
  awxApiPrefix: process.env.AWX_API_PREFIX || "/api/v2",
  // the longest wait (seconds) between two polls of a running AWX workflow while none of its nodes
  // changes (runners/awx/api.js trackWorkflowJob) ; 1 polls every second, as before 7.9.1
  awxWorkflowPollMaxSeconds: awxWorkflowPollMaxSeconds(process.env.AWX_WORKFLOW_POLL_MAX_SECONDS),
  // AWX workflows followed through the AWX websocket (runners/awx/websocket.js, #1612), and how
  // long it may stay down before they are polled again
  awxWebsocket: awxWebsocketOn(process.env.AWX_WEBSOCKET),
  awxWebsocketFallbackSeconds: awxWebsocketFallbackSeconds(process.env.AWX_WEBSOCKET_FALLBACK_SECONDS),
  backupPath: process.env.BACKUP_PATH || path.resolve(__dirname + "/../persistent/backups"),
  mysqldumpCommand: process.env.MYSQLDUMP_COMMAND || "mariadb-dump --ssl-verify-server-cert=OFF",
  mysqlCommand: process.env.MYSQL_COMMAND || "mariadb --ssl-verify-server-cert=OFF",
  // Seconds allowed for the dump and the replay. Cmd.executeSilentCommand defaults to 60,
  // which neither of these can honour on a real database - and the restore is the one
  // operation where being killed part way is destructive, because the dump it is
  // replaying drops and recreates each table in turn. One hour by default.
  backupCommandTimeoutSeconds: parseInt(process.env.BACKUP_COMMAND_TIMEOUT_SECONDS, 10) > 0
    ? parseInt(process.env.BACKUP_COMMAND_TIMEOUT_SECONDS, 10)
    : 3600,
  // Seconds a REST call of the expression functions (fnRestBasic, fnRestAdvanced,
  // fnRestJwt, fnRestJwtSecure) may wait for an answer ; without a limit an endpoint
  // that never answers kept the request hanging forever. 60 by default.
  restTimeoutSeconds: parseInt(process.env.REST_TIMEOUT_SECONDS, 10) > 0
    ? parseInt(process.env.REST_TIMEOUT_SECONDS, 10)
    : 60,
  // Whether the REST helper functions skip the endpoint's certificate check. Until 7.3 they
  // always did ; they now check it, this the way back for self-signed endpoints. 0 by default.
  restIgnoreCerts: ["1", "true", "yes"].includes(String(process.env.REST_IGNORE_CERTS || "").trim().toLowerCase()),
  // Seconds a jq filter (fnJq, the jq of the REST / file / credential functions and
  // of the database queries) may run before jq is killed (lib/jq.js). 30 by default.
  jqTimeoutSeconds: parseInt(process.env.JQ_TIMEOUT_SECONDS, 10) > 0
    ? parseInt(process.env.JQ_TIMEOUT_SECONDS, 10)
    : 30,
  maskExtravarsRegex: process.env.MASK_EXTRAVARS_REGEX || "password|secret|token",
  // Which keys of the launching user are sent as `ansibleforms_user` in the extravars.
  // Empty (the default) is the full object, exactly as every release before this one, and a
  // form can override it with its own `userExtravars` property. See Helpers.userForExtravars.
  extravarsUserFields: (process.env.EXTRAVARS_USER_FIELDS || "").trim(),
  gitCloneCommand: process.env.GIT_CLONE_COMMAND || "git clone",
  gitPullCommand: process.env.GIT_PULL_COMMAND || "git pull",
  gitPushCommand: process.env.GIT_PUSH_COMMAND || "git push"
};

// process dynamic YTT_LIB_DATA_ environment variables
Object.entries(process.env)
  .filter(([key]) => key.startsWith("YTT_LIB_DATA_"))
  .forEach(([key, value]) => {
    const libName = key.replace("YTT_LIB_DATA_", "").toLowerCase();
    app_config.yttLibData[libName] = value;
  });

export default app_config;
