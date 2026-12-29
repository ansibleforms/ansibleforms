/******************************************************************/
/*                                                                */
/*  A list's controls on its page's title line, by their names    */
/*  (lib/titleButtons.js), for their placeholders while the list  */
/*  loads (AppSkeleton 'buttons') : the title line has their room */
/*  from the first frame, each as wide as its label makes it, and */
/*  the table does not move down when they come.                  */
/*                                                                */
/*  The table's own (BsDataTable's toolbar) : the search, Select  */
/*  all when its rows can be ticked, the columns, the export ;    */
/*  then the page's buttons (Add, Pull all ...).                  */
/*                                                                */
/******************************************************************/
import { tableButtons } from '@/lib/titleButtons';

// a list's Add button : its noun's key, its key for its own words, a proper noun (Runner)
const add = (label, titleKey, more = {}) => ({ add: { label, titleKey, ...more } });

export const ADD_RUNNER = add('settings.runners.label', 'runners', { properNoun: true });
export const ADD_BUILDER = add('settings.builders.label', undefined, { properNoun: true });

// the lists, by their word in the address : the buttons of their page and whether their rows can be
// ticked (a bulk delete) - as their pages draw them (config/settings.js, the pages)
const LISTS = {
  users: { buttons: [add('settings.users.label', 'users')] },
  groups: { buttons: [add('settings.groups.label', 'groups')] },
  delegations: { buttons: [add('delegations.label', 'delegations')], selectable: false },
  roles: { buttons: ['addRole'], selectable: false },
  repositories: { buttons: ['pullAll', 'pushAll', add('settings.repositories.label', 'repositories')] },
  credentials: { buttons: [add('settings.credentials.label', 'credentials')] },
  'secret-stores': { buttons: [add('settings.secretStores.label', 'secretStores')] },
  databases: { buttons: [add('settings.databases.label', 'databases')] },
  registries: { buttons: [add('settings.registries.label', 'registries')] },
  runners: { buttons: [ADD_RUNNER] },
  builders: { buttons: [ADD_BUILDER] },
  notifications: { buttons: [add('settings.notificationChannels.label', 'notificationChannels')] },
  syslog: { buttons: [add('settings.syslogServers.label', 'syslogServers')] },
  tracing: { buttons: [add('settings.tracing.label', 'traceCollectors')] },
  ldap: { buttons: [add('settings.ldap.directory', 'ldapDirectories')] },
  sso: { buttons: [add('settings.oauth2.label', 'sso')] },
  disclaimer: { buttons: [add('settings.disclaimer.label', 'disclaimer')] },
  announcements: { buttons: [add('settings.interface.announcementLabel', 'announcements')] },
  backups: { buttons: ['importBackup', 'createBackup'] },
  labels: { buttons: [add('settings.labels.label', 'labels')] },
  scheduled: { buttons: [add('settings.schedules.label', 'schedules')] },
  stored: { buttons: [add('settings.storedJobs.label', 'storedJobs')] },
  // the Insights : their period (shown before the search) and Refresh
  'host-changes': { buttons: ['period:jobs', 'refreshStatus'], selectable: false },
  'host-failures': { buttons: ['period:jobs', 'refreshStatus'], selectable: false },
  approvals: { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  'observability/notifications': { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  'observability/repositories': { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  'form-runs': { buttons: ['period:jobs', 'refreshStatus'], selectable: false },
  // the system tasks : read only, nothing to add or tick
  system: { buttons: [], selectable: false },
  // the logs : the same
  'audit-log': { buttons: ['period:audit', 'refreshStatus'], selectable: false },
  'server-log': { buttons: ['period:log', 'refreshStatus'], selectable: false },
  // the Resources pages : read only
  storage: { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  compute: { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  memory: { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  network: { buttons: ['period:usage', 'refreshStatus'], selectable: false },
  // the lists in a tab of a page : by the page's word and the tab's
  'ssh/known-hosts': { buttons: [add('settings.knownhosts.label', 'knownHosts')] },
};

/**
 * A list's controls : the table's, then its page's buttons.
 *
 * Args:
 *   kind (string): the list's word in the address (users, scheduled, ssh/known-hosts ...).
 *
 * Returns:
 *   Array|null: the controls by their names ; null for a list not known here.
 */
export function listControls(kind) {
  const list = LISTS[kind];
  if (!list) return null;
  return [...tableButtons(kind, { selectable: list.selectable !== false }), ...list.buttons];
}

export default { listControls };
