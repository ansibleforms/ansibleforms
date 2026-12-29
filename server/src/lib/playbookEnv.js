/******************************************************************/
/*                                                                */
/*  The environment a playbook runs with : the RTE's own, without */
/*  the variables AnsibleForms reads itself.                      */
/*                                                                */
/*  A playbook inherited the whole environment of the RTE, so     */
/*  lookup('env', 'ENCRYPTION_SECRET') - or DB_PASSWORD,          */
/*  ACCESS_TOKEN_SECRET, RTE_TOKEN, VAULT_TOKEN - handed any form  */
/*  author the keys to every stored credential and the database.  */
/*  Every variable the app reads is left out ; anything else an   */
/*  operator set for playbooks (PATH, proxies, ANSIBLE_*, cloud   */
/*  credentials) is passed as it was. So are the OTEL_* ones : an */
/*  RTE reads none itself, Ansible's opentelemetry callback does. */
/*                                                                */
/******************************************************************/

// every environment variable AnsibleForms reads (src, config, help.yaml) : none is meant for
// a playbook. tests/playbook-env.test.mjs keeps this list complete.
export const APP_ENV = new Set([
  'ACCESS_TOKEN_EXPIRATION', 'ACCESS_TOKEN_ISSUER', 'ACCESS_TOKEN_REFRESH_EXPIRATION', 'ACCESS_TOKEN_SECRET',
  'ADMIN_PASSWORD', 'ADMIN_USERNAME', 'AF_ROLE', 'ALLOW_ENV_EDIT', 'ALLOW_SCHEMA_CREATION', 'ANSIBLE_PATH',
  'API_BODY_LIMIT_MB', 'API_TOKEN_MAX_DAYS', 'AUDIT_RETENTION_DAYS', 'AUTH_RATE_LIMIT', 'AWX_API_PREFIX', 'AWX_LOST_MINUTES', 'AWX_WEBSOCKET', 'AWX_WEBSOCKET_FALLBACK_SECONDS', 'AWX_WORKFLOW_POLL_MAX_SECONDS', 'AZURE_AUTHORITY_URI', 'AZURE_GRAPH_URI', 'BACKUP_COMMAND_TIMEOUT_SECONDS',
  'BACKUP_PATH', 'BASE_URL', 'CONFIG_PATH', 'CONFIG_SEED_PATH', 'CONTENT_SECURITY_POLICY', 'CONFIG_SEED_RELOAD_SECONDS',
  'DB_HOST', 'DB_PASSWORD', 'DB_POOL_SIZE', 'DB_PORT', 'DB_USER', 'DEFAULT_LANGUAGE',
  'ENABLE_CHAT', 'ENABLE_CONFIG_IN_DATABASE', 'ENABLE_DB_QUERY_LOGGING', 'ENABLE_MCP',
  'ENCRYPTION_SECRET', 'ENCRYPTION_SECRET_PREVIOUS', 'ENTRA_AUTHORITY_URI', 'ENTRA_GRAPH_URI', 'EXPRESSION_SANITIZER', 'EXTRAVARS_USER_FIELDS', 'FORCE_DOTENV', 'FORMS_BACKUP_PATH',
  'FORMS_FOLDER_PATH', 'FORMS_STAGING_PATH', 'GIT_CLONE_COMMAND', 'GIT_PULL_COMMAND', 'GIT_PUSH_COMMAND',
  'HOME_PATH', 'HTTPS', 'HTTPS_CERT', 'HTTPS_KEY', 'HTTPS_KEY_PASSPHRASE', 'JOBS_LIST_SIZE', 'JQ_TIMEOUT_SECONDS', 'JOB_RETENTION_DAYS', 'LAUNCH_VALIDATION', 'STORED_JOB_UNUSED_DAYS',
  // the system tasks' crons (lib/systemTasks.js)
  'ABANDONED_JOBS_CRON', 'AUDIT_CLEANUP_CRON', 'CONFIG_SEED_RELOAD_CRON', 'DEAD_NODES_CRON', 'JOB_CLEANUP_CRON', 'NIGHTLY_BACKUP_CRON',
  'SCHEDULE_ENDS_CRON', 'APPROVAL_TIMEOUTS_CRON', 'SCHEDULE_RESYNC_CRON', 'STORED_JOB_CLEANUP_CRON', 'TOKEN_CLEANUP_CRON', 'PAUSED_JOBS_CRON', 'JOB_PAUSE_MAX_HOURS', 'APPROVAL_MAX_HOURS',
  // the switches of the system tasks that may be turned off (lib/systemTasks.js canDisable)
  'AUDIT_CLEANUP_ENABLED', 'CONFIG_SEED_RELOAD_ENABLED', 'JOB_CLEANUP_ENABLED', 'NIGHTLY_BACKUP_ENABLED',
  'STORED_JOB_CLEANUP_ENABLED', 'TOKEN_CLEANUP_ENABLED',
  // the runner hub's loops' seconds (lib/systemTasks.js HUB_LOOPS)
  'RUNNER_DIAL_SECONDS', 'RUNNER_DISPATCH_SECONDS', 'RUNNER_PRUNE_SECONDS',
  'LOGIN_LOCKOUT_MINUTES', 'LOGIN_MAX_FAILURES', 'LOGIN_MAX_FAILURES_PER_IP', 'LOG_COLOR_DEBUG', 'LOG_COLOR_ERROR', 'LOG_COLOR_INFO', 'LOG_COLOR_NOTICE', 'LOG_COLOR_WARN',
  'LOG_CONSOLE_LEVEL', 'LOG_FORMAT', 'LOG_LEVEL', 'LOG_PATH', 'LOG_RETENTION_DAYS', 'LOG_SYSLOG_APPNAME', 'LOG_SYSLOG_HOST', 'LOG_VIEW_LINES',
  'LOG_SYSLOG_LEVEL', 'LOG_SYSLOG_PATH', 'LOG_SYSLOG_PORT', 'LOG_SYSLOG_PROTOCOL', 'LOG_SYSLOG_SOURCE',
  'LOG_SYSLOG_TYPE', 'LOG_TZ', 'MANAGED_ENV_PATH', 'MASK_EXTRAVARS_REGEX', 'MAX_HTTP_HEADER_SIZE', 'MCP_CHAT_FORMS_ONLY', 'METRICS_TOKEN', 'MCP_READ_ONLY',
  'MYSQLDUMP_COMMAND', 'MYSQL_COMMAND', 'NAV_HOME_ICON', 'NAV_HOME_LABEL', 'NIGHTLY_BACKUP_RETENTION', 'NODE_ENV',
  'OLD_BACKUP_DAYS', 'PASSWORD_MIN_LENGTH', 'PORT', 'PROCESS_MAX_BUFFER', 'REGEX_FILTER_JOB_OUTPUT', 'REINIT_ADMIN', 'REPO_PATH',
  'REST_ALLOWED_HOSTS', 'REST_DENIED_HOSTS', 'REST_IGNORE_CERTS', 'REST_TIMEOUT_SECONDS', 'RTE_DRAIN_SECONDS', 'RTE_MAX_JOBS', 'RTE_QUEUE_MINUTES', 'RTE_REGISTER', 'RTE_TOKEN', 'RTE_URL', 'SHOW_DESIGNER', 'SHOW_OBSERVABILITY', 'TRUST_PROXY',
  'RTE_MODE', 'CONTROLLER_URL', 'CONTROLLER_TLS_VERIFY', 'APP_URL', 'APP_TLS_VERIFY', 'LISTEN_HOST', 'RTE_JOIN_TOKEN', 'RTE_NAME', 'RTE_FILES', 'RTE_FILES_MAX_MB', 'RTE_SPOOL_PATH', 'RTE_CACHE_PATH', 'RTE_CACHE_MB',
  'UPGRADE_BACKUP', 'UPLOAD_MAX_GB', 'UPLOAD_PATH', 'USE_YTT', 'VARS_FILES_PATH', 'INVENTORY_PATH', 'WORKFLOWS_PATH', 'ROLES_PATH', 'CATEGORIES_PATH', 'CONSTANTS_PATH', 'VAULT_ADDR', 'VAULT_CACHE_TTL_MS',
  'VAULT_DEFAULT_MOUNT', 'VAULT_KV_VERSION', 'VAULT_NAMESPACE', 'VAULT_SKIP_VERIFY', 'VAULT_TOKEN',
  'YTT_ALLOW_SYMLINK_DESTINATIONS', 'YTT_DANGEROUS_ALLOW_ALL_SYMLINK_DESTINATIONS', 'YTT_VARS_PREFIX',
]);

// names that are the app's whatever their suffix : the mysql client's own variables
const APP_ENV_PREFIXES = ['MYSQL_'];

/**
 * The environment for ansible-playbook : `env` without the variables AnsibleForms reads.
 *
 * Args:
 *   env (object): the environment to start from, the process's by default.
 *
 * Returns:
 *   object: a new environment object.
 */
export function playbookEnv(env = process.env) {
  const out = {};
  for (const [name, value] of Object.entries(env || {})) {
    if (APP_ENV.has(name) || APP_ENV_PREFIXES.some((p) => name.startsWith(p))) continue;
    out[name] = value;
  }
  return out;
}

export default { APP_ENV, playbookEnv };
