/******************************************************************/
/*                                                                */
/*  The environment variables of the pages that edit them,        */
/*  Settings > System > General, Jobs and Security, by tab. The   */
/*  tabs' labels and icons are config/settingsTabs.js's, under    */
/*  the same keys ; the page itself is AppEnvSettings.            */
/*                                                                */
/******************************************************************/

// ------------------------------------------------------------------
// Settings > System > General
// ------------------------------------------------------------------
// Grouped by what an operator is trying to DO, not by the variable's name prefix. Two
// deliberate choices: retention gets its own tab because those four settings all treat 0
// differently and getting one wrong deletes data; and Folders holds those of the forms and what
// they run, and the home folder - any other (backups, logs, repositories, uploads) sits with the
// feature it serves. 'Where does this instance write?' is answered by the Status
// page's writable-folders check.
//
// Declared as exact names and prefixes rather than one regex per group. A regex here
// already caused a bug: /^(REST_|API_BODY_LIMIT_MB|...)$/ anchored the REST_ prefix with
// $, so REST_ALLOWED_HOSTS and REST_DENIED_HOSTS - the outbound allow/deny lists - fell
// into the 'Other' catch-all instead of appearing under Security.
const GENERAL = [
  {
    key: 'server',
    // no BASE_URL : it is in OWNED_ELSEWHERE, which is filtered out before the groups are
    // consulted, so listing it here only claimed a variable this page never renders
    // CONFIG_SEED_PATH : refused (REFUSED in lib/envSettings.js), shown read only with its reason,
    // so an operator sees a seed is in force ; when it is read again is the Config seed reload
    // task's (Jobs > System > the task > Schedule)
    exact: ['PORT', 'API_BODY_LIMIT_MB', 'CONFIG_SEED_PATH'],
  },
  {
    key: 'database',
    prefix: ['DB_'],
    exact: ['ENABLE_DB_QUERY_LOGGING', 'ALLOW_SCHEMA_CREATION'],
  },
  {
    // where the forms and what they run live ; by their titles, in alphabetical order
    key: 'folders',
    exact: [
      'CATEGORIES_PATH',
      'CONSTANTS_PATH',
      'FORMS_FOLDER_PATH',
      'FORMS_STAGING_PATH',
      'HOME_PATH',
      'INVENTORY_PATH',
      'ROLES_PATH',
      'VARS_FILES_PATH',
      'WORKFLOWS_PATH',
    ],
    ordered: true,
  },
  {
    key: 'retention',
    exact: [
      'JOB_RETENTION_DAYS',
      'STORED_JOB_UNUSED_DAYS',
      'AUDIT_RETENTION_DAYS',
      'LOG_RETENTION_DAYS',
      'NIGHTLY_BACKUP_RETENTION',
      'OLD_BACKUP_DAYS',
    ],
  },
  {
    key: 'backups',
    exact: [
      'MYSQLDUMP_COMMAND',
      'MYSQL_COMMAND',
      'BACKUP_PATH',
      'FORMS_BACKUP_PATH',
      'BACKUP_COMMAND_TIMEOUT_SECONDS',
      'UPGRADE_BACKUP',
    ],
  },
  {
    key: 'git',
    prefix: ['GIT_'],
    exact: ['REPO_PATH'],
  },
  {
    key: 'ytt',
    // by name : YTT_LIB_DATA_<name> is a prefix, not a variable, and is not shown
    exact: [
      'USE_YTT',
      'YTT_ALLOW_SYMLINK_DESTINATIONS',
      'YTT_DANGEROUS_ALLOW_ALL_SYMLINK_DESTINATIONS',
      'YTT_VARS_PREFIX',
    ],
  },
  // LOG_RETENTION_DAYS is Retention's, with the other retentions
  {
    key: 'logging',
    prefix: ['LOG_'],
    // the console's colour codes are not shown (OWNED_ELSEWHERE), and syslog is Settings >
    // Connections > Syslog's (the LOG_SYSLOG_* variables are imported once as a server there)
    except: [
      'LOG_RETENTION_DAYS',
      'LOG_SYSLOG_HOST',
      'LOG_SYSLOG_PORT',
      'LOG_SYSLOG_PROTOCOL',
      'LOG_SYSLOG_PATH',
      'LOG_SYSLOG_LEVEL',
      'LOG_SYSLOG_SOURCE',
      'LOG_SYSLOG_TYPE',
      'LOG_SYSLOG_APPNAME',
      'LOG_COLOR_ERROR',
      'LOG_COLOR_WARN',
      'LOG_COLOR_NOTICE',
      'LOG_COLOR_INFO',
      'LOG_COLOR_DEBUG',
    ],
  },
];

// ------------------------------------------------------------------
// Settings > System > Jobs : how the jobs run and what a launch may do. How long they are kept is General's (Retention).
// ------------------------------------------------------------------
const JOBS = [
  {
    // what a launch may send, and what the playbook gets of the user
    key: 'launch',
    exact: ['LAUNCH_VALIDATION', 'EXTRAVARS_USER_FIELDS'],
  },
  {
    // what a job's output does not show
    key: 'output',
    exact: ['MASK_EXTRAVARS_REGEX', 'REGEX_FILTER_JOB_OUTPUT'],
  },
  {
    // how long a job may wait : for someone, or for its runner
    key: 'limits',
    exact: ['APPROVAL_MAX_HOURS', 'JOB_PAUSE_MAX_HOURS', 'RTE_QUEUE_MINUTES'],
  },
  {
    key: 'uploads',
    exact: ['UPLOAD_PATH', 'UPLOAD_MAX_GB'],
  },
  {
    key: 'awx',
    exact: [
      'AWX_API_PREFIX',
      'AWX_LOST_MINUTES',
      'AWX_WORKFLOW_POLL_MAX_SECONDS',
      'AWX_WEBSOCKET',
      'AWX_WEBSOCKET_FALLBACK_SECONDS',
    ],
  },
].map((group) => ({ ...group, ordered: true }));

// ------------------------------------------------------------------
// Settings > System > Security : who gets in and with what, how the app is reached, what a form's
// expressions may do. Each tab shows its variables in this order (General's, in the
// documentation's), what is set most first and the deprecated last.
// ------------------------------------------------------------------
const SECURITY = [
  {
    key: 'sign-in',
    exact: [
      'PASSWORD_MIN_LENGTH',
      'LOGIN_MAX_FAILURES',
      'LOGIN_LOCKOUT_MINUTES',
      'LOGIN_MAX_FAILURES_PER_IP',
      'AUTH_RATE_LIMIT',
      'ENTRA_AUTHORITY_URI',
      'ENTRA_GRAPH_URI',
      // the deprecated names of the two above (removed in 8.0)
      'AZURE_AUTHORITY_URI',
      'AZURE_GRAPH_URI',
    ],
  },
  {
    key: 'tokens',
    exact: ['ACCESS_TOKEN_EXPIRATION', 'ACCESS_TOKEN_REFRESH_EXPIRATION', 'ACCESS_TOKEN_ISSUER', 'API_TOKEN_MAX_DAYS'],
  },
  {
    key: 'https',
    exact: ['HTTPS', 'HTTPS_KEY', 'HTTPS_KEY_PASSPHRASE', 'HTTPS_CERT'],
  },
  {
    // the ones a request brings (a proxy's, with the client's address), the one each answer has, and
    // how large a request's may be
    key: 'headers',
    exact: ['TRUST_PROXY', 'CONTENT_SECURITY_POLICY', 'MAX_HTTP_HEADER_SIZE'],
  },
  {
    key: 'expressions',
    exact: [
      'EXPRESSION_SANITIZER',
      'REST_ALLOWED_HOSTS',
      'REST_DENIED_HOSTS',
      'REST_IGNORE_CERTS',
      'REST_TIMEOUT_SECONDS',
      'JQ_TIMEOUT_SECONDS',
    ],
  },
  {
    key: 'secrets',
    exact: ['METRICS_TOKEN', 'ENCRYPTION_SECRET', 'ENCRYPTION_SECRET_PREVIOUS', 'ACCESS_TOKEN_SECRET'],
  },
].map((group) => ({ ...group, ordered: true }));

// each page's tabs, by its word in the address
export const ENV_GROUPS = { general: GENERAL, jobs: JOBS, security: SECURITY };

/**
 * Whether a variable is a tab's : by its exact name or a declared prefix - no regex, so no anchor to
 * get wrong.
 *
 * Args:
 *   group (object): the tab, { key, exact, prefix, except }.
 *   name (string): the variable.
 *
 * Returns:
 *   boolean: true when the tab shows it.
 */
export function envInGroup(group, name) {
  // a name a prefix group leaves to another (LOG_RETENTION_DAYS : Retention, not Logging)
  if ((group.except || []).includes(name)) return false;
  if ((group.exact || []).includes(name)) return true;
  return (group.prefix || []).some((p) => name.startsWith(p));
}
