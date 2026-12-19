// The profile's views on the start-up screen (lib/pageSkeleton.js, lib/profileContent.js) : each as
// its page draws it - the account's tabs and rows, Preferences' tabs and fields, Change password's
// fields, the permissions' tabs and table, the API tokens' table - with the page's own tabs.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pageSkeleton } from '@/lib/pageSkeleton';
import { listColumns } from '@/lib/listSkeleton';
import { preferenceTabs, permissionGroups, PASSWORD_FIELDS, accountTabs } from '@/lib/profileContent';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');
const t = (key) => key;
const i18n = { t, te: () => false, locale: 'en' };
const options = { showJobs: true, showSettings: true, allowApiTokens: true };

beforeEach(() => sessionStorage.clear());

describe('the profile placeholders', () => {
  it("draw the account with its tabs and the open tab's table, its header and rows", () => {
    const look = pageSkeleton('/profile/account', i18n, options);
    expect(look.bare).toBeFalsy();
    expect(look.tabItems.map((x) => x.key)).toEqual(['user', 'groups', 'roles']);
    expect(look.tabItems[look.tabActive].key).toBe('user');
    expect(look.parts[0].shape).toBe('table');
    expect(look.parts[0].count).toBe(1);
    expect(look.parts[0].tableColumns).toEqual(listColumns('account/user'));
    const groups = pageSkeleton('/profile/account/groups', i18n, options);
    expect(groups.tabItems[groups.tabActive].key).toBe('groups');
    expect(groups.crumbs.at(-1).title).toBe('profilePage.groups');
    expect(groups.parts[0].tableColumns).toEqual(listColumns('account/groups'));
    expect(listColumns('account/roles')).toBeTruthy();
  });

  it("draw the user's own record as a record page : its name, Details, its search and Save, its fields", () => {
    const look = pageSkeleton('/profile/account/user/jane%20doe', i18n, options);
    expect(look.frame).toBe('profile');
    expect(look.record).toBe(true);
    expect(look.crumbs.slice(-2).map((c) => c.title)).toEqual(['jane doe', 'settings.common.tabDetails']);
    expect(look.tabs).toBe(1);
    expect(look.buttons).toEqual(['search', 'save']);
    expect(look.parts[0]).toEqual({ shape: 'form', count: 5 });
  });

  it("open the user's own record from the User tab's row, at an address of its own", () => {
    expect(read('components/AppProfileAccount.vue')).toMatch(
      /\/profile\/account\/user\/\$\{encodeURIComponent\(row\.username\)\}/,
    );
    expect(read('router/index.js')).toMatch(/path: '\/profile\/account\/user\/:name\/:tab\?'/);
    // the email is changed only where the server allows it (a local account)
    const page = read('pages/profileAccountUser.vue');
    expect(page).toMatch(/:disabled="!canEditEmail"/);
    // who the user is first, then what it may change ; its groups and roles are the Account tabs'
    const order = [...page.matchAll(/v-show="fieldShown\('(\w+)'\)"/g)].map((m) => m[1]);
    expect(order).toEqual(['username', 'name', 'loginType', 'description', 'email']);
  });

  it('count the groups only once read, the roles at once', () => {
    expect(accountTabs(t).map((x) => x.count)).toEqual([undefined, undefined, undefined]);
    expect(accountTabs(t, { groups: 2, roles: 3 }).map((x) => x.count)).toEqual([undefined, 2, 3]);
    expect(read('pages/profile.vue')).toMatch(/accountTabs\(t, accountCounts\.value\)/);
  });

  it('draw Preferences with its tabs, the open one in the title, and its fields', () => {
    const look = pageSkeleton('/profile/preferences/datetime', i18n, options);
    expect(look.tabItems).toEqual(preferenceTabs(t, 'en', options));
    expect(look.tabItems[look.tabActive].key).toBe('datetime');
    expect(look.crumbs.at(-1).title).toBe('profilePage.tabDateTime');
    expect(look.parts[0].fields.map((f) => f.label)).toEqual([
      'profilePage.timezone',
      'profilePage.dateFormat',
      'profilePage.preview',
    ]);
  });

  it('draw the permissions with a tab a group and the open group rows, those with a note taller', () => {
    const look = pageSkeleton('/profile/permissions', i18n, options);
    const groups = permissionGroups(t, () => false, 'en', options);
    expect(look.tabItems.map((x) => x.key)).toEqual(groups.map((g) => g.name));
    expect(look.parts[0].count).toBe(groups[0].options.length);
    expect(look.parts[0].tableColumns.length).toBe(4);
    expect(Array.isArray(look.parts[0].tallRows)).toBe(true);
  });

  it('draw the API tokens table and the password fields', () => {
    expect(pageSkeleton('/profile/token', i18n, options).parts[0].tableColumns[0].kind).toBe('check');
    expect(PASSWORD_FIELDS).toHaveLength(3);
  });

  it('are what the page itself draws : its tabs and groups from the same helper', () => {
    expect(read('pages/profile.vue')).toMatch(/preferenceTabs\(t, locale\.value/);
    expect(read('pages/profile.vue')).toMatch(/groupPermissions\(t, te, locale\.value/);
  });
});
