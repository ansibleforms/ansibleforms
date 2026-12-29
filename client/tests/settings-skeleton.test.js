// The settings pages while they load (lib/pageSkeleton.js) : their tabs as many and as wide as the
// real ones, the search and Save (or Refresh) on the title line, the fields with their help lines,
// and the Labels and Builders pages as the lists they are.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pageSkeleton, SETTINGS_FIELDS } from '@/lib/pageSkeleton';
import { settingsTabs } from '@/config/settingsTabs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');
const i18n = { t: (k) => k, locale: 'en' };
const look = (address) => pageSkeleton(address, i18n, {});

describe('the settings pages placeholders', () => {
  it('draw the tabs of each page with their real icons and labels', () => {
    const general = look('/settings/general');
    expect(general.tabs).toBe(7);
    expect(general.tabItems).toEqual(settingsTabs('general', i18n.t));
    expect(general.tabItems[0]).toMatchObject({ key: 'server', icon: 'server' });
    expect(look('/settings/jobs').tabItems).toEqual(settingsTabs('jobs', i18n.t));
    expect(look('/settings/jobs').tabs).toBe(5);
    expect(look('/settings/security').tabItems).toEqual(settingsTabs('security', i18n.t));
    expect(look('/settings/security').tabs).toBe(6);
    expect(look('/settings/defaults').tabs).toBe(4);
    expect(look('/settings/branding').tabs).toBe(3);
  });

  it('draw the search and Save, Refresh on the Status page, Save alone on Branding', () => {
    expect(look('/settings/general').buttons).toEqual(['search', 'save']);
    expect(look('/settings/jobs').buttons).toEqual(['search', 'save']);
    expect(look('/settings/security').buttons).toEqual(['search', 'save']);
    expect(look('/observability/status').buttons).toEqual(['search', 'refreshStatus']);
    expect(look('/settings/branding').buttons).toEqual(['save']);
  });

  it('draw the fields with their help lines', () => {
    expect(look('/settings/general').parts).toEqual([SETTINGS_FIELDS]);
    expect(SETTINGS_FIELDS).toMatchObject({ shape: 'form', help: true });
  });

  it('draw Labels and Builders as lists', () => {
    expect(look('/settings/labels').parts[0].shape).toBe('table');
    expect(look('/settings/labels').buttons).toContainEqual({
      add: { label: 'settings.labels.label', titleKey: 'labels' },
    });
    expect(look('/settings/builders').parts[0].shape).toBe('table');
  });

  it('are the same on the General and Security pages while they read their settings', () => {
    const page = read('components/AppEnvSettings.vue');
    expect(page).toMatch(/<AppSkeleton shape="tabs" :tabs="settingsTabs\(page, t\)" \/>/);
    expect(page).toMatch(/shape="form" :count="SETTINGS_FIELDS.count" help/);
  });
});

describe('the settings pages tabs', () => {
  it('come from the one list, on every page in tabs', () => {
    for (const page of ['chat', 'branding', 'links', 'ssh', 'defaults', 'mcp', 'status']) {
      expect(read(`pages/admin/${page}.vue`)).toMatch(new RegExp(`settingsTabs\\('${page}', t`));
    }
    expect(read('components/AppEnvSettings.vue')).toMatch(/settingsTab\(props.page, g.key\)/);
  });

  it('sort the defaults page tabs after the first, in the user language', () => {
    const t = (k) =>
      ({ 'profilePage.tabLayout': 'Layout', 'profilePage.tabDateTime': 'Date', 'profilePage.tabLanguage': 'Language' })[
        k
      ] || k;
    expect(settingsTabs('defaults', t, { value: 'en' }).map((x) => x.key)).toEqual([
      'theme',
      'datetime',
      'language',
      'appearance',
    ]);
  });
});
