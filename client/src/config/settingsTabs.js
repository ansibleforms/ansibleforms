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
  // Settings > General : the server's environment variables, by group (pages/admin/settings.vue)
  general: [
    { key: 'server', label: 'settings.settingsPage.envGroupServer', icon: 'globe' },
    { key: 'database', label: 'settings.settingsPage.envGroupDatabase', icon: 'database' },
    { key: 'retention', label: 'settings.settingsPage.envGroupRetention', icon: 'clock-rotate-left' },
    { key: 'backups', label: 'settings.settingsPage.envGroupBackups', icon: 'box-archive' },
    { key: 'authentication', label: 'settings.settingsPage.envGroupAuthentication', icon: 'user-shield' },
    { key: 'security', label: 'settings.settingsPage.envGroupSecurity', icon: 'lock' },
    { key: 'jobs', label: 'settings.settingsPage.envGroupJobs', icon: 'fac,ansible' },
    { key: 'git', label: 'settings.settingsPage.envGroupGit', icon: 'fab,git' },
    { key: 'ytt', label: 'settings.settingsPage.envGroupYtt', icon: 'code' },
    { key: 'logging', label: 'settings.settingsPage.envGroupLogging', icon: 'file-alt' },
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
// the Summary's tabs (pages/admin/summary.vue), over its tables and not under its title : no page
// in tabs. Its grey copy (AppSkeleton 'summary') draws them too
// ------------------------------------------------------------------
export const SUMMARY_TABS = [
  { key: 'forms', label: 'summaryPage.topForms', icon: 'rectangle-list' },
  { key: 'scheduled', label: 'summaryPage.scheduled', icon: 'clock' },
  { key: 'failing', label: 'summaryPage.failingForms', icon: 'triangle-exclamation' },
  { key: 'slowest', label: 'summaryPage.slowForms', icon: 'hourglass-half' },
  { key: 'users', label: 'summaryPage.topUsers', icon: 'users' },
];

/**
 * The Summary's tabs in the order it shows them : the runs scheduled for today first while there
 * are some.
 *
 * Args:
 *   scheduled (number|null): how many runs are still ahead today.
 *
 * Returns:
 *   Array: SUMMARY_TABS, in that order.
 */
export function summaryTabs(scheduled) {
  if (!scheduled) return SUMMARY_TABS;
  const isFirst = (tab) => tab.key === 'scheduled';
  return [...SUMMARY_TABS.filter(isFirst), ...SUMMARY_TABS.filter((tab) => !isFirst(tab))];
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
