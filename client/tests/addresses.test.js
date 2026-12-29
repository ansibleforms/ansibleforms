// Every link written in the app leads to a page and a tab there is, and an address the app no longer
// has (a page removed, a tab moved to another page) is not found : no redirect from it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import router, { unknownTab } from '@/router';
import { designerAddressExists } from '@/config/designerTabs';
import { settingsTabs } from '@/config/settingsTabs';
import { profileViews } from '@/config/profileViews';

const CLIENT = join(__dirname, '../src');
const SERVER = join(__dirname, '../../server/src');
const read = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((file) => /\.(vue|js)$/.test(file))
    .map((file) => [file, readFileSync(join(dir, file), 'utf8')]);

/**
 * Where an address leads, as the router's guard sees it (its page is not loaded here ; the browser's
 * own test opens some, e2e/addresses.e2e.mjs).
 *
 * Args:
 *   address (string): the address.
 *
 * Returns:
 *   string: its route's name, /unknown when it is not found.
 */
function landsOn(address) {
  const to = router.resolve(address);
  if (unknownTab(to)) return '/unknown';
  if (to.name === '/designer' && !designerAddressExists(to.params)) return '/unknown';
  return to.name;
}

describe('an address the app no longer has', () => {
  it.each([
    // a page that is gone
    '/settings/environment',
    // tabs that moved to another page, or have another name
    '/settings/jobs/folders',
    '/settings/jobs/runs',
    '/settings/jobs/launches',
    '/settings/jobs/retention',
    '/settings/general/jobs',
    '/settings/general/uploads',
    '/settings/security/sessions',
    '/settings/security/web',
    // pages that have no tabs any more
    '/settings/sso/providers',
    '/settings/disclaimer/versions',
    '/settings/backups/list',
    '/observability/audit-log/log',
    '/observability/server-log/log',
    '/observability/status/environment',
    '/observability/jobs/other',
    '/profile/settings',
  ])('%s is not found', (address) => {
    expect(landsOn(address)).toBe('/unknown');
  });
});

describe('the addresses of today', () => {
  it('each tab of the settings pages', () => {
    for (const page of ['general', 'jobs', 'security', 'defaults', 'branding', 'links', 'ssh', 'chat', 'mcp']) {
      const tabs = settingsTabs(page, (key) => key);
      expect(tabs.length, page).toBeGreaterThan(1);
      for (const tab of tabs) expect(landsOn(`/settings/${page}/${tab.key}`)).toBe(`/settings/${page}`);
    }
  });

  it('each view of the profile', () => {
    for (const view of profileViews((key) => key)) expect(landsOn(`/profile/${view.name}`)).toBe('/profile');
  });

  it('only the start of the app, the forms and the jobs lead on to their list', () => {
    const source = readFileSync(join(CLIENT, 'router/index.js'), 'utf8');
    const leading = [...source.matchAll(/path: '([^']+)',(?:\s*name: '[^']+',)?\s*redirect:/g)].map((m) => m[1]);
    expect(leading).toEqual(['/', '/forms', '/jobs']);
    expect(source.match(/redirect:/g)).toHaveLength(3);
  });

  it('every link written in the app', () => {
    const wrong = [];
    for (const [file, text] of read(CLIENT)) {
      if (file.endsWith('router/index.js')) continue;
      // whole addresses, or up to the first value in them
      for (const m of text.matchAll(
        /(['"`])(\/(?:settings|observability|profile|designer|jobs)(?:\/[a-z-]+)+)(\?[^'"`]*)?\1/g,
      )) {
        if (/axios|\/api\//.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
        if (landsOn(m[2]) === '/unknown') wrong.push(`${file} ${m[2]}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('the settings pages and tabs the server links to', () => {
    const text = read(SERVER)
      .map(([, source]) => source)
      .join('\n');
    const tabs = [...text.matchAll(/_TAB = '([a-z]+)\/([a-z-]+)'/g)].map((m) => [m[1], m[2]]);
    expect(tabs.length).toBeGreaterThan(1);
    for (const [page, tab] of tabs) expect(settingsTabs(page, (key) => key).map((x) => x.key)).toContain(tab);
  });
});
