// Routes

// Composables
import { createRouter, createWebHistory } from 'vue-router';
import { JOBS_STATUS_SLUGS, ALL_JOBS } from '@/lib/jobsPath';
import BaseUrl from '@/lib/BaseUrl';
import { DESIGNER_TABS, designerAddressExists } from '@/config/designerTabs';
import { TODAY_TABS, settingsTabExists } from '@/config/settingsTabs';
import { profileViews } from '@/config/profileViews';

// Pages load on first visit rather than up front: each becomes its own chunk, so the first
// page view downloads the app shell and that page instead of the whole application.
const designer = () => import('@/pages/designer.vue');
const index = () => import('@/pages/index.vue');
const form = () => import('@/pages/form.vue');
const login = () => import('@/pages/login.vue');
const logout = () => import('@/pages/logout.vue');
const logs = () => import('@/pages/logs.vue');
const jobs = () => import('@/pages/jobs.vue');
const apidocs = () => import('@/pages/api-docs.vue');
const unknown = () => import('@/pages/unknown.vue');
const changePassword = () => import('@/pages/change-password.vue');
const profile = () => import('@/pages/profile.vue');
const profileAccountUser = () => import('@/pages/profileAccountUser.vue');
const schema = () => import('@/pages/schema.vue');
const error = () => import('@/pages/error.vue');

// admin
const credentials = () => import('@/pages/admin/credentials.vue');
const credential = () => import('@/pages/admin/credential.vue');
const sso = () => import('@/pages/admin/sso.vue');
const ssoProvider = () => import('@/pages/admin/sso-provider.vue');
const groups = () => import('@/pages/admin/groups.vue');
const group = () => import('@/pages/admin/group.vue');
const directoryGroup = () => import('@/pages/admin/directory-group.vue');
const ldap = () => import('@/pages/admin/ldap.vue');
const ldapDirectory = () => import('@/pages/admin/ldap-directory.vue');
const chatSettings = () => import('@/pages/admin/chat.vue');
const mcpSettings = () => import('@/pages/admin/mcp.vue');
const notificationChannels = () => import('@/pages/admin/notificationChannels.vue');
const notificationChannel = () => import('@/pages/admin/notification-channel.vue');
const syslogServers = () => import('@/pages/admin/syslogServers.vue');
const syslogServer = () => import('@/pages/admin/syslog-server.vue');
const tracing = () => import('@/pages/admin/tracing.vue');
const traceCollector = () => import('@/pages/admin/trace-collector.vue');
const brandingPage = () => import('@/pages/admin/branding.vue');
const defaultsPage = () => import('@/pages/admin/defaults.vue');
const linksPage = () => import('@/pages/admin/links.vue');
const labelsPage = () => import('@/pages/admin/labels.vue');
const delegationsPage = () => import('@/pages/admin/delegations.vue');
const labelPage = () => import('@/pages/admin/label.vue');
const announcementsPage = () => import('@/pages/admin/announcements.vue');
const announcementPage = () => import('@/pages/admin/announcement.vue');
const disclaimerPage = () => import('@/pages/admin/disclaimer.vue');
const disclaimerVersion = () => import('@/pages/admin/disclaimer-version.vue');
const repositories = () => import('@/pages/admin/repositories.vue');
const repository = () => import('@/pages/admin/repository.vue');
const schedules = () => import('@/pages/admin/schedules.vue');
const schedule = () => import('@/pages/schedule.vue');
const storedJobs = () => import('@/pages/admin/stored-jobs.vue');
const storedJob = () => import('@/pages/stored-job.vue');
const systemTasks = () => import('@/pages/admin/system-tasks.vue');
const systemTask = () => import('@/pages/system-task.vue');
const settings = () => import('@/pages/admin/settings.vue');
const jobSettings = () => import('@/pages/admin/job-settings.vue');
const security = () => import('@/pages/admin/security.vue');
const status = () => import('@/pages/admin/status.vue');
const todayJobs = () => import('@/pages/admin/today-jobs.vue');
const summary = () => import('@/pages/admin/summary.vue');
const compute = () => import('@/pages/admin/compute.vue');
const memory = () => import('@/pages/admin/memory.vue');
const network = () => import('@/pages/admin/network.vue');
const storage = () => import('@/pages/admin/storage.vue');
const topology = () => import('@/pages/admin/topology.vue');
const statistics = () => import('@/pages/admin/statistics.vue');
const hostChanges = () => import('@/pages/admin/host-changes.vue');
const hostFailures = () => import('@/pages/admin/host-failures.vue');
const approvals = () => import('@/pages/admin/approvals.vue');
const deliveries = () => import('@/pages/admin/deliveries.vue');
const repositoryHistory = () => import('@/pages/admin/repository-history.vue');
const secretStores = () => import('@/pages/admin/secretStores.vue');
const capacity = () => import('@/pages/admin/capacity.vue');
const secretStore = () => import('@/pages/admin/secret-store.vue');
const registries = () => import('@/pages/admin/registries.vue');
const registry = () => import('@/pages/admin/registry.vue');
const databases = () => import('@/pages/admin/databases.vue');
const database = () => import('@/pages/admin/database.vue');
const runners = () => import('@/pages/admin/runners.vue');
const builders = () => import('@/pages/admin/builders.vue');
const builder = () => import('@/pages/admin/builder.vue');
const runner = () => import('@/pages/admin/runner.vue');
const audit = () => import('@/pages/admin/audit.vue');
const roles = () => import('@/pages/admin/roles.vue');
const role = () => import('@/pages/admin/role.vue');
const ssh = () => import('@/pages/admin/ssh.vue');
const users = () => import('@/pages/admin/users.vue');
const user = () => import('@/pages/admin/user.vue');
const directoryUser = () => import('@/pages/admin/directory-user.vue');
const backups = () => import('@/pages/admin/backups.vue');
const backupPage = () => import('@/pages/admin/backup.vue');

import TokenStorage from '@/lib/TokenStorage.js';
import { hasPermission } from '@/lib/permission';
import { isLogPage, isObservability } from '@/lib/settingsMenu';
import { ssoSettled } from '@/lib/ssoReturn';
import axios from 'axios';
import { getActivePinia } from 'pinia';
import { useAppStore } from '@/stores/app';

// the profile's views, by their word in the address : any other is not found
const PROFILE_VIEWS = profileViews((key) => key).map((view) => view.name);

// Every route that needs a role option says which, as `meta.permission` : the one guard below
// checks it, and the left menus and the header search read it from the route a link resolves to
// (lib/routePermission.js) - one declaration, where it used to be restated in three places.
// a page in tabs ends in /:tab? : its tab is the last part of its address
// (composables/useRouteTab.js), the first tab none
const routes = [
  // root routes
  // the forms list : every form at /forms/all, a category at /forms/<category> (lib/formsPath.js) ;
  // the app's start page is every form
  { path: '/', name: '/', redirect: '/forms/all' },
  { path: '/forms', redirect: '/forms/all' },
  { path: '/forms/:category(.*)', name: '/forms', component: index },
  // a view at /designer/<view>, the form edited at /designer/forms/<form>, then the editor shown
  // (/visual, /preview ; pages/designer.vue). Only its sections : any other (a section it no
  // longer has, as roles) is not found
  {
    path: `/designer/:view(${Object.keys(DESIGNER_TABS).join('|')})?/:item?/:editor?`,
    name: '/designer',
    component: designer,
    meta: { permission: 'showDesigner' },
  },
  // a form : /form/<its name>, whatever category it is opened from (lib/formsPath.js)
  { path: '/form/:slug', name: '/form', component: form },
  { path: '/login', name: '/login', component: login },
  { path: '/change-password', name: '/change-password', component: changePassword },
  // the profile : a view at /profile/<view> ; /profile alone opens the first of its menu ; a view
  // in tabs (Preferences) its tab after it, the first tab none
  // the user's own record, from Profile > Account's User tab : its name, then its tab (Details,
  // none) ; fixed words outrank the profile's /:view/:tab, whatever the order
  {
    path: '/profile/account/user/:name/:tab?',
    name: '/profile/account/user',
    component: profileAccountUser,
  },
  { path: `/profile/:view(${PROFILE_VIEWS.join('|')})?/:tab?`, name: '/profile', component: profile },
  { path: '/logout', name: '/logout', component: logout },
  // every job at /jobs/all (lib/jobsPath.js) ; /jobs leads there
  {
    path: '/jobs',
    name: '/jobs',
    redirect: (to) => ({ path: `/jobs/${ALL_JOBS}`, query: to.query }),
    meta: { permission: 'showJobs' },
  },
  // the scheduled and stored jobs live with the jobs (their menu is the jobs menu) ; a fixed
  // segment outranks /jobs/:id, whatever the order
  {
    path: '/jobs/scheduled',
    name: '/jobs/scheduled',
    component: schedules,
    meta: { permission: 'allowScheduledJobs' },
  },
  {
    path: '/jobs/scheduled/:id(\\d+)/:tab?',
    name: '/jobs/scheduled/:id',
    component: schedule,
    meta: { permission: 'allowScheduledJobs' },
  },
  { path: '/jobs/stored', name: '/jobs/stored', component: storedJobs, meta: { permission: 'allowStoredJobs' } },
  {
    path: '/jobs/stored/:id(\\d+)/:tab?',
    name: '/jobs/stored/:id',
    component: storedJob,
    meta: { permission: 'allowStoredJobs' },
  },
  // the app's own maintenance tasks and their runs : the admin settings' (the api's guard,
  // showSettings), read only ; a task by its key (jobCleanup)
  { path: '/jobs/system', name: '/jobs/system', component: systemTasks, meta: { permission: 'showSettings' } },
  {
    path: '/jobs/system/:key([A-Za-z]\\w*)/:tab?',
    name: '/jobs/system/:key',
    component: systemTask,
    meta: { permission: 'showSettings' },
  },
  // the jobs of a status (/jobs/running, /jobs/approval ...) ; a job's page by its number only,
  // so a status's name is never read as a job
  {
    path: `/jobs/:status(${[ALL_JOBS, ...JOBS_STATUS_SLUGS].join('|')})`,
    name: '/jobs/:status',
    component: jobs,
    meta: { permission: 'showJobs' },
  },
  { path: '/jobs/:id(\\d+)', name: '/jobs/:id', component: jobs, meta: { permission: 'showJobs' } },
  // the server log : a observability page, under /observability as the others
  {
    path: '/observability/server-log',
    name: '/observability/server-log',
    component: logs,
    meta: { permission: 'showLogs' },
  },
  { path: '/schema', name: '/schema', component: schema },
  { path: '/error', name: '/error', component: error },
  { path: '/api-docs', name: '/api-docs', component: apidocs },
  { path: '/:pathMatch(.*)*', name: '/unknown', component: unknown },

  // admin routes
  {
    path: '/settings/credentials',
    name: '/settings/credentials',
    component: credentials,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/credentials/:id(\\d+)/:tab?',
    name: '/settings/credentials/:id',
    component: credential,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  { path: '/settings/sso', name: '/settings/sso', component: sso, meta: { permission: 'showSettings' } },
  // an SSO provider's page : its Details, Sign-in and Groups tabs
  {
    path: '/settings/sso/:id(\\d+)/:tab?',
    name: '/settings/sso/:id',
    component: ssoProvider,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/groups',
    name: '/settings/groups',
    component: groups,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // the approval delegations : a list, each edited in its dialog (no page of its own)
  {
    path: '/settings/delegations',
    name: '/settings/delegations',
    component: delegationsPage,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // a group's page : its Details and Users tabs
  {
    path: '/settings/groups/:id(\\d+)/:tab?',
    name: '/settings/groups/:id',
    component: group,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // an LDAP or SSO group's page : its source and its name (url-encoded)
  {
    path: '/settings/groups/:type(ldap|azuread|oidc)/:name/:tab?',
    name: '/settings/groups/:type/:name',
    component: directoryGroup,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // the LDAP directories, each with its page (its tabs in the address)
  { path: '/settings/ldap', name: '/settings/ldap', component: ldap, meta: { permission: 'showSettings' } },
  {
    path: '/settings/ldap/:id(\\d+)/:tab?',
    name: '/settings/ldap/:id',
    component: ldapDirectory,
    meta: { permission: 'showSettings' },
  },
  // the disclaimers, one users accept once ; and a disclaimer's page : its Details and Acceptances
  {
    path: '/settings/disclaimer',
    name: '/settings/disclaimer',
    component: disclaimerPage,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  {
    path: '/settings/disclaimer/:id(\\d+)/:tab?',
    name: '/settings/disclaimer/:id',
    component: disclaimerVersion,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  {
    path: '/settings/chat/:tab?',
    name: '/settings/chat',
    component: chatSettings,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/mcp/:tab?',
    name: '/settings/mcp',
    component: mcpSettings,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // Settings > Connections > Syslog : the syslog servers, and a server's own page. The admin
  // settings only : a server receives the whole server log and every audit entry
  {
    path: '/settings/syslog',
    name: '/settings/syslog',
    component: syslogServers,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/syslog/:id(\\d+)/:tab?',
    name: '/settings/syslog/:id',
    component: syslogServer,
    meta: { permission: 'showSettings' },
  },
  // Settings > Connections > Tracing : the collectors each job's trace is sent to, and a collector's
  // own page (environment : the one of the OTEL_* variables). The admin settings only : a collector
  // receives what every job did
  {
    path: '/settings/tracing',
    name: '/settings/tracing',
    component: tracing,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/tracing/:id(\\d+|environment)/:tab?',
    name: '/settings/tracing/:id',
    component: traceCollector,
    meta: { permission: 'showSettings' },
  },
  // Settings > Connections > Notifications : the channels notifications go to (SMTP servers,
  // Slack, Teams, Telegram, webhooks), each its own page
  {
    path: '/settings/notifications',
    name: '/settings/notifications',
    component: notificationChannels,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/notifications/:id(\\d+)/:tab?',
    name: '/settings/notifications/:id',
    component: notificationChannel,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // Settings > Appearance > Branding : the app's name, the logo and the website icon, a tab each
  {
    path: '/settings/branding/:tab?',
    name: '/settings/branding',
    component: brandingPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  // Settings > Appearance : the theme and language by default
  {
    path: '/settings/defaults/:tab?',
    name: '/settings/defaults',
    component: defaultsPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  // Settings > Appearance : the header's links, the label beside the logo, the announcements
  {
    path: '/settings/links/:tab?',
    name: '/settings/links',
    component: linksPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  // the labels beside the logo, and a label's page
  {
    path: '/settings/labels',
    name: '/settings/labels',
    component: labelsPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  {
    path: '/settings/labels/:id(\\d+)/:tab?',
    name: '/settings/labels/:id',
    component: labelPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  {
    path: '/settings/announcements',
    name: '/settings/announcements',
    component: announcementsPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  // an announcement's page : its message, type, start, end and switch
  {
    path: '/settings/announcements/:id(\\d+)/:tab?',
    name: '/settings/announcements/:id',
    component: announcementPage,
    meta: { permission: ['showSettings', 'showAppearanceSettings'] },
  },
  {
    path: '/settings/repositories',
    name: '/settings/repositories',
    component: repositories,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/repositories/:id(\\d+)/:tab?',
    name: '/settings/repositories/:id',
    component: repository,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/general/:tab?',
    name: '/settings/general',
    component: settings,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/jobs/:tab?',
    name: '/settings/jobs',
    component: jobSettings,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/security/:tab?',
    name: '/settings/security',
    component: security,
    meta: { permission: 'showSettings' },
  },
  {
    path: '/settings/roles',
    name: '/settings/roles',
    component: roles,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // a role's page : its Details, Users and Groups tabs
  {
    path: '/settings/roles/:name/:tab?',
    name: '/settings/roles/:name',
    component: role,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  {
    path: '/settings/ssh/:tab?',
    name: '/settings/ssh',
    component: ssh,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/users',
    name: '/settings/users',
    component: users,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // a user's page : its Details and Groups tabs
  {
    path: '/settings/users/:id(\\d+)/:tab?',
    name: '/settings/users/:id',
    component: user,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // an LDAP or SSO user's page : its source and its username (url-encoded)
  {
    path: '/settings/users/:type(ldap|azuread|oidc)/:name/:tab?',
    name: '/settings/users/:type/:name',
    component: directoryUser,
    meta: { permission: ['showSettings', 'showAccessSettings'] },
  },
  // the backups ; and a backup's page, its folder the 14 digits of its timestamp
  // (20261019212310)
  {
    path: '/settings/backups',
    name: '/settings/backups',
    component: backups,
    meta: { permission: 'allowBackupOps' },
  },
  {
    path: '/settings/backups/:folder(\\d{14})/:tab?',
    name: '/settings/backups/:folder',
    component: backupPage,
    meta: { permission: 'allowBackupOps' },
  },
  // the observability's overview : its api is behind checkObservabilityMiddleware
  // (showSettings or showObservability), so the guard matches : any of the two
  {
    path: '/observability/jobs/:tab?',
    name: '/observability/jobs',
    component: todayJobs,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/summary',
    name: '/observability/summary',
    component: summary,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/compute',
    name: '/observability/compute',
    component: compute,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/memory',
    name: '/observability/memory',
    component: memory,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/network',
    name: '/observability/network',
    component: network,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/storage',
    name: '/observability/storage',
    component: storage,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/topology',
    name: '/observability/topology',
    component: topology,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/form-runs',
    name: '/observability/form-runs',
    component: statistics,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/host-changes',
    name: '/observability/host-changes',
    component: hostChanges,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/host-failures',
    name: '/observability/host-failures',
    component: hostFailures,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/approvals',
    name: '/observability/approvals',
    component: approvals,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/notifications',
    name: '/observability/notifications',
    component: deliveries,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/repositories',
    name: '/observability/repositories',
    component: repositoryHistory,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  // GET /api/v2/health is mounted behind checkObservabilityMiddleware, so the guard
  // matches the permission the endpoint actually requires. The endpoint keeps the
  // 'health' name (it is the conventional one for a monitor to poll); the PAGE is
  // called Status because it states facts as well as verdicts.
  {
    path: '/observability/status/:tab?',
    name: '/observability/status',
    component: status,
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  // whether they keep up : one page, of the runners or of the builders
  {
    path: '/observability/runners',
    name: '/observability/runners',
    component: capacity,
    props: { kind: 'runners' },
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  {
    path: '/observability/builders',
    name: '/observability/builders',
    component: capacity,
    props: { kind: 'builders' },
    meta: { permission: ['showSettings', 'showObservability'] },
  },
  // /api/v2/secretstore is behind checkSettingsMiddleware, so the guard matches
  {
    path: '/settings/secret-stores',
    name: '/settings/secret-stores',
    component: secretStores,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/secret-stores/:id(\\d+)/:tab?',
    name: '/settings/secret-stores/:id',
    component: secretStore,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // /api/v2/registry is behind checkConnectionsMiddleware (showSettings or showConnectionsSettings),
  // as the credentials each registry names : the list and a registry's page accept any of the two
  {
    path: '/settings/registries',
    name: '/settings/registries',
    component: registries,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/registries/:id(\\d+)/:tab?',
    name: '/settings/registries/:id',
    component: registry,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // /api/v2/database is behind checkConnectionsMiddleware (showSettings or showConnectionsSettings),
  // as the credentials each database names : the list and a database's page accept any of the two
  {
    path: '/settings/databases',
    name: '/settings/databases',
    component: databases,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/databases/:id(\\d+)/:tab?',
    name: '/settings/databases/:id',
    component: database,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // /api/v2/runner is behind checkConnectionsMiddleware (showSettings or showConnectionsSettings),
  // so the list and a runner's own page both accept any of the two
  {
    path: '/settings/runners',
    name: '/settings/runners',
    component: runners,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/builders',
    name: '/settings/builders',
    component: builders,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/builders/:id(\\d+)/:tab?',
    name: '/settings/builders/:id',
    component: builder,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  {
    path: '/settings/runners/:id(\\d+)/:tab?',
    name: '/settings/runners/:id',
    component: runner,
    meta: { permission: ['showSettings', 'showConnectionsSettings'] },
  },
  // GET /api/v2/audit is mounted behind checkAuditMiddleware (showSettings or showAuditLog), so the
  // guard matches : any of the two
  {
    path: '/observability/audit-log',
    name: '/observability/audit-log',
    component: audit,
    meta: { permission: ['showSettings', 'showAuditLog'] },
  },
];

const router = createRouter({
  history: createWebHistory(`${BaseUrl}/`), // honor the subpath the app is hosted under
  routes,
});

// the one guard : a route's role option (meta.permission), from the signed-in user's token -
// without it, home. The server checks the same option on the api, this only spares the user a
// page whose every request would be refused.
export async function permissionGuard(to) {
  const permission = to.meta?.permission;
  if (!permission) return true;
  // back from a single sign-on provider : the user's options are known once the handoff is
  // swapped (lib/ssoReturn.js) - without the wait the login page would flash on the way back
  await ssoSettled();
  // nobody signed in : to the login page, which comes back here after the sign-in (a link to a
  // job or a schedule opened signed out) ; home would lose the link
  if (!TokenStorage.isAuthenticated()) return { name: '/login', query: { from: to.fullPath } };
  return hasPermission(TokenStorage.getPayload()?.user?.options, permission) ? true : { name: '/' };
}
router.beforeEach(permissionGuard);
// the one read of /api/v2/app/config a route check may wait for, shared by the checks of one load
let appConfigRead = null;

/**
 * Whether a part of the app is switched off for the instance, read from the server first when the
 * app has not read it yet (a fresh tab opened on /designer).
 *
 * Here rather than in the app store : an axios import there closes a chunk loop
 * (app -> vendor -> ace -> app) and the page stays blank.
 *
 * Args:
 *   part (string): its switch, in the config and in the store (designerEnabled, observabilityEnabled).
 *
 * Returns:
 *   Promise<boolean>: true when switched off.
 */
async function switchedOffNow(part) {
  if (!getActivePinia()) return false;
  const store = useAppStore();
  if (!store.appConfigLoaded) {
    appConfigRead =
      appConfigRead ||
      axios
        .get('/api/v2/app/config')
        .then((res) => {
          store.observabilityEnabled = res.data?.observabilityEnabled !== false;
          store.designerEnabled = res.data?.designerEnabled !== false;
          store.appConfigLoaded = true;
        })
        .catch(() => {});
    await appConfigRead;
  }
  return store[part] === false;
}

/**
 * Whether an address names a tab its page does not have : of a settings page in tabs
 * (/settings/jobs/folders), the Status page or the jobs of a period. A tab that moved to another page
 * is not found at its old address, as a page is. A record's page knows its own tabs only.
 *
 * Args:
 *   to (object): the route asked for.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function unknownTab(to) {
  const tab = to.params?.tab;
  if (!tab) return false;
  // a word after /profile that is none of its views
  if (to.name === '/profile') return !to.params.view;
  if (to.name === '/observability/jobs') return !TODAY_TABS.some((x) => x.key === tab);
  if (to.name === '/observability/status') return !settingsTabExists('status', tab);
  const page = /^\/settings\/([a-z-]+)$/.exec(String(to.name))?.[1];
  return !!page && !settingsTabExists(page, tab);
}

/**
 * Whether an address leads nowhere : a part switched off for the instance (the observability
 * pages but its logs, the designer), or a section the designer does not have (/designer/roles : it went to
 * Settings), or a tab its section or its page does not have (/designer/roles/visual, unknownTab).
 *
 * Args:
 *   to (object): the route asked for.
 *
 * Returns:
 *   Promise<boolean>: true when it does.
 */
async function leadsNowhere(to) {
  if (unknownTab(to)) return true;
  // (asked for a log too : its title says what the header does)
  if (isObservability(to.path)) return (await switchedOffNow('observabilityEnabled')) && !isLogPage(to.path);
  if (to.meta?.permission !== 'showDesigner') return false;
  return !designerAddressExists(to.params) || (await switchedOffNow('designerEnabled'));
}
// such an address, for everyone : the page not found as any address that does not exist (the
// address kept), the switch read from the server first when this tab has not read it yet (a link
// or a bookmark straight to /designer)
router.beforeEach(async (to) => {
  if (to.name === '/unknown' || !(await leadsNowhere(to))) return true;
  return {
    name: '/unknown',
    params: { pathMatch: to.path.replace(/^\//, '').split('/') },
    query: to.query,
    hash: to.hash,
    replace: true,
  };
});

export default router;
