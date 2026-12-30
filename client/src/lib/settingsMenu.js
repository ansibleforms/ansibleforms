/******************************************************************/
/*                                                                */
/*  The entries of the two menus of the instance's pages : the    */
/*  settings' (what is set) and the observability's (how it does and */
/*  what happened, read and never set). Their sections, and in    */
/*  each the pages with their title, icon and link. Their sidebar */
/*  (AppSidebar) shows those the user may open ; the start-up     */
/*  screen names a page by them (lib/pageSkeleton.js) before the  */
/*  page runs.                                                    */
/*                                                                */
/******************************************************************/

// where each leads (the header's link, a title's first step) : its menu's first page
export const SETTINGS_HOME = '/settings/general';
export const OBSERVABILITY_HOME = '/observability/summary';

/**
 * The settings menu, every entry (not filtered on the user's role options).
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Array: [{ title, items: [{ title, icon, link }] }], in the menu's order.
 */
export function settingsMenu(t) {
  return [
    {
      // The instance itself : configure it, back it up. The first,
      // because "where do I set the url" is what an admin opens this menu for most often.
      title: t('sidebar.sections.system'),
      items: [
        { title: t('sidebar.ansibleForms'), icon: 'toolbox', link: '/settings/general' },
        // how the jobs run ; how long they are kept is General's
        { title: t('nav.jobs'), icon: 'history', link: '/settings/jobs' },
        // the database backups : the instance's own data, so with the instance
        { title: t('sidebar.backups'), icon: 'box-archive', link: '/settings/backups' },
        // the app's own private key, and the servers it trusts
        { title: t('sidebar.ssh'), icon: 'key', link: '/settings/ssh' },
        // the rules for everyone (sign-in, tokens, https, headers, expressions) ; who gets
        // in is Access's
        { title: t('sidebar.security'), icon: 'shield-halved', link: '/settings/security' },
        // the AI features : the chat that fills in forms, the server AI agents call
        { title: t('sidebar.chat'), icon: 'comments', link: '/settings/chat' },
        { title: t('sidebar.mcp'), icon: 'robot', link: '/settings/mcp' },
      ],
    },
    {
      // How the instance looks : its defaults, its branding (its name, the logo in the top bar, the
      // icon in the browser tab), the header's links, the label beside the logo, the announcement
      title: t('sidebar.sections.appearance'),
      items: [
        { title: t('sidebar.defaults'), icon: 'display', link: '/settings/defaults' },
        { title: t('sidebar.branding'), icon: 'copyright', link: '/settings/branding' },
        { title: t('sidebar.links'), icon: 'link', link: '/settings/links' },
        { title: t('sidebar.labels'), icon: 'tag', link: '/settings/labels' },
        { title: t('sidebar.announcement'), icon: 'bullhorn', link: '/settings/announcements' },
      ],
    },
    {
      // Who may sign in, and what they may do once in. Roles lives here rather
      // than with the other two config.yaml editors : sharing code is not a reason
      // to group them, and permissions belong next to users and groups.
      title: t('sidebar.sections.access'),
      items: [
        // what everyone accepts once before using the app, and who did
        { title: t('sidebar.disclaimer'), icon: 'file-signature', link: '/settings/disclaimer' },
        // what the app logs in with elsewhere : the connections name them. Open to who sets the
        // connections (showConnectionsSettings), not to who has the access settings alone
        { title: t('sidebar.credentials'), icon: 'lock', link: '/settings/credentials' },
        { title: t('sidebar.users'), icon: 'user', link: '/settings/users' },
        { title: t('sidebar.groups'), icon: 'users', link: '/settings/groups' },
        // 'user-shield' not 'users' : groups already own the people icon, and
        // roles are about what a member may do, not who the members are
        { title: t('sidebar.roles'), icon: 'user-shield', link: '/settings/roles' },
        // who approves for whom while they are away
        { title: t('sidebar.delegations'), icon: 'user-clock', link: '/settings/delegations' },
        { title: t('sidebar.ldap'), icon: 'address-book', link: '/settings/ldap' },
        { title: t('sidebar.oauth2'), icon: 'right-to-bracket', link: '/settings/sso' },
      ],
    },
    {
      // Outbound : the systems AnsibleForms reaches (the credentials for them are Access's).
      // Notifications belong here rather than under a section of its own - an smtp host,
      // a Slack or Teams webhook, a Telegram bot or any webhook is a system it reaches, the
      // same shape as runners and repositories, with the same 'test it' action.
      title: t('sidebar.sections.connections'),
      items: [
        // where forms and playbooks come from, the container registries the execution environments
        // are pushed to, the stores holding what they log in with, the databases forms query
        // (each naming its database credential), where jobs run ; then the rest
        {
          title: t('sidebar.repositories'),
          icon: 'fab,git',
          link: '/settings/repositories',
        },
        { title: t('sidebar.registries'), icon: 'warehouse', link: '/settings/registries' },
        { title: t('sidebar.secretStores'), icon: 'vault', link: '/settings/secret-stores' },
        { title: t('sidebar.databases'), icon: 'database', link: '/settings/databases' },
        { title: t('sidebar.runners'), icon: 'rocket', link: '/settings/runners' },
        // the RTE builders, runners of another kind : they build the EE images, run no job
        { title: t('sidebar.builders'), icon: 'hammer', link: '/settings/builders' },
        { title: t('sidebar.notifications'), icon: 'bell', link: '/settings/notifications' },
        // where the server log and the audit entries are sent
        { title: t('sidebar.syslog'), icon: 'tower-broadcast', link: '/settings/syslog' },
        // where each job's trace is sent
        { title: t('sidebar.tracing'), icon: 'bars-staggered', link: '/settings/tracing' },
      ],
    },
  ];
}

/**
 * The observability menu, every entry (not filtered on the user's role options).
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Array: [{ title, items: [{ title, icon, link }] }], in the menu's order.
 */
export function observabilityMenu(t) {
  return [
    {
      // How the instance does, seen at a glance : its jobs, its machines, its health
      title: t('sidebar.sections.overview'),
      items: [
        { title: t('sidebar.summary'), icon: 'clipboard-list', link: '/observability/summary' },
        // (today's : every job is under the header's Jobs)
        { title: t('nav.jobs'), icon: 'history', link: '/observability/jobs' },
        { title: t('sidebar.topology'), icon: 'sitemap', link: '/observability/topology' },
        { title: t('sidebar.status'), icon: 'heart-pulse', link: '/observability/status' },
      ],
      // (how it did over the last days : the Insights, under it)
    },
    {
      // What the last days come to : the runs, what they changed, what failed, how long they waited for
      // somebody
      title: t('sidebar.sections.insights'),
      items: [
        { title: t('sidebar.statistics'), icon: 'chart-column', link: '/observability/form-runs' },
        { title: t('sidebar.hostChanges'), icon: 'server', link: '/observability/host-changes' },
        { title: t('sidebar.hostFailures'), icon: 'circle-xmark', link: '/observability/host-failures' },
        { title: t('sidebar.approvals'), icon: 'user-check', link: '/observability/approvals' },
      ],
    },
    // What the server uses to do it : its processor and memory, its requests, its folders
    {
      title: t('sidebar.sections.resources'),
      items: [
        { title: t('sidebar.compute'), icon: 'microchip', link: '/observability/compute' },
        { title: t('sidebar.memory'), icon: 'memory', link: '/observability/memory' },
        { title: t('sidebar.network'), icon: 'network-wired', link: '/observability/network' },
        { title: t('sidebar.storage'), icon: 'sd-card', link: '/observability/storage' },
      ],
    },
    {
      // What it reaches, each as it is set up under Settings > Connections : the pulls and pushes of the
      // repositories, whether the runners and the builders keep up, their slots and the jobs waiting for
      // one ; the notifications
      title: t('sidebar.sections.connections'),
      items: [
        { title: t('sidebar.repositories'), icon: 'fab,git', link: '/observability/repositories' },
        { title: t('sidebar.runners'), icon: 'rocket', link: '/observability/runners' },
        { title: t('sidebar.builders'), icon: 'hammer', link: '/observability/builders' },
        // sent, or not and why
        { title: t('sidebar.deliveries'), icon: 'bell', link: '/observability/notifications' },
      ],
    },
    {
      // What happened on the instance : who changed what (the audit log), and what the server
      // itself reported (the server log, for troubleshooting)
      title: t('sidebar.sections.logs'),
      items: [
        { title: t('sidebar.audit'), icon: 'clipboard-list', link: '/observability/audit-log' },
        { title: t('sidebar.logs'), icon: 'file-lines', link: '/observability/server-log' },
      ],
    },
  ];
}

/**
 * Whether an address is one of the observability pages.
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   boolean: true under /observability.
 */
export function isObservability(path) {
  return path === '/observability' || path.startsWith('/observability/');
}

/**
 * Whether an address is one of the logs (the audit log, the server log) : the observability pages that
 * stay with the others switched off (SHOW_OBSERVABILITY).
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   boolean: true for them.
 */
export function isLogPage(path) {
  return /^\/observability\/(audit|server)-log(\/|$)/.test(path);
}

/**
 * The menu a page is in : the observability's for its pages, else the settings'.
 *
 * Args:
 *   path (string): the page's address.
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Array: the menu's sections (settingsMenu, observabilityMenu).
 */
export function menuOf(path, t) {
  return isObservability(path) ? observabilityMenu(t) : settingsMenu(t);
}

/**
 * The menu's entry of a settings or observability page : the one whose link starts its address.
 *
 * Args:
 *   path (string): the page's address (/settings/credentials/3).
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object|null: { title, icon, link }, or null for an address outside the menu.
 */
export function settingsEntry(path, t) {
  const items = menuOf(path, t).flatMap((s) => s.items);
  return items.find((i) => path === i.link || path.startsWith(i.link + '/')) || null;
}

/**
 * The menu's section of a settings or observability page (System, Access, Logs, ...) : the one holding
 * its entry.
 *
 * Args:
 *   path (string): the page's address (/settings/defaults).
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   Object|null: { title }, or null for an address outside the menu.
 */
export function settingsSection(path, t) {
  const section = menuOf(path, t).find((s) => s.items.some((i) => path === i.link || path.startsWith(i.link + '/')));
  return section ? { title: section.title } : null;
}

export default { settingsMenu, observabilityMenu, isObservability, menuOf, settingsEntry, settingsSection };
