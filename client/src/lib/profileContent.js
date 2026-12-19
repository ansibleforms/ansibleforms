/******************************************************************/
/*                                                                */
/*  What the profile's views hold (pages/profile.vue), for the    */
/*  page and its placeholders alike (lib/pageSkeleton.js) :       */
/*  Preferences' tabs and fields, the permissions in their        */
/*  groups (a tab each), the fields of Change password and the    */
/*  account's rows. The start-up screen draws each view with      */
/*  them in grey, as the page will draw it.                       */
/*                                                                */
/******************************************************************/
import { roleOptionGroups, roleOptionDescription, roleOptionLabel, effectiveRoleOption } from '@/config/roles';
import { hasPermission } from '@/lib/permission';

/**
 * Preferences' tabs : the theme first, the others in alphabetical order of their title in the
 * user's language. The notifications have a view of their own (Profile > Notifications).
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *   locale (string): the user's language.
 *
 * Returns:
 *   Array: the tabs, { key, label, icon }.
 */
export function preferenceTabs(t, locale) {
  return [
    { key: 'theme', label: t('profilePage.tabTheme'), icon: 'palette' },
    // the layout's key stays appearance, the tab's name before
    ...[
      { key: 'appearance', label: t('profilePage.tabLayout'), icon: 'table-columns' },
      { key: 'datetime', label: t('profilePage.tabDateTime'), icon: 'clock' },
      { key: 'language', label: t('profilePage.tabLanguage'), icon: 'language' },
    ].sort((a, b) => a.label.localeCompare(b.label, locale)),
  ];
}

/**
 * Whether the user may have desktop notifications : only a user who sees its jobs.
 *
 * Args:
 *   options (object): the user's role options.
 *
 * Returns:
 *   boolean: true when offered.
 */
export function mayNotify(options) {
  return hasPermission(options, 'showJobs');
}

// a permission group's icon : as its place in the app
const PERMISSION_ICONS = { settings: 'gear', designer: 'pen-to-square', jobs: 'history', access: 'user-shield' };

/**
 * A permission group's icon.
 *
 * Args:
 *   name (string): the group's name.
 *
 * Returns:
 *   string: its icon.
 */
export function permissionIcon(name) {
  return PERMISSION_ICONS[name] || 'ellipsis';
}

/**
 * The user's options in their groups, as the role's page shows them (config/roles.js) ; an option
 * the server sends in no group (a hand-written key) lands in "other", under its own name. Each
 * option says whether it applies and why (an option included in another that is on is allowed,
 * one missing the option it needs is not).
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *   te (Function): vue-i18n's "has a translation" function.
 *   locale (string): the user's language.
 *   options (object): the user's role options.
 *
 * Returns:
 *   Array: the groups with options, { name, title, options, allowed }, in alphabetical order of
 *     their title, Other last.
 */
export function permissionGroups(t, te, locale, options) {
  const opts = options || {};
  const groups = [
    ...roleOptionGroups.map((g) => ({ name: g.name, title: () => t(g.title), keys: g.keys })),
    { name: 'other', title: () => t('profilePage.groupOther'), keys: [] },
  ];
  // showExtraVars (capital V) is the server's legacy spelling of showExtravars, listed under jobs :
  // not shown twice
  const grouped = new Set([...groups.flatMap((g) => g.keys), 'showExtraVars']);
  return groups
    .map((g) => {
      const keys = g.keys.filter((k) => k in opts);
      if (g.name === 'other') keys.push(...Object.keys(opts).filter((k) => !grouped.has(k)));
      const shown = keys.map((k) => {
        const eff = effectiveRoleOption(opts, k);
        const note = eff.includedBy
          ? t('settings.settingsPage.roleOptionIncluded', { option: roleOptionLabel(t, eff.includedBy) })
          : eff.needs
            ? t('settings.settingsPage.roleOptionNeeds', { option: roleOptionLabel(t, eff.needs) })
            : '';
        return {
          key: k,
          description: roleOptionDescription(t, te, k),
          value: eff.value,
          note,
          access: eff.value ? t('profilePage.allowed') : t('profilePage.notAllowed'),
        };
      });
      return { name: g.name, title: g.title(), options: shown, allowed: shown.filter((o) => o.value).length };
    })
    .filter((g) => g.options.length)
    .sort((a, b) => (a.name === 'other') - (b.name === 'other') || a.title.localeCompare(b.title, locale));
}

/**
 * The permissions' tabs : a group each, how many of its options are allowed beside its name.
 *
 * Args:
 *   groups (Array): the groups (permissionGroups).
 *
 * Returns:
 *   Array: the tabs, { key, label, icon, count }.
 */
export function permissionTabs(groups) {
  return groups.map((g) => ({
    key: g.name,
    label: g.title,
    icon: permissionIcon(g.name),
    count: `${g.allowed}/${g.options.length}`,
  }));
}

// ------------------------------------------------------------------
// the fields of each tab, as the page lays them out : each its label's key, its kind (a box, a
// switch, a text) and its help lines
// ------------------------------------------------------------------
export const PREFERENCE_FIELDS = {
  theme: [{ label: 'profilePage.theme', help: 1 }],
  appearance: [
    { label: 'profilePage.formsView', help: 1 },
    { label: 'profilePage.menuWidth', help: 1 },
  ],
  datetime: [
    { label: 'profilePage.timezone', help: 1 },
    { label: 'profilePage.dateFormat', help: 1 },
    { label: 'profilePage.preview', kind: 'preview' },
  ],
  language: [{ label: 'profilePage.language', help: 1 }],
};
/**
 * The Notifications view's one tab, above its card, as Change password has its own : every
 * profile view with a card of fields has a tab header naming it.
 *
 * Args:
 *   t (function): vue-i18n's t.
 *
 * Returns:
 *   object[]: { key, label, icon } of its tab.
 */
export function notificationTabs(t) {
  return [{ key: 'desktop', label: t('profilePage.notifications'), icon: 'desktop' }];
}
// the Notifications view's switches, in their order (AppProfileNotifications)
export const NOTIFICATION_FIELDS = [
  { label: 'profilePage.notifications', kind: 'switch', help: 1 },
  { label: 'profilePage.notifyEnded', kind: 'radio', options: 3, help: 1 },
  { label: 'profilePage.notifyFailed', kind: 'radio', options: 3, help: 1 },
  { label: 'profilePage.notifyStarted', kind: 'radio', options: 3, help: 1 },
  { label: 'profilePage.notifyScheduled', kind: 'radio', options: 3, help: 1 },
  { label: 'profilePage.notifyApprove', kind: 'radio', options: 3, help: 1 },
];
export const PASSWORD_FIELDS = [
  { label: 'profilePage.currentPassword' },
  { label: 'profilePage.newPassword' },
  { label: 'profilePage.confirmPassword' },
];
// the account's rows : each its label's key, its value's usual width, a count beside the label
/**
 * The account's tabs : the user (name, username, login type), then its groups and its roles, a
 * row each, how many beside their tab's name once known (the groups are read from the server :
 * no count until then).
 *
 * Args:
 *   t (function): vue-i18n's t.
 *   counts (object): { groups, roles } - how many of each, undefined while unknown.
 *
 * Returns:
 *   Array: the tabs, { key, label, icon, count }.
 */
export function accountTabs(t, counts = {}) {
  return [
    { key: 'user', label: t('profilePage.tabUser'), icon: 'user' },
    { key: 'groups', label: t('profilePage.groups'), icon: 'users', count: counts.groups },
    { key: 'roles', label: t('profilePage.roles'), icon: 'user-shield', count: counts.roles },
  ];
}

export default {
  preferenceTabs,
  mayNotify,
  permissionIcon,
  permissionGroups,
  permissionTabs,
  PREFERENCE_FIELDS,
  PASSWORD_FIELDS,
  accountTabs,
};
