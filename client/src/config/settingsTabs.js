/******************************************************************/
/*                                                                */
/*  The tabs of the settings pages in tabs : each tab's key (its  */
/*  word in the address), its label and its icon. The one list    */
/*  of them : each page draws its tabs from it, and its grey      */
/*  placeholders while it loads (lib/pageSkeleton.js, AppSkeleton */
/*  'tabs') draw the same icons and labels, unseen under a grey   */
/*  bar, so a grey tab is as wide as the real one in any font,    */
/*  browser and language.                                         */
/*                                                                */
/******************************************************************/

// ------------------------------------------------------------------
// each page's tabs, by its word in the address : key, label (its translation key) and icon
// ------------------------------------------------------------------
const TABS = {
  // Settings > General, Jobs and Security : the server's environment variables, by group (AppEnvSettings ;
  // which are in each, config/envGroups.js)
  general: [
    { key: 'server', label: 'settings.settingsPage.envGroupServer', icon: 'server' },
    { key: 'database', label: 'settings.settingsPage.envGroupDatabase', icon: 'database' },
    { key: 'folders', label: 'settings.settingsPage.envGroupFolders', icon: 'folder-open' },
    { key: 'retention', label: 'settings.settingsPage.envGroupRetention', icon: 'calendar-days' },
    { key: 'backups', label: 'settings.settingsPage.envGroupBackups', icon: 'box-archive' },
    { key: 'git', label: 'settings.settingsPage.envGroupGit', icon: 'fab,git' },
    { key: 'ytt', label: 'settings.settingsPage.envGroupYtt', icon: 'code' },
    { key: 'logging', label: 'settings.settingsPage.envGroupLogging', icon: 'file-alt' },
  ],
  jobs: [
    { key: 'launch', label: 'settings.settingsPage.envGroupLaunch', icon: 'play' },
    { key: 'output', label: 'settings.settingsPage.envGroupOutput', icon: 'terminal' },
    { key: 'limits', label: 'settings.settingsPage.envGroupLimits', icon: 'gauge' },
    { key: 'uploads', label: 'settings.settingsPage.envGroupUploads', icon: 'upload' },
    { key: 'awx', label: 'settings.settingsPage.envGroupAwx', icon: 'rocket' },
  ],
  security: [
    { key: 'sign-in', label: 'settings.settingsPage.envGroupSignIn', icon: 'right-to-bracket' },
    { key: 'tokens', label: 'settings.settingsPage.envGroupTokens', icon: 'hourglass-half' },
    { key: 'https', label: 'settings.settingsPage.envGroupHttps', icon: 'lock' },
    { key: 'headers', label: 'settings.settingsPage.envGroupHeaders', icon: 'list' },
    { key: 'expressions', label: 'settings.settingsPage.envGroupExpressions', icon: 'code' },
    { key: 'secrets', label: 'settings.settingsPage.envGroupSecrets', icon: 'key' },
  ],
  status: [
    { key: 'checks', label: 'health.sectionChecks', icon: 'list-check' },
    { key: 'information', label: 'health.sectionInfo', icon: 'circle-info' },
  ],
  // the defaults of Profile > Preferences : the theme first, the others sorted (SORTED_AFTER_FIRST)
  defaults: [
    { key: 'theme', label: 'profilePage.tabTheme', icon: 'palette' },
    { key: 'appearance', label: 'profilePage.tabLayout', icon: 'table-columns' },
    { key: 'datetime', label: 'profilePage.tabDateTime', icon: 'clock' },
    { key: 'language', label: 'profilePage.tabLanguage', icon: 'language' },
  ],
  branding: [
    { key: 'name', label: 'sidebar.name', icon: 'font' },
    { key: 'logo', label: 'sidebar.logo', icon: 'image' },
    { key: 'icon', label: 'sidebar.icon', icon: 'bookmark' },
  ],
  links: [
    { key: 'builtin', label: 'settings.interface.tabBuiltin', icon: 'cube' },
    { key: 'custom', label: 'settings.interface.tabCustom', icon: 'pen-to-square' },
  ],
  ssh: [
    { key: 'key', label: 'settings.ssh.tabKey', icon: 'key' },
    { key: 'known-hosts', label: 'sidebar.knownHosts', icon: 'server' },
  ],
  chat: [
    { key: 'general', label: 'settings.chat.tabGeneral', icon: 'sliders' },
    { key: 'model-provider', label: 'settings.chat.tabProvider', icon: 'robot' },
    { key: 'credentials', label: 'settings.chat.tabCredentials', icon: 'key' },
    { key: 'limits', label: 'settings.chat.tabLimits', icon: 'gauge' },
  ],
  mcp: [
    { key: 'general', label: 'settings.settingsPage.mcpTabGeneral', icon: 'sliders' },
    { key: 'client-configuration', label: 'settings.settingsPage.mcpClientConfig', icon: 'plug' },
  ],
};

// ------------------------------------------------------------------
// the tabs of today's jobs (pages/admin/today-jobs.vue), over its tables and not under its title : no page
// in tabs ; a card above for each, with its count. Its grey copy (AppSkeleton 'today') draws them too
// ------------------------------------------------------------------
export const TODAY_TABS = [
  { key: 'scheduled', label: 'summaryPage.scheduled', icon: 'clock' },
  { key: 'running', label: 'summaryPage.running', icon: 'play' },
  { key: 'paused', label: 'summaryPage.paused', icon: 'pause' },
  { key: 'approve', label: 'summaryPage.approve', icon: 'hourglass-half' },
  { key: 'success', label: 'summaryPage.succeeded', dayLabel: 'todayPage.succeeded', icon: 'check' },
  { key: 'failed', label: 'summaryPage.failed', dayLabel: 'todayPage.failed', icon: 'xmark' },
];

/**
 * The tabs of a period : of one that is over, those of the jobs that ended in it ; the others are
 * disabled, as what is scheduled, runs or waits is so now.
 *
 * Args:
 *   period (object): { key, current } (lib/period.js periodAt).
 *
 * Returns:
 *   Array: the tabs, { key, label, icon, disabled }.
 */
export function tabsOfPeriod({ key, current }) {
  if (key === 'today') return TODAY_TABS;
  return TODAY_TABS.map((x) => (x.dayLabel ? { ...x, label: x.dayLabel } : { ...x, disabled: !current }));
}

/**
 * The tab of today's jobs open at its plain address : the first that has something, else the first.
 *
 * Args:
 *   tabs (Array): the tabs shown, each { key, count }.
 *
 * Returns:
 *   string: its key.
 */
export function firstTodayTab(tabs) {
  const open = tabs.filter((tab) => !tab.disabled);
  return (open.find((tab) => tab.count) || open[0]).key;
}

// the pages whose tabs after the first are in alphabetical order of their label, in the user's
// language
const SORTED_AFTER_FIRST = ['defaults'];

/**
 * Whether a settings page is in tabs.
 *
 * Args:
 *   page (string): the page's word in the address (general, chat ...).
 *
 * Returns:
 *   boolean: true when it has tabs.
 */
export function hasSettingsTabs(page) {
  return page in TABS;
}

/**
 * Whether a settings page has a tab.
 *
 * Args:
 *   page (string): the page's word in the address (general, chat ...).
 *   key (string): the tab's.
 *
 * Returns:
 *   boolean: true when it has.
 */
export function settingsTabExists(page, key) {
  return (TABS[page] || []).some((tab) => tab.key === key);
}

/**
 * A settings page's tabs, in the order the page shows them.
 *
 * Args:
 *   page (string): the page's word in the address (general, chat ...).
 *   t (Function): vue-i18n's translate function.
 *   locale (Ref|string): the user's language (a sorted page's order), or vue-i18n's ref of it.
 *
 * Returns:
 *   Array: [{ key, label, icon }], label translated ; empty for a page without tabs.
 */
export function settingsTabs(page, t, locale = 'en') {
  const tabs = (TABS[page] || []).map((tab) => ({ ...tab, label: t(tab.label) }));
  if (!SORTED_AFTER_FIRST.includes(page) || tabs.length < 2) return tabs;
  const language = locale?.value ?? locale;
  const [first, ...rest] = tabs;
  return [first, ...rest.sort((a, b) => a.label.localeCompare(b.label, language))];
}

/**
 * The translation key of a settings page's tab's label (a page that translates it itself, as
 * Settings > General's groups do when the language changes).
 *
 * Args:
 *   page (string): the page's word in the address.
 *   key (string): the tab's key.
 *
 * Returns:
 *   Object|null: { label, icon } - the translation key and the icon ; null when unknown.
 */
export function settingsTab(page, key) {
  const tab = (TABS[page] || []).find((x) => x.key === key);
  return tab ? { label: tab.label, icon: tab.icon } : null;
}

export default { hasSettingsTabs, settingsTabs, settingsTab };
