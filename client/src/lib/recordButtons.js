/******************************************************************/
/*                                                                */
/*  The buttons a record's page will have on its title line, as   */
/*  their widths, for their placeholders while the record loads   */
/*  (AppSkeleton 'buttons') : the title line keeps its height and */
/*  wraps as it will, and nothing moves when they come.           */
/*                                                                */
/*  Some depend on the record : one of the config seed (managed)  */
/*  has no Delete nor Save, a database credential a Test, ... The */
/*  record's row of its list, when the list was read in this tab  */
/*  (AppAdminMulti remembers it, lib/menuMemory.js), says which.  */
/*  Without it (a reload, a link), the usual case : a credential, */
/*  a secret store, a channel or a syslog server is made in the   */
/*  app (Delete and Save), a runner usually comes from the seed   */
/*  (only Test connection, which every runner has).               */
/*                                                                */
/******************************************************************/
import { remembered } from '@/lib/menuMemory';
import { RESERVED_ROLES } from '@/composables/useRoleSupport';

// the buttons by their names (lib/titleButtons.js) : each as wide as its label makes it
const W = {
  testConnection: 'testConnection',
  changePassword: 'changePassword',
  delete: 'delete',
  save: 'save',
  sendTest: 'sendTest',
  pull: 'pull',
  push: 'push',
  reset: 'reset',
  runNow: 'runNow',
  openInForm: 'openInForm',
};

// a list's rows by the api's type (AppAdminMulti) : the record pages' kinds
const ROW_TYPES = {
  credentials: 'credential',
  databases: 'database',
  registries: 'registry',
  runners: 'runner',
  repositories: 'repository',
  'secret-stores': 'secretstore',
  notifications: 'notificationchannel',
  syslog: 'syslogserver',
  tracing: 'tracecollector',
  ldap: 'ldapdirectory',
  // a builder is a runner of its own kind : its list's rows kept apart from the runners'
  builders: 'builder',
};
// the LDAP directory turned off rather than deleted (config/settings.js LDAP_DEFAULT)
const LDAP_DEFAULT = 'main';

/**
 * Whether a credential is a database's (as config/settings.js isDatabaseCredential) : its type, else
 * its flag.
 *
 * Args:
 *   row (object|null): the credential, as the list read it.
 *
 * Returns:
 *   boolean: true for a database credential.
 */
function isDatabase(row) {
  const type = String(row?.credential_type || '').trim();
  return type ? type === 'database' : !!Number(row?.is_database);
}

/**
 * Remembers the rows of a list, for its records' pages (called by AppAdminMulti).
 *
 * Args:
 *   type (string): the api's type (credential, runner ...).
 *   rows (Array): the rows read.
 */
export function rememberRows(type, rows) {
  if (!Array.isArray(rows)) return;
  // only what chooses the buttons, kept across a reload with the menus (lib/menuMemory.js) : never
  // a row itself
  const facts = remembered('recordFacts');
  facts.value = {
    ...(facts.value || {}),
    [type]: rows.map((r) => ({
      id: String(r.id),
      managed: !!r.managed,
      database: isDatabase(r),
      main: r.name === LDAP_DEFAULT,
    })),
  };
}

/**
 * The remembered facts of a record.
 *
 * Args:
 *   kind (string): the record's kind, as in its address (credentials, runners ...).
 *   id (string|number): its number.
 *
 * Returns:
 *   Object|null: its facts, { id, managed, database, main } ; null when its list was not read in
 *   this tab.
 */
function rowOf(kind, id) {
  const type = ROW_TYPES[kind];
  if (!type) return null;
  const rows = remembered('recordFacts').value?.[type];
  return (rows || []).find((r) => r.id === String(id)) || null;
}

/**
 * The buttons a record's page will have on its title line.
 *
 * Args:
 *   kind (string): the record's kind, as in its address (credentials, runners, users ...,
 *     scheduled and stored for the jobs).
 *   id (string|number): its number, or its name (a role).
 *   isAdmin (boolean): the user is an admin (a runner is edited by admins only).
 *
 * Returns:
 *   string[]: the buttons by their names, in their order ; [] for none.
 */
export function recordButtons(kind, id, isAdmin = true) {
  const row = rowOf(kind, id);
  // the managed ones (the config seed) : read only, no Delete nor Save ; not known, a runner is
  // taken for one of the seed, the others for one made in the app
  const managed = row ? !!row.managed : kind === 'runners';
  const editable = (extra = []) => (managed ? [] : [...extra, W.delete, W.save]);
  switch (kind) {
    case 'credentials': {
      // its password in its Login tab ; a database one can be tested
      return [...(row?.database ? [W.testConnection] : []), ...editable()];
    }
    case 'registries':
    case 'databases':
    case 'builders':
    case 'tracing':
      // a registry's login against its API, a database's credential's connection, a test trace :
      // always tested
      return [W.testConnection, ...editable()];
    case 'runners':
      return [W.testConnection, ...(isAdmin ? editable() : [])];
    case 'secret-stores':
      return [W.testConnection, ...editable()];
    case 'ldap':
      // Test connection ; the default directory has no Delete
      return row?.main && !row.managed ? [W.testConnection, W.save] : [W.testConnection, ...editable()];
    case 'notifications':
    case 'syslog':
      return [W.sendTest, ...editable()];
    case 'repositories':
      return [W.pull, W.push, W.reset, W.delete, W.save];
    case 'sso':
      return [W.delete, W.save];
    case 'users':
      return [W.changePassword, W.delete, W.save];
    case 'groups':
      return [W.delete, W.save];
    case 'roles':
      return RESERVED_ROLES.includes(String(id)) ? [W.save] : [W.delete, W.save];
    case 'scheduled':
      return [W.runNow, W.delete, W.save];
    case 'stored':
      return [W.openInForm, W.delete, W.save];
    default:
      return [];
  }
}

export default { recordButtons, rememberRows };
