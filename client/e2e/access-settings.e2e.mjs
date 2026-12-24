// Settings > Access on its own (showAccessSettings) : what its user sees. The lists are this file's
// own, one user and one group locked as the server marks those with more rights than theirs.
import { test, expect, signInWith } from './fixtures.mjs';

const GROUPS = [
  { id: 901, name: 'e2e-staff', description: '', source: 'local', user_count: 1, role_count: 1 },
  { id: 902, name: 'e2e-managers', description: '', source: 'local', user_count: 1, role_count: 1, locked: true },
  { id: 903, name: 'e2e-guests', description: '', source: 'local', user_count: 0, role_count: 0 },
];
const user = (id, username, group, more = {}) => ({
  id,
  username,
  description: '',
  email: '',
  password: '********',
  source: 'local',
  group_id: group,
  group_ids: [group],
  role_count: 1,
  blocked: 0,
  last_login: null,
  ...more,
});
const USERS = [user(801, 'e2e-plain', 901), user(802, 'e2e-manager', 902, { locked: true })];
const ROLES =
  'roles:\n  - name: admin\n    groups: [local/admins]\n  - name: e2e-role\n    groups: [local/e2e-staff]\n';

test.beforeEach(async ({ page }) => {
  await signInWith(page, { showAccessSettings: true });
  const lists = { user: USERS, group: GROUPS };
  for (const [name, rows] of Object.entries(lists)) {
    await page.route(new RegExp(`/api/v2/${name}/?(\\d+)?(\\?.*)?$`), (route) => {
      const id = new URL(route.request().url()).pathname.match(/\/(\d+)$/)?.[1];
      return route.fulfill({ json: id ? rows.find((r) => r.id === Number(id)) : { records: rows } });
    });
  }
  await page.route('**/api/v2/settings/config', (route) =>
    route.fulfill({ json: { config_yaml: ROLES, forms_yaml: ROLES, baseHash: null, templated: false } }),
  );
});

test('the menu : its own pages, neither LDAP nor SSO, nor the rest of the settings', async ({ page }) => {
  await page.locator('.af-nav-primary').getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/disclaimer/);
  await expect(page.locator('.af-sidebar a.nav-link')).toHaveText([
    /Disclaimer/,
    /Users/,
    /Groups/,
    /Roles/,
    /Delegations/,
  ]);
  await page.goto('/settings/ldap');
  await expect(page).toHaveURL(/\/forms/);
});

test('a user with no more rights is changed, one with more is only seen', async ({ page }) => {
  await page.goto('/settings/users/801');
  // its username stays the one it was made with, the rest is edited
  await expect(page.locator('.af-user-details input').first()).toBeDisabled();
  await expect(page.locator('.af-user-details input').nth(1)).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Change password' })).toBeEnabled();
  // the groups to add : not the one that gives more
  await page.goto('/settings/users/801/groups');
  await page.getByRole('button', { name: 'Add group' }).click();
  await expect(page.locator('.modal:visible option')).toHaveText(['e2e-guests']);

  await page.goto('/settings/users/802');
  await expect(page.locator('.af-user-details')).toContainText('more rights than you do');
  for (const input of await page.locator('.af-user-details input').all()) await expect(input).toBeDisabled();
  for (const name of ['Change password', 'Delete', 'Save']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  }
});

test('in the list, the menu of one with more rights only opens it', async ({ page }) => {
  await page.goto('/settings/users');
  const row = page.locator('tr', { hasText: 'e2e-manager' });
  await row.locator('.bs-dt-row-menu').click();
  const items = page.locator('.dropdown-menu.show .dropdown-item');
  await expect(items.filter({ hasText: 'Edit' })).not.toHaveClass(/disabled/);
  for (const name of ['Change password', 'Block sign-in', 'Delete']) {
    await expect(items.filter({ hasText: name })).toHaveClass(/disabled/);
  }
});

test('the groups and the roles : one that gives more, and every role, read only', async ({ page }) => {
  await page.goto('/settings/groups/902');
  await expect(page.locator('.af-group-details')).toContainText('more rights than you do');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.goto('/settings/roles');
  await expect(page.getByRole('button', { name: 'Add role' })).toBeDisabled();
  await page.goto('/settings/roles/e2e-role');
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  for (const box of await page.locator('main input[type=checkbox]').all()) await expect(box).toBeDisabled();
});
