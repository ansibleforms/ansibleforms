import { mayOpen } from '@/lib/routePermission';
import { observabilityName } from '@/lib/sections';

// The pages the header search finds, besides the forms.
//
// A page is offered only to a user who may open it : the role option of its route
// (lib/routePermission.js, the route's meta.permission), as in the left menus (AppSidebar,
// AppJobsSidebar) - so a result never bounces them back home.

/**
 * Lists the pages the user may open, for the header search.
 *
 * Args:
 *   t (function): the vue-i18n translate function.
 *   options (object): the role options of the signed-in user (profile.options).
 *
 * Returns:
 *   object[]: the pages, as { title, section, link, icon }.
 */
export function searchPages(t, options) {
  const settings = t('nav.settings');
  const observability = observabilityName(t).title;
  const pages = [
    // ---------------------------------------------------------------
    // the header menu
    // ---------------------------------------------------------------
    { title: t('nav.forms'), section: '', icon: 'rectangle-list', link: '/forms/all' },
    { title: t('nav.jobs'), section: '', icon: 'history', link: '/jobs/all' },
    { title: t('nav.designer'), section: '', icon: 'pen-to-square', link: '/designer' },
    { title: t('nav.profile'), section: '', icon: 'user-gear', link: '/profile' },
    { title: t('nav.apiDocs'), section: '', icon: 'code', link: '/api-docs' },

    // ---------------------------------------------------------------
    // the jobs menu
    // ---------------------------------------------------------------
    {
      title: t('sidebar.schedules'),
      section: t('nav.jobs'),
      icon: 'clock',
      link: '/jobs/scheduled',
    },
    {
      title: t('sidebar.storedJobs'),
      section: t('nav.jobs'),
      icon: 'floppy-disk',
      link: '/jobs/stored',
    },
    // the app's own maintenance tasks (an admin's)
    {
      title: t('jobs.menu.system'),
      section: t('nav.jobs'),
      icon: 'gears',
      link: '/jobs/system',
    },

    // ---------------------------------------------------------------
    // the observability menu
    // ---------------------------------------------------------------
    { title: t('sidebar.summary'), section: observability, icon: 'clipboard-list', link: '/observability/summary' },
    { title: t('nav.jobs'), section: observability, icon: 'calendar-day', link: '/observability/jobs' },
    { title: t('sidebar.topology'), section: observability, icon: 'sitemap', link: '/observability/topology' },
    { title: t('sidebar.status'), section: observability, icon: 'heart-pulse', link: '/observability/status' },
    { title: t('sidebar.statistics'), section: observability, icon: 'chart-column', link: '/observability/statistics' },
    { title: t('sidebar.hostChanges'), section: observability, icon: 'server', link: '/observability/host-changes' },
    {
      title: t('sidebar.hostFailures'),
      section: observability,
      icon: 'circle-xmark',
      link: '/observability/host-failures',
    },
    { title: t('sidebar.deliveries'), section: observability, icon: 'paper-plane', link: '/observability/deliveries' },
    { title: t('sidebar.compute'), section: observability, icon: 'microchip', link: '/observability/compute' },
    { title: t('sidebar.memory'), section: observability, icon: 'memory', link: '/observability/memory' },
    { title: t('sidebar.network'), section: observability, icon: 'network-wired', link: '/observability/network' },
    { title: t('sidebar.storage'), section: observability, icon: 'sd-card', link: '/observability/storage' },
    { title: t('sidebar.runners'), section: observability, icon: 'rocket', link: '/observability/runners' },
    { title: t('sidebar.builders'), section: observability, icon: 'hammer', link: '/observability/builders' },
    { title: t('sidebar.audit'), section: observability, icon: 'clipboard-list', link: '/observability/audit-log' },
    { title: t('sidebar.logs'), section: observability, icon: 'file-lines', link: '/observability/server-log' },

    // ---------------------------------------------------------------
    // the settings menu
    // ---------------------------------------------------------------
    {
      title: t('sidebar.ansibleForms'),
      section: settings,
      icon: 'toolbox',
      link: '/settings/general',
    },
    { title: t('sidebar.defaults'), section: settings, icon: 'display', link: '/settings/defaults' },
    // Branding, and each of its tabs : a search for the logo finds its tab. The tabs in the order of
    // their repository types (lib/repositoryUsage.js), as the other Appearance entries
    { title: t('sidebar.branding'), section: settings, icon: 'copyright', link: '/settings/branding' },
    { title: t('sidebar.logo'), section: settings, icon: 'image', link: '/settings/branding/logo' },
    { title: t('sidebar.icon'), section: settings, icon: 'bookmark', link: '/settings/branding/icon' },
    { title: t('sidebar.name'), section: settings, icon: 'font', link: '/settings/branding/name' },
    { title: t('sidebar.links'), section: settings, icon: 'link', link: '/settings/links' },
    { title: t('sidebar.labels'), section: settings, icon: 'tag', link: '/settings/labels' },
    { title: t('sidebar.announcement'), section: settings, icon: 'bullhorn', link: '/settings/announcements' },
    {
      title: t('sidebar.backups'),
      section: settings,
      icon: 'box-archive',
      link: '/settings/backups',
    },
    // edited in the designer (its Visual tab), no longer a settings page
    {
      title: t('sidebar.categories'),
      section: t('nav.designer'),
      icon: 'folder-tree',
      link: '/designer/categories/visual',
    },
    // edited in the designer (its Visual tab), no longer a settings page
    {
      title: t('sidebar.constants'),
      section: t('nav.designer'),
      icon: 'sliders-h',
      link: '/designer/constants/visual',
    },
    {
      title: t('sidebar.disclaimer'),
      section: settings,
      icon: 'file-signature',
      link: '/settings/disclaimer',
    },
    { title: t('sidebar.users'), section: settings, icon: 'user', link: '/settings/users' },
    {
      title: t('sidebar.groups'),
      section: settings,
      icon: 'users',
      link: '/settings/groups',
    },
    {
      title: t('sidebar.roles'),
      section: settings,
      icon: 'user-shield',
      link: '/settings/roles',
    },
    {
      title: t('sidebar.delegations'),
      section: settings,
      icon: 'user-clock',
      link: '/settings/delegations',
    },
    {
      title: t('sidebar.ldap'),
      section: settings,
      icon: 'address-book',
      link: '/settings/ldap',
    },
    {
      title: t('sidebar.oauth2'),
      section: settings,
      icon: 'right-to-bracket',
      link: '/settings/sso',
    },
    {
      title: t('sidebar.repositories'),
      section: settings,
      icon: 'fab,git',
      link: '/settings/repositories',
    },
    {
      title: t('sidebar.registries'),
      section: settings,
      icon: 'warehouse',
      link: '/settings/registries',
    },
    {
      title: t('sidebar.credentials'),
      section: settings,
      icon: 'lock',
      link: '/settings/credentials',
    },
    {
      title: t('sidebar.secretStores'),
      section: settings,
      icon: 'vault',
      link: '/settings/secret-stores',
    },
    {
      title: t('sidebar.databases'),
      section: settings,
      icon: 'database',
      link: '/settings/databases',
    },
    {
      title: t('sidebar.runners'),
      section: settings,
      icon: 'rocket',
      link: '/settings/runners',
    },
    { title: t('sidebar.builders'), section: settings, icon: 'hammer', link: '/settings/builders' },
    { title: t('sidebar.ssh'), section: settings, icon: 'key', link: '/settings/ssh' },
    {
      title: t('sidebar.knownHosts'),
      section: settings,
      icon: 'server',
      link: '/settings/ssh/known-hosts',
    },
    {
      title: t('sidebar.notifications'),
      section: settings,
      icon: 'bell',
      link: '/settings/notifications',
    },
    {
      title: t('sidebar.chat'),
      section: settings,
      icon: 'comments',
      link: '/settings/chat',
    },
    { title: t('sidebar.mcp'), section: settings, icon: 'robot', link: '/settings/mcp' },
    { title: t('sidebar.syslog'), section: settings, icon: 'tower-broadcast', link: '/settings/syslog' },
    { title: t('sidebar.tracing'), section: settings, icon: 'bars-staggered', link: '/settings/tracing' },
  ];
  return pages.filter((p) => mayOpen(p.link, options));
}
