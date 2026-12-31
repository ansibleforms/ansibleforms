// Who may see a page is declared once : the route's `meta.permission` (router/index.js). The
// router's one guard checks it, and the left menus and the header search read it from the route
// a link resolves to (lib/routePermission.js). This used to be restated in three places, and
// shipped wrong twice : a link shown to a user the route then bounced, or a page reachable by
// url that the menu hid.
import { describe, it, expect, vi } from 'vitest';
import TokenStorage from '@/lib/TokenStorage';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import router, { permissionGuard } from '@/router';
import { routePermission, mayOpen } from '@/lib/routePermission';
import {
  settingsMenu,
  observabilityMenu,
  settingsSection,
  SETTINGS_HOME,
  OBSERVABILITY_HOME,
} from '@/lib/settingsMenu';
import { sectionOf } from '@/lib/sections';
import { searchPages } from '@/config/searchPages';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
// the settings' and the observability's entries are in lib/settingsMenu.js, which AppSidebar filters
const menus = read('src/lib/settingsMenu.js') + read('src/components/AppJobsSidebar.vue');
const links = [...menus.matchAll(/link:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);

describe('the routes declare who may see a page', () => {
  it('the menus were read, so these assertions are not vacuous', () => {
    expect(links.length).toBeGreaterThan(15);
    expect(links).toContain('/jobs/scheduled');
  });

  it('every menu link points at a route that exists', () => {
    const missing = links.filter((link) => router.resolve(link).matched.length === 0);
    expect(missing).toEqual([]);
  });

  it('no menu item restates a permission : it comes from the route', () => {
    expect(menus).not.toMatch(/permission:\s*'/);
  });

  it('each page has the role option its api needs', () => {
    expect(routePermission('/settings/ldap')).toBe('showSettings');
    expect(routePermission('/settings/users')).toEqual(['showSettings', 'showAccessSettings']);
    expect(routePermission('/settings/backups')).toBe('allowBackupOps');
    expect(routePermission('/observability/server-log')).toBe('showLogs');
    expect(routePermission('/jobs/scheduled')).toBe('allowScheduledJobs');
    expect(routePermission('/jobs/stored')).toBe('allowStoredJobs');
    expect(routePermission('/designer')).toBe('showDesigner');
    expect(routePermission('/jobs')).toBe('showJobs');
    expect(routePermission('/profile')).toBe(null);
  });

  it('a link shows to a user with its option only', () => {
    expect(mayOpen('/settings/users', { showSettings: true })).toBe(true);
    expect(mayOpen('/settings/users', { showJobs: true })).toBe(false);
    // Settings > Access on its own : all of it but LDAP and SSO, whose settings say who signs in,
    // and Credentials, open to who sets the connections (they name them)
    const access = settingsMenu((k) => k).find((x) => x.items.some((i) => i.link === '/settings/users'));
    const opened = settingsMenu((k) => k)
      .flatMap((x) => x.items.map((i) => i.link))
      .filter((link) => mayOpen(link, { showAccessSettings: true }));
    expect(opened).toEqual(
      access.items
        .map((i) => i.link)
        .filter((l) => !['/settings/ldap', '/settings/sso', '/settings/credentials'].includes(l)),
    );
    // between the disclaimer and the users
    expect(access.items.slice(0, 3).map((i) => i.link)).toEqual([
      '/settings/disclaimer',
      '/settings/credentials',
      '/settings/users',
    ]);
    expect(mayOpen('/settings/credentials', { showConnectionsSettings: true })).toBe(true);
    expect(mayOpen('/settings/backups', { showSettings: true })).toBe(false);
    expect(mayOpen('/profile', {})).toBe(true);
  });
});

describe('the observability and the settings', () => {
  const t = (k) => k;
  const linksOf = (menu) => menu.flatMap((x) => x.items.map((i) => i.link));

  it('each menu holds its own pages only, its first one where the header leads', () => {
    expect(linksOf(observabilityMenu(t)).every((l) => l.startsWith('/observability/'))).toBe(true);
    expect(linksOf(settingsMenu(t)).every((l) => l.startsWith('/settings/'))).toBe(true);
    expect(linksOf(observabilityMenu(t))[0]).toBe(OBSERVABILITY_HOME);
    expect(linksOf(settingsMenu(t))[0]).toBe(SETTINGS_HOME);
  });

  it('a page has its own menu, its section and its part of the menu in its title', () => {
    expect(sectionOf('/observability/jobs/failed', t)).toMatchObject({
      title: 'nav.observability',
      to: OBSERVABILITY_HOME,
    });
    expect(settingsSection('/observability/jobs/failed', t)).toEqual({ title: 'sidebar.sections.overview' });
    expect(settingsSection('/observability/server-log', t)).toEqual({ title: 'sidebar.sections.logs' });
    expect(sectionOf('/settings/general', t)).toMatchObject({ title: 'nav.settings', to: SETTINGS_HOME });
    expect(settingsSection('/settings/general', t)).toEqual({ title: 'sidebar.sections.system' });
  });

  it('the header search finds each page under its own section, for who may open it', () => {
    const found = (options) => searchPages(t, options).filter((p) => p.section === 'nav.observability');
    expect(found({ showSettings: true, showLogs: true }).map((p) => p.link)).toEqual(linksOf(observabilityMenu(t)));
    expect(found({ showLogs: true }).map((p) => p.link)).toEqual(['/observability/server-log']);
    // the observability on its own : all but its logs
    expect(found({ showObservability: true }).map((p) => p.link)).toEqual(linksOf(observabilityMenu(t).slice(0, -1)));
    expect(searchPages(t, { showLogs: true }).some((p) => p.link.startsWith('/settings/'))).toBe(false);
  });
});

describe('the guard', () => {
  // the signed-in user's role options, as the guard reads them from the token
  const as = (options) => {
    vi.spyOn(TokenStorage, 'isAuthenticated').mockReturnValue(true);
    vi.spyOn(TokenStorage, 'getPayload').mockReturnValue({ user: { username: 'u', options } });
  };

  it('a page needing an option the user lacks : home ; with it : the page', async () => {
    const designer = router.resolve('/designer');
    as({ showJobs: true });
    expect(await permissionGuard(designer)).toEqual({ name: '/' });
    as({ showDesigner: true });
    expect(await permissionGuard(designer)).toBe(true);
  });

  it('a page needing an option, opened signed out : the login page, which comes back to it', async () => {
    vi.spyOn(TokenStorage, 'isAuthenticated').mockReturnValue(false);
    const job = router.resolve('/jobs/141');
    expect(await permissionGuard(job)).toEqual({ name: '/login', query: { from: '/jobs/141' } });
  });

  it('a page needing nothing opens for anybody', async () => {
    as({});
    expect(await permissionGuard(router.resolve('/profile'))).toBe(true);
  });
});
