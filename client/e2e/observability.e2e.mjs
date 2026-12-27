// The Observability menu : who sees it, and what of it. The user is this file's own (signInWith), the
// topology too, served in place of the instance's.
import { test, expect, signInWith } from './fixtures.mjs';

const header = (page) => page.locator('.af-nav-primary');
const menu = (page) => page.locator('.af-sidebar .nav-link');

test('the observability alone : its overview, no log, no setting', async ({ page }) => {
  await signInWith(page, { showObservability: true });
  await expect(header(page).getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0);
  await header(page).getByRole('link', { name: 'Observability', exact: true }).click();
  await expect(page).toHaveURL(/\/observability\/summary$/);
  await expect(menu(page)).toHaveText([
    ...[/Summary/, /Jobs/, /Topology/, /Status/],
    ...[/Form runs/, /Host changes/, /Host failures/, /Notifications/],
    ...[/Compute/, /Memory/, /Network/, /Storage/],
    ...[/Runners/, /Builders/],
  ]);
  // a page of the settings, a log : not for them
  for (const address of ['/settings/general', '/observability/server-log']) {
    await page.goto(address);
    await expect(page).toHaveURL(/\/forms/);
  }
});

test("a runner's dialog offers no test and no page to who may not open it", async ({ page }) => {
  const topology = {
    controllers: [{ id: 'controller-a-8000', role: 'controller', version: '7.13.0', isWorker: false, self: true }],
    runners: [
      {
        id: 2,
        name: 'awx-prod',
        kind: 'awx',
        isDefault: false,
        mode: null,
        state: 'down',
        connection: 'down',
        reason: 'AWX is unreachable',
        node: null,
        version: null,
        older: false,
        running: 0,
        maxJobs: null,
        lastSeen: null,
        enabled: true,
        managed: false,
      },
    ],
    builders: [],
  };
  await signInWith(page, { showObservability: true });
  await page.route('**/api/v2/system/topology*', (route) => route.fulfill({ json: topology }));
  await page.goto('/observability/topology');
  await page.locator('.af-topology-card', { hasText: 'awx-prod' }).click();
  const dialog = page.locator('.modal:visible');
  await expect(dialog).toContainText('AWX is unreachable');
  await expect(dialog.getByLabel('Enabled')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Test connection' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Open runner' })).toHaveCount(0);
});

test('a log alone : the menu leads to it, the only entry', async ({ page }) => {
  await signInWith(page, { showLogs: true });
  await header(page).getByRole('link', { name: 'Observability', exact: true }).click();
  await expect(page).toHaveURL(/\/observability\/server-log/);
  await expect(menu(page)).toHaveText([/Server log/]);
});

test('none of it : no link in the header, and its pages lead home', async ({ page }) => {
  await signInWith(page, {});
  await expect(header(page).getByRole('link', { name: 'Forms', exact: true })).toBeVisible();
  await expect(header(page).getByRole('link', { name: 'Observability', exact: true })).toHaveCount(0);
  await page.goto('/observability/summary');
  await expect(page).toHaveURL(/\/forms/);
});
