/******************************************************************/
/*                                                                */
/*  A page's look while it loads, from its address alone : its    */
/*  frame (the left menu beside it), its title's steps and the    */
/*  shape of its content (AppSkeleton). The start-up screen draws */
/*  it before the page runs (AppLoadingScreen), and a settings    */
/*  page while it checks the user (AppSettingsPage), so the real  */
/*  page then takes the same spot.                                */
/*                                                                */
/*  A title step not known from the address (a record's name, a   */
/*  tab's) has a null title : a grey bar in its place (AppSettings)*/
/*                                                                */
/******************************************************************/
import { sectionOf } from '@/lib/sections';
import { settingsEntry } from '@/lib/settingsMenu';
import { statusFromSlug, ALL_JOBS } from '@/lib/jobsPath';
import { recordButtons } from '@/lib/recordButtons';
import { ADD_BUILDER, ADD_RUNNER, listControls } from '@/lib/listControls';
import { jobsListControls, JOBS_COLUMNS, jobsSkeletonRows } from '@/lib/jobsTableSkeleton';
import { profileViews, profileMenuViews } from '@/config/profileViews';
import { wasHeld } from '@/lib/designerHeld';
import { monthNames } from '@/lib/datePick';
import { designerViews } from '@/config/designerViews';
import { slugOf } from '@/lib/formsPath';
import { settingsTabs } from '@/config/settingsTabs';
import { profileButtons } from '@/lib/titleButtons';
import { delegationTabs } from '@/lib/delegations';
import { pageShape, shapeKey } from '@/lib/pageShape';
import {
  preferenceTabs,
  permissionGroups,
  permissionTabs,
  PREFERENCE_FIELDS,
  NOTIFICATION_FIELDS,
  PASSWORD_FIELDS,
  notificationTabs,
  accountTabs,
} from '@/lib/profileContent';
import TokenStorage from '@/lib/TokenStorage';
import { listColumns, listSkeletonRows, pagedRows, listIsEmpty } from '@/lib/listSkeleton';
import { notificationsActive } from '@/lib/jobNotifications';

// ------------------------------------------------------------------
// the settings pages, by the first word of their address
// ------------------------------------------------------------------
// the lists : a table (AppAdminMulti and the tables of their own)
const SETTINGS_LISTS = [
  'users',
  'groups',
  'roles',
  'delegations',
  'repositories',
  'registries',
  'credentials',
  'secret-stores',
  'databases',
  'runners',
  'ldap',
  'sso',
  'disclaimer',
  'announcements',
  'notifications',
  'syslog',
  'tracing',
  'audit-log',
  'backups',
  'labels',
  'builders',
  'storage',
];
// the lists whose own address takes a word after it (their route's :tab?) : a record's address
// only when that word is one of its records' (a disclaimer's number, a backup's 14 digits) ;
// /settings/disclaimer/versions is the list itself. The audit log has no record page.
const RECORD_WORDS = {
  disclaimer: /^\d+$/,
  sso: /^\d+$/,
  backups: /^\d{14}$/,
  'audit-log': null,
};

/**
 * Whether the word after a list's address names one of its records (its page), not the list.
 *
 * Args:
 *   page (string): the list's word (SETTINGS_LISTS).
 *   word (string|undefined): the address's next word.
 *
 * Returns:
 *   boolean: true for a record's address.
 */
export function isRecordWord(page, word) {
  if (!(page in RECORD_WORDS)) return true;
  return !!RECORD_WORDS[page]?.test(word || '');
}

/**
 * A profile view's tabs and content, as pages/profile.vue draws them (lib/profileContent.js) : the
 * account's tabs and the open one's rows, Preferences' tabs and the open tab's fields, Change password's tab and
 * fields (a note for a user signing in elsewhere), the permissions' tabs and the open group's
 * table, the API tokens' table.
 *
 * Args:
 *   view (string): the view's name.
 *   tab (string|undefined): the tab the address names.
 *   i18n (object): { t, te, locale } - the translate functions and the user's language.
 *   options (object): the user's role options.
 *   local (boolean): the user signs in with a password of the app's own.
 *
 * Returns:
 *   Object: { tabs, tabItems, tabActive, parts }.
 */
function profileContent(view, tab, { t, te, locale }, options, local) {
  const lang = typeof locale === 'string' ? locale : locale?.value;
  const label = (f) => ({ ...f, label: t(f.label) });
  // the tabs, the one the address names open
  const withTabs = (items) => {
    const at = Math.max(
      0,
      items.findIndex((x) => x.key === tab),
    );
    return { tabs: items.length, tabItems: items, tabActive: at, open: items[at]?.key };
  };
  // the account : its tabs, then the open one's table, as the Users, Groups and Roles lists' - the
  // user's own row, a group, its roles
  if (view === 'account') {
    const { open, ...tabs } = withTabs(accountTabs(t));
    const count = { user: 1, groups: 1, roles: 2 }[open];
    return { ...tabs, parts: [{ shape: 'table', count, tableColumns: listColumns(`account/${open}`) }] };
  }
  if (view === 'preferences') {
    const { open, ...tabs } = withTabs(preferenceTabs(t, lang));
    return {
      ...tabs,
      parts: [{ shape: 'form', fields: (PREFERENCE_FIELDS[open] || []).map(label), fieldMax: '30rem' }],
    };
  }
  if (view === 'password') {
    const { tabs, tabItems, tabActive } = withTabs([{ key: 'change', label: t('nav.changePassword'), icon: 'key' }]);
    // a user signing in elsewhere : a line saying so
    const fields = local ? PASSWORD_FIELDS.map(label) : [{ kind: 'note' }];
    return { tabs, tabItems, tabActive, parts: [{ shape: 'form', fields, fieldMax: '30rem' }] };
  }
  if (view === 'permissions') {
    const groups = permissionGroups(t, te || (() => false), lang, options);
    const { open, ...tabs } = withTabs(permissionTabs(groups));
    // the open group's columns, as many rows as its pager shows of its options
    const shown = groups.find((g) => g.name === open)?.options || [];
    const rows = pagedRows(shown.length || 1);
    const columns = listColumns(`permissions/${open}`) || listColumns('permissions/access');
    // the rows with a note (why an option applies or not) of two lines
    const tallRows = shown.slice(0, rows).flatMap((o, i) => (o.note ? [i + 1] : []));
    return { ...tabs, parts: [{ shape: 'table', count: rows, tableColumns: columns, tallRows }] };
  }
  // the desktop notifications : their tab, then their switches, one under the other
  if (view === 'notifications') {
    const { tabs, tabItems, tabActive } = withTabs(notificationTabs(t));
    return {
      tabs,
      tabItems,
      tabActive,
      // the switches of which jobs notify only once they are on in this browser, as the view shows them
      parts: [
        {
          shape: 'form',
          fields: (notificationsActive() ? NOTIFICATION_FIELDS : NOTIFICATION_FIELDS.slice(0, 1)).map(label),
          fieldMax: '30rem',
        },
      ],
    };
  }
  if (view === 'token') return { parts: [listTable('tokens')] };
  // the approval delegations : two tabs, the user's own and those to them, the open one's table
  if (view === 'approvals') {
    const { tabs, tabItems, tabActive } = withTabs(delegationTabs(t));
    return { tabs, tabItems, tabActive, parts: [{ shape: 'table', count: 1 }] };
  }
  return { parts: [{ shape: 'detail', count: 4, card: true }] };
}

/**
 * A list's grey table : its own columns and as many rows as it had (lib/listSkeleton.js), else the
 * usual three bars a row.
 *
 * Args:
 *   kind (string): the list's word (users, scheduled, ssh/known-hosts).
 *
 * Returns:
 *   Object: the part, { shape, count, tableColumns }.
 */
function listTable(kind) {
  // a list empty the last time : its table's empty line
  return { shape: 'table', count: listSkeletonRows(kind), tableColumns: listColumns(kind), empty: listIsEmpty(kind) };
}

// the controls on their title line : the search, then Save (89px measured) or Refresh (110px) ;
// Branding has no search
const SAVE = 'save';
// the audit log's : its filters at the row's left (selects as wide as their choices make them,
// measured), then Reset selection, Refresh and Download
const AUDIT_FILTERS = [119, 139, 113, 224, 224, 154];
const AUDIT_BUTTONS = ['resetAudit', 'refreshAudit', 'download'];
/**
 * The server log's filters (pages/logs.vue, AppDatePick) : today's year, month and day, each select
 * drawn with its choices (as wide as its longest, in the user's language), then the search.
 *
 * Args:
 *   locale (string): the user's language.
 *
 * Returns:
 *   Array: the placeholders, { select: { options, value } } and 'search'.
 */
function logFilters(locale) {
  const today = new Date();
  const months = monthNames(locale);
  const days = Array.from({ length: 31 }, (_, i) => String(i + 1));
  return [
    { select: { options: [String(today.getFullYear())], value: String(today.getFullYear()) } },
    { select: { options: months, value: months[today.getMonth()] } },
    { select: { options: days, value: String(today.getDate()) } },
    'search',
  ];
}
const SETTINGS_CONTROLS = {
  general: ['search', SAVE],
  status: ['search', 'refreshStatus'],
  summary: ['search', 'refreshStatus'],
  // (its day and search at the row's left, as the server log's)
  'today-jobs': ['refreshStatus'],
  'capacity-runners': ['search', 'refreshStatus'],
  'capacity-builders': ['search', 'refreshStatus'],
  compute: ['search', 'refreshStatus'],
  memory: ['search', 'refreshStatus'],
  network: ['search', 'refreshStatus'],
  topology: ['search', ADD_BUILDER, ADD_RUNNER, 'refreshStatus'],
  defaults: ['search', SAVE],
  branding: [SAVE],
  links: ['search', SAVE],
  ssh: ['search', SAVE],
  chat: ['search', SAVE],
  mcp: ['search', SAVE],
  // the server log : Reset and Refresh (the view's), Download (pages/logs.vue)
  'server-log': ['resetAudit', 'refreshJobs', 'download'],
};
// the Insights pages : figures, a chart and a table (AppInsight)
const INSIGHTS = ['statistics', 'host-changes', 'host-failures', 'deliveries'];
// the fields of a settings page : as many as fill a usual window, each with its help line under it
export const SETTINGS_FIELDS = { shape: 'form', count: 7, help: true };
// the pages whose content is not fields : the checks' rows, the server log's lines
const SETTINGS_SHAPES = {
  status: { shape: 'detail', count: 8 },
  // its cards are its own, no card around them
  summary: { shape: 'summary', bare: true },
  'today-jobs': { shape: 'today', bare: true, fill: true },
  // a card per runner : as many as the last time
  get 'capacity-runners'() {
    return { shape: 'gauges', count: listSkeletonRows('capacity-runners'), charts: true, bare: true };
  },
  get 'capacity-builders'() {
    return { shape: 'gauges', count: listSkeletonRows('capacity-builders'), charts: true, bare: true };
  },
  compute: { shape: 'gauges', count: 3, charts: true, facts: true, bare: true },
  memory: { shape: 'gauges', count: 3, charts: true, facts: true, bare: true },
  network: { shape: 'gauges', count: 2, charts: true, facts: true, bare: true },
  topology: { shape: 'topology', bare: true, fill: true },
  // the server log : its lines, each its number in the grey column (pages/logs.vue)
  'server-log': { shape: 'log', count: 60 },
};

/**
 * The last step of a record's title : its tab, Details when the address names none (every
 * record page opens on it), else a grey bar (the tab's name is its page's).
 *
 * Args:
 *   tab (string|undefined): the tab in the address.
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object: the crumb.
 */
function recordTab(tab, t) {
  return !tab || tab === 'details'
    ? { title: t('settings.common.tabDetails'), icon: 'sliders' }
    : { title: null, icon: 'sliders' };
}

/**
 * The look of a settings page.
 *
 * Args:
 *   words (Array): the address's words after /settings (or /observability).
 *   path (string): the address.
 *   section (Object): the Settings (or Observability) crumb.
 *   t (Function): vue-i18n's translate function.
 *   locale (Ref|string): the user's language (the order of a page's sorted tabs).
 *
 * Returns:
 *   Object|null: the page's look, null for an address outside the menu.
 */
function settingsPage(words, path, section, t, locale) {
  const entry = settingsEntry(path, t);
  if (!entry) return null;
  const own = { title: entry.title, icon: entry.icon, to: entry.link };
  const [first, ...rest] = words;
  // the observability's Runners and Builders : cards, not the settings' lists of the same name ; its
  // Jobs, those of today
  const watched = { runners: 'capacity-runners', builders: 'capacity-builders', jobs: 'today-jobs' };
  const page = (path.startsWith('/observability/') && watched[first]) || first;
  // a record of a list (/settings/users/3, /settings/roles/admin, /settings/users/ldap/jdoe) :
  // its name when the address carries it (not a number), then its tab ; its fields
  // (an SSO provider too : /settings/sso/2, beside the SSO page's tabs /settings/sso/providers)
  const record = SETTINGS_LISTS.includes(page) && isRecordWord(page, rest[0]);
  if (record && rest.length) {
    const directory = ['ldap', 'azuread', 'oidc'].includes(rest[0]) && rest.length > 1;
    const word = directory ? rest[1] : rest[0];
    const name = /^\d+$/.test(word) ? null : decodeURIComponent(word);
    return {
      frame: 'settings',
      // a record's page : drawn as it was left, when it was (lib/pageShape.js)
      record: true,
      crumbs: [section, own, { title: name, icon: entry.icon }, recordTab(rest[directory ? 2 : 1], t)],
      tabs: 4,
      // a directory user's : Block sign-in and Forget ; a directory group's : none
      // its buttons (lib/recordButtons.js) ; a directory user's : Block sign-in and Forget, a
      // directory group's : none
      // the record's search first, as on every record page
      buttons: [
        'search',
        ...(directory ? (page === 'users' ? ['endSessions', 'forget', 'save'] : []) : recordButtons(page, word)),
      ],
      parts: [{ shape: 'form', count: 3 }],
    };
  }
  if (SETTINGS_LISTS.includes(page)) {
    return {
      frame: 'settings',
      crumbs: [section, own],
      // the table's controls and the page's buttons on the title line (lib/listControls.js) ; the
      // audit log's filters (actors, actions, outcomes) and Refresh
      buttons: page === 'audit-log' ? AUDIT_BUTTONS : listControls(page),
      // the audit log's filters, at the row's left (af-filter-group)
      filters: page === 'audit-log' ? AUDIT_FILTERS : null,
      // the Storage page's figures and its chart, above its table
      above: page === 'storage' ? [{ shape: 'figures', count: 4 }, { shape: 'days' }] : null,
      // its own columns, as many rows as it had (lib/listSkeleton.js)
      parts: [listTable(page)],
    };
  }
  if (INSIGHTS.includes(page)) {
    return {
      frame: 'settings',
      crumbs: [section, own],
      buttons: listControls(page),
      parts: [{ shape: 'insight', list: page }],
      bare: true,
    };
  }
  // its tabs, their icons and labels (config/settingsTabs.js) : the grey ones as wide as the real
  const tabItems = settingsTabs(page, t, locale);
  const tabs = tabItems.length;
  // the tab the address names, else the first
  const openAt = tabItems.findIndex((x) => x.key === rest[0]);
  const openTab = tabItems[Math.max(0, openAt)];
  // a tab that is a list (the SSH page's known hosts ...) : its table, its
  // controls on the title line (lib/listControls.js)
  const tabList = rest[0] ? listControls(`${page}/${rest[0]}`) : null;
  return {
    frame: 'settings',
    // a page in tabs names its tab last
    crumbs: tabs ? [section, own, { title: openTab?.label ?? null, icon: openTab?.icon || 'sliders' }] : [section, own],
    tabs,
    tabItems: tabs ? tabItems : null,
    tabActive: Math.max(0, openAt),
    buttons: tabList || SETTINGS_CONTROLS[page] || null,
    // the server log's day and search, and today's jobs', at the row's left
    filters:
      !tabList && ['server-log', 'today-jobs'].includes(page)
        ? logFilters(typeof locale === 'string' ? locale : locale?.value)
        : null,
    parts: [tabList ? listTable(`${page}/${rest[0]}`) : SETTINGS_SHAPES[page] || SETTINGS_FIELDS],
    bare: !!SETTINGS_SHAPES[page]?.bare,
    // the server log fills the window, its card the scrolling pane ; the topology, its graph,
    // today's jobs, their tables
    fill: page === 'server-log' || !!SETTINGS_SHAPES[page]?.fill,
  };
}

// ------------------------------------------------------------------
// the jobs pages
// ------------------------------------------------------------------

/**
 * The title of the jobs list of a status, as its page names it (pages/jobs.vue).
 *
 * Args:
 *   status (string|null): the status (running, approve ...) ; none, every job.
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object: { title, icon }.
 */
function jobsListTitle(status, t) {
  const titles = {
    running: { title: t('jobs.menu.running'), icon: 'play' },
    approve: { title: t('jobs.menu.approve'), icon: 'hourglass-half' },
    success: { title: t('jobs.menu.success'), icon: 'check' },
    failed: { title: t('jobs.menu.failed'), icon: 'xmark' },
    aborted: { title: t('jobs.menu.aborted'), icon: 'ban' },
    rejected: { title: t('jobs.menu.rejected'), icon: 'thumbs-down' },
    abandoned: { title: t('jobs.menu.abandoned'), icon: 'plug-circle-xmark' },
  };
  return titles[status] || { title: t('jobs.menu.all'), icon: 'list' };
}

/**
 * The look of a jobs page.
 *
 * Args:
 *   words (Array): the address's words after /jobs.
 *   section (Object): the Jobs crumb.
 *   t (Function): vue-i18n's translate function.
 *
 *   options (object): the user's role options (Select all only for who may delete jobs).
 *
 * Returns:
 *   Object|null: the page's look.
 */
function jobsPage(words, section, t, options) {
  const [first, id] = words;
  // a job : its number is its title, the page's line under it its info ; no card around it all
  // (its facts, its graph and its output each a card of their own), its search on the title line
  // (pages/jobs.vue) ; its facts, then its output. The start-up screen reads the job itself (job,
  // its id) and draws its facts instead of their placeholders (AppLoadingScreen)
  if (/^\d+$/.test(first || '')) {
    return {
      frame: 'jobs',
      job: first,
      bare: true,
      // its buttons as they were left (lib/pageShape.js) : they show once the job is read
      record: true,
      description: t('jobs.description.job'),
      crumbs: [section, { title: t('jobs.jobTitle', { id: '#' + first }), icon: 'file-lines', to: `/jobs/${first}` }],
      buttons: ['search'],
      parts: [
        { shape: 'facts', count: 6 },
        { shape: 'output', count: 14 },
      ],
    };
  }
  // the scheduled and the stored jobs, and the system tasks : their list, or one of them in tabs
  const future = {
    scheduled: { title: t('jobs.menu.scheduled'), icon: 'clock', to: '/jobs/scheduled', tabs: 3 },
    stored: { title: t('jobs.menu.stored'), icon: 'floppy-disk', to: '/jobs/stored', tabs: 2 },
    // the app's own maintenance tasks : Details and Runs, no buttons
    system: { title: t('jobs.menu.system'), icon: 'gears', to: '/jobs/system', tabs: 2 },
  }[first];
  if (future) {
    const own = { title: future.title, icon: future.icon, to: future.to };
    if (!id) {
      return {
        frame: 'jobs',
        crumbs: [section, own],
        buttons: listControls(first),
        parts: [listTable(first)],
      };
    }
    return {
      frame: 'jobs',
      record: true,
      crumbs: [section, own, { title: null, icon: future.icon }, recordTab(words[2], t)],
      tabs: future.tabs,
      // its buttons (lib/recordButtons.js)
      buttons: ['search', ...recordButtons(first, id)],
      parts: [{ shape: 'form', count: 3 }],
    };
  }
  // the jobs list : every job, or those of a status
  const status = first && first !== ALL_JOBS ? statusFromSlug(first) : null;
  const own = jobsListTitle(status, t);
  // its search, Select all, Columns and Refresh on the title line, its table's own columns and as
  // many rows as its pager will show (lib/jobsTableSkeleton.js, as pages/jobs.vue draws it)
  return {
    frame: 'jobs',
    list: true,
    crumbs: [section, own],
    buttons: jobsListControls(options),
    parts: [{ shape: 'table', count: jobsSkeletonRows(), tableColumns: JOBS_COLUMNS }],
  };
}

// ------------------------------------------------------------------
// the page of an address
// ------------------------------------------------------------------

// a designer section's editors, in their tabs' order (pages/designer.vue)
export const DESIGNER_EDITORS = ['yaml', 'visual', 'preview'];

/**
 * A designer section's editor tabs as the page draws them (pages/designer.vue) : YAML, Visual,
 * Preview (an EE image's : its files).
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *   view (string): the section's name (Forms, RteImages ...).
 *
 * Returns:
 *   Array: the tabs, { icon, label }.
 */
export function designerEditorTabs(t, view) {
  const rte = view === 'RteImages';
  return [
    { icon: 'code', label: 'YAML' },
    { icon: 'table-list', label: t('designer.visual') },
    { icon: rte ? 'file-code' : 'eye', label: rte ? t('designer.rte.files') : t('designer.preview') },
  ];
}

/**
 * A designer section, the user's the last time (pages/designer.vue) : its title (the section, a
 * form's name in the forms section, the editor), the line under it, its search and its switch on,
 * the editor's tabs with the one open, the explorer and editor's placeholders.
 *
 * Args:
 *   words (Array): the address's words after /designer : the section, a form, the editor.
 *   section (Object): the designer's own step, { title, icon }.
 *   t (Function): vue-i18n's translate function.
 *   locale (string|object): the user's language (or vue-i18n's ref of it).
 *   shape (Object|null): the page as it was left (lib/pageShape.js), for a form's name.
 *
 * Returns:
 *   Object: the page's look.
 */
function designerSection(words, section, t, locale, shape) {
  const lang = typeof locale === 'string' ? locale : locale?.value;
  const views = designerViews(t);
  // the section the address names ; else the first of the menu (by label), as the designer opens
  const view =
    views.find((v) => slugOf(v.name) === slugOf(words[0] || '')) ||
    [...views].sort((a, b) => a.label().localeCompare(b.label(), lang))[0];
  const rest = words.slice(1);
  const form = view.name === 'Forms' && rest[0] && !DESIGNER_EDITORS.includes(rest[0]);
  const editor = (form ? rest[1] : rest[0]) || 'yaml';
  const tabItems = designerEditorTabs(t, view.name);
  const at = Math.max(0, DESIGNER_EDITORS.indexOf(editor));
  // a form's name : as the page showed it (the address has its slug)
  const name = form ? (shape?.crumbs?.length === 4 ? shape.crumbs[2] : null) : undefined;
  return {
    frame: 'designer',
    crumbs: [
      section,
      { title: view.label(), icon: view.icon },
      ...(form ? [{ title: name, icon: 'file-lines' }] : []),
      { title: tabItems[at].label, icon: tabItems[at].icon },
    ],
    description: view.description(),
    parts: [{ shape: 'section', count: 40, toolbar: true }],
    headerActions: ['search', 'lockedByMe'],
    tabs: 3,
    tabItems,
    tabActive: at,
    fill: true,
  };
}

/**
 * A form's title line (pages/form.vue) : its search, its star, Show extravars and Load from store
 * when the user's options give them, Reload.
 *
 * Args:
 *   options (object): the user's role options.
 *
 * Returns:
 *   Array: the placeholders by name.
 */
export function formButtons(options) {
  return [
    'search',
    'favourite',
    ...(options?.showExtraVars ? ['showExtravars'] : []),
    'reloadForm',
    ...(options?.allowStoredJobs ? ['loadFromStore'] : []),
  ];
}

/**
 * The look of the page at an address, while it loads.
 *
 * Args:
 *   path (string): the address, without the app's base (/settings/users/3).
 *   i18n (Object): { t, locale } - vue-i18n's translate function and the language (the
 *     profile's menu is sorted in it).
 *   options (object): the user's role options (the profile's menu).
 *
 * Returns:
 *   Object|null: { frame, crumbs, tabs, tabWidths, tabItems, buttons, parts: [{ shape, count, card, wide, toolbar, tableColumns,
 *     help }], bare, fill,
 *     description, job } - frame the left
 *     menu beside it ('settings', 'jobs', 'form', 'profile', 'designer'), crumbs the title's
 *     steps (the section first), tabs how many tabs above the card, buttons the widths of those
 *     on the title line, parts the content's
 *     placeholders (card : in a card of their own, on a page without the card ; wide : fields
 *     across the card ; toolbar : a designer section's toolbar above it) ; fill : the page fills
 *     the window (af-fill-page) ; description the line under the title (its info) ; job a job's
 *     id, on a job's page ; null when the address names no known page.
 */
export function pageSkeleton(path, i18n, options) {
  const look = addressLook(path, i18n, options);
  if (!look) return look;
  const shape = pageShape(path);
  const shaped = withPager(shapedLook(look, shape), shape);
  // its title's info (its "?") as it was ; never seen : every page has one but a form
  const info = typeof shape?.info === 'boolean' ? shape.info : look.frame !== 'form';
  // its filters as wide as they were (the audit log's, as wide as their choices made them)
  return { ...shaped, info, ...(shaped.filters && shape?.filters ? { filters: shape.filters } : {}) };
}

/**
 * A page's filters drawn grey, as wide as they were when it was last left (lib/pageShape.js), else
 * the usual widths : shown by a page until their choices are read, so a select does not show
 * narrow first, then widen.
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   Array: AppSkeleton's buttons widths.
 */
export function filtersSkeleton(path) {
  return (
    (path && pageShape(path)?.filters) || (shapeKey(path) === shapeKey('/observability/audit-log') ? AUDIT_FILTERS : [])
  );
}

/**
 * A page's look with the pager it showed under its table when it was left (lib/pageShape.js),
 * when it shows a table.
 *
 * Args:
 *   look (Object): the page's look.
 *   shape (Object|null): the page as it was left.
 *
 * Returns:
 *   Object: the look, { pager } added.
 */
function withPager(look, shape) {
  const table = look.parts?.some((p) => p.shape === 'table');
  return table && shape?.pager ? { ...look, pager: shape.pager } : look;
}

/**
 * A page's look from its address, drawn as it was left where that is known (a record's page, a
 * form's, a settings page in tabs).
 *
 * Args:
 *   look (Object): the page's look from its address.
 *   shape (Object|null): the page as it was left.
 *
 * Returns:
 *   Object: the look.
 */
function shapedLook(look, shape) {
  if (look.record) return asLeft(look, shape);
  // a settings page in tabs, left in the same tabs : the tab it had open (in its title too), the
  // counts they showed (the Status page's checks needing attention), the open tab's content - a
  // list keeps its own columns (lib/listSkeleton.js), the page its own buttons
  if (look.frame === 'settings' && look.tabItems && shape?.tabs && sameTabs(look.tabItems, shape.tabs.items)) {
    const left = asLeft(look, shape);
    const open = look.tabItems[shape.tabs.active] || look.tabItems[0];
    return {
      ...left,
      crumbs: [...look.crumbs.slice(0, -1), { title: open.label, icon: open.icon }],
      tabItems: withCounts(look.tabItems, shape.tabs.items),
      buttons: look.buttons,
      parts: look.parts[0]?.tableColumns ? look.parts : left.parts,
    };
  }
  // a list (a page whose card is its table), left with rows : its table as it was
  const only = look.parts?.length === 1 ? look.parts[0] : null;
  if (only?.shape === 'table' && only.tableColumns && !only.empty && shape?.table) {
    return { ...look, parts: [{ shape: 'table', ...keptTable(shape.table) }] };
  }
  return look;
}

/**
 * A table as it was left (lib/pageShape.js), as AppSkeleton's table props.
 *
 * Args:
 *   table (Object): the kept table, { columns, rows, headless, rowHeights, inset }.
 *
 * Returns:
 *   Object: { count, tableColumns, headless, rowHeights, empty }, and style : the room above and
 *     under it in its card's body when it had some.
 */
function keptTable(table) {
  return {
    count: table.rows,
    tableColumns: table.columns,
    headless: !!table.headless,
    rowHeights: table.rowHeights || null,
    empty: false,
    ...(table.inset ? { style: { paddingTop: `${table.inset[0]}px`, paddingBottom: `${table.inset[1]}px` } } : {}),
  };
}

/**
 * Whether a page's tabs are those it was left with (their labels in the same order).
 *
 * Args:
 *   items (Array): the tabs.
 *   left (Array): the tabs as they were left.
 *
 * Returns:
 *   boolean: true when the same.
 */
function sameTabs(items, left) {
  return left.length === items.length && left.every((x, i) => x.label === items[i].label);
}

/**
 * A page's tabs with the counts they showed when it was left (the same tabs).
 *
 * Args:
 *   items (Array): the tabs, { icon, label, count }.
 *   left (Array): the tabs as they were left.
 *
 * Returns:
 *   Array: the tabs.
 */
function withCounts(items, left) {
  return items.map((x, i) => ('count' in left[i] ? { ...x, count: left[i].count } : x));
}

/**
 * A record's page as it was left (lib/pageShape.js) : its name in its title, its tabs with their
 * counts, the open tab's fields or table ; the usual placeholders for what was not kept.
 *
 * Args:
 *   look (Object): the page's look from its address.
 *   shape (Object|null): its shape when it was left.
 *
 * Returns:
 *   Object: the look.
 */
function asLeft(look, shape) {
  if (!shape) return look;
  // a step not known from the address (a record's name) : the one the page showed
  // (the steps matched from the last : the page's title may have one more at its start, its menu's
  // group)
  const extra = (shape.crumbs?.length || 0) - look.crumbs.length;
  const crumbs =
    extra >= 0
      ? look.crumbs.map((c, i) =>
          c && c.title == null && shape.crumbs[i + extra] ? { ...c, title: shape.crumbs[i + extra] } : c,
        )
      : look.crumbs;
  const tabs = shape.tabs
    ? { tabs: shape.tabs.items.length, tabItems: shape.tabs.items, tabActive: shape.tabs.active }
    : { tabs: look.tabs };
  // the title line's buttons as they were (a job's once read, a record's in its state)
  const buttons = shape.buttons || look.buttons;
  // a form's page : its groups of fields as they were (AppSkeleton's formPage)
  if (shape.form) return { ...look, crumbs, buttons, bare: true, parts: [{ shape: 'formPage', form: shape.form }] };
  const parts = shape.fields
    ? [{ shape: 'form', fields: shape.fields }]
    : shape.table
      ? [
          {
            shape: 'table',
            // the rows it showed (its pager's page at most)
            count: shape.table.rows,
            tableColumns: shape.table.columns,
            headless: !!shape.table.headless,
            rowHeights: shape.table.rowHeights || null,
            ...(shape.table.inset ? keptTable(shape.table) : {}),
          },
        ]
      : look.parts;
  return { ...look, crumbs, ...tabs, buttons, parts };
}

/**
 * A record page's look with its own tabs, while it reads its record (AppPageSkeleton's tabs) :
 * the page knows its tabs (their labels, the open one) before its record ; the look from its
 * address alone draws as many grey ones. Tabs kept as the page was left win : they are those it
 * showed.
 *
 * Args:
 *   look (Object|null): the page's look (pageSkeleton).
 *   tabs (Array|null): the page's tabs, { key, icon, label }.
 *   activeKey (string|null): the open tab's key.
 *
 * Returns:
 *   Object|null: the look, its tabs those of the page when it had none kept.
 */
export function withOwnTabs(look, tabs, activeKey) {
  if (!look || !tabs?.length || look.tabItems) return look;
  const open = tabs.findIndex((x) => x.key === activeKey);
  return { ...look, tabs: tabs.length, tabItems: tabs, tabActive: Math.max(0, open) };
}

/**
 * A page's pager drawn grey, as it was when the page was last left (lib/pageShape.js) : shown by a
 * page that reads its list itself until the list is read, so its pager does not show one page
 * first, then all of them.
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   Object|null: AppSkeleton's pager ; null when not kept.
 */
export function pagerSkeleton(path) {
  return (path && pageShape(path)?.pager) || null;
}

/**
 * A page's table drawn grey : as it was when the page was last left (its columns' widths, its
 * cells' text, its rows), else the list's usual columns and rows (lib/listSkeleton.js). Used by
 * the pages that draw their own table's placeholders once loaded (AppAdminMulti, the audit log).
 *
 * Args:
 *   path (string): the page's address.
 *   kind (string|null): the list's word (LIST_COLUMNS).
 *
 * Returns:
 *   Object: AppSkeleton's table props, { count, tableColumns, headless, rowHeights, empty }.
 */
export function tableSkeleton(path, kind) {
  const table = path ? pageShape(path)?.table : null;
  if (table && !listIsEmpty(kind)) return keptTable(table);
  const look = listTable(kind);
  return { count: look.count, tableColumns: look.tableColumns, headless: false, rowHeights: null, empty: look.empty };
}

/**
 * A page's look from its address alone (pageSkeleton's).
 *
 * Args:
 *   path (string): the address, without the app's base.
 *   i18n (object): { t, te, locale }.
 *   options (object): the user's role options.
 *
 * Returns:
 *   Object|null: the look.
 */
function addressLook(path, { t, te, locale }, options) {
  const clean = path.replace(/\/+$/, '') || '/';
  const words = clean.split('/').filter(Boolean);
  const section = sectionOf(clean, t);
  if (['settings', 'observability'].includes(words[0]) && words.length > 1)
    return settingsPage(words.slice(1), clean, section, t, locale);
  if (words[0] === 'jobs') return jobsPage(words.slice(1), section, t, options);
  // a form : its name is known once it is read (the address carries its slug)
  if (words[0] === 'form' && words[1]) {
    const forms = sectionOf('/forms', t);
    return {
      frame: 'form',
      // the form's title has no icon of its own (pages/form.vue)
      crumbs: [forms, { title: null, icon: null }],
      // its search, its star, Show extravars, Reload, Load from store (pages/form.vue), those the
      // user's options give
      buttons: formButtons(options),
      parts: [{ shape: 'form', count: 5, wide: true }],
      // drawn as it was left, when it was (lib/pageShape.js) : its name, its buttons, its groups
      record: true,
    };
  }
  // the profile : the view the address names, else the first of the menu
  if (words[0] === 'profile') {
    const views = profileMenuViews(
      profileViews(t, () => options),
      locale,
    );
    const view = views.find((v) => v.name === words[1]) || views[0];
    const local = TokenStorage.getPayload()?.user?.type === 'local';
    // the user's own record (/profile/account/user/<name>, pages/profileAccountUser.vue) : its
    // name, its Details tab, its search and Save, its fields
    if (view.name === 'account' && words[2] === 'user' && words[3]) {
      return {
        frame: 'profile',
        view: view.name,
        record: true,
        crumbs: [
          section,
          { title: view.label(), icon: view.icon, to: `/profile/${view.name}` },
          { title: decodeURIComponent(words[3]), icon: 'user' },
          recordTab(words[4], t),
        ],
        tabs: 1,
        buttons: ['search', 'save'],
        parts: [{ shape: 'form', count: 5 }],
      };
    }
    const content = profileContent(view.name, words[2], { t, te, locale }, options, local);
    const tab = content.tabItems?.[content.tabActive || 0];
    return {
      frame: 'profile',
      view: view.name,
      // the open tab last, as the page's title (pages/profile.vue crumbs)
      crumbs: [
        section,
        { title: view.label(), icon: view.icon, to: `/profile/${view.name}` },
        ...(tab ? [{ title: tab.label, icon: tab.icon }] : []),
      ],
      // its search and buttons, by their labels (lib/titleButtons.js) ; Change password for a user
      // of the app's own
      buttons: profileButtons(view.name, local, words[2]),
      // its tabs and content, as the page draws them
      ...content,
    };
  }
  // the designer : its frame and title ; the sections' placeholders when it was the user's the
  // last time its lock was read (lib/designerHeld.js), else an empty card (the start-up screen
  // then shows its page while off, AppDesignerOffPage)
  if (words[0] === 'designer') {
    // held the last time : the section the address names, its title and its editor's tabs
    if (wasHeld()) return designerSection(words.slice(1), section, t, locale, pageShape(clean));
    return {
      frame: 'designer',
      crumbs: [section],
      parts: [],
      // its search and its switch beside the title, grey in their place
      headerActions: ['search', 'startDesigner'],
      fill: true,
    };
  }
  return null;
}

export default { pageSkeleton };
