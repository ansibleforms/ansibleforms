// The menu of a table's column, by a click on its header : its order and its filter.
import { test, expect, signIn } from './fixtures.mjs';

const at = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
const head = (page, name) => page.locator('th.af-col-head', { hasText: name }).first();
const menu = (page) => page.locator('.af-col-menu');

test('the jobs : values, numbers and days', async ({ page }) => {
  await signIn(page);
  const job = (id, form, status, days, seconds) => ({
    id,
    form,
    status,
    user: 'admin',
    user_type: 'local',
    job_type: 'ansible',
    start: at(days),
    end: new Date(Date.parse(at(days)) + seconds * 1000).toISOString(),
  });
  const records = [
    job(3, 'Deploy', 'failed', 0, 30),
    job(2, 'Backup', 'success', 5, 600),
    job(1, 'Deploy', 'success', 9, 90),
  ];
  await page.route(/\/api\/v2\/job(\?.*)?$/, (route) => route.fulfill({ json: { records } }));
  await page.goto('/jobs');
  const ids = page.locator('table.af-table tbody tr td:nth-child(2)');
  await expect(ids).toHaveText(['3', '2', '1']);

  // the form : unticked, its rows go, and the header says it filters
  await head(page, 'Form').click();
  await expect(menu(page).locator('.af-col-value')).toHaveText(['Select all', 'Backup', 'Deploy']);
  await menu(page).getByLabel('Deploy').uncheck();
  await expect(ids).toHaveText(['2']);
  await expect(head(page, 'Form').locator('svg[data-icon="filter"]')).toBeVisible();
  await menu(page).getByRole('button', { name: 'Clear filter' }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(ids).toHaveText(['3', '2', '1']);

  // the status : in the words of its pill
  await head(page, 'Status').click();
  await expect(menu(page).locator('.af-col-value')).toHaveText(['Select all', 'Failed', 'Succeeded']);
  await expect(menu(page).locator('.af-pill')).toHaveClass([/af-pill-red/, /af-pill-green/]);
  // whole on the screen, its own header under it
  const box = await menu(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  expect(box.y).toBeGreaterThan((await head(page, 'Status').boundingBox()).y);
  await head(page, 'Status').click();
  await expect(menu(page)).toHaveCount(0);

  // the duration, in minutes ; a click elsewhere closes the menu and keeps the filter
  await head(page, 'Duration').click();
  await menu(page).getByPlaceholder('From (min)').fill('1');
  await menu(page).getByPlaceholder('To (min)').fill('5');
  await expect(ids).toHaveText(['1']);
  await page.locator('.af-table-count').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(ids).toHaveText(['1']);
  await head(page, 'Duration').click();
  await menu(page).getByRole('button', { name: 'Clear filter' }).click();

  // its order, one way then the other
  await head(page, 'Id').click();
  await menu(page).getByRole('button', { name: 'Smallest first' }).click();
  await expect(ids).toHaveText(['1', '2', '3']);

  // the days : one picked in the calendar, the menu staying open
  await head(page, 'Start').click();
  await menu(page).getByPlaceholder('From').click();
  await page.locator('.dp--today').click();
  await expect(ids).toHaveText(['3']);
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
});

test('a settings list and the audit log', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/roles');
  const rows = page.locator('table.af-table tbody tr');
  await expect(rows.filter({ hasText: 'admin' }).first()).toBeVisible();
  await head(page, 'Name').click();
  await menu(page).getByPlaceholder('Search').fill('adm');
  await expect(rows).toHaveCount(await rows.filter({ hasText: /adm/i }).count());
  await page.keyboard.press('Escape');

  // the audit log : the server filters, and the dropdown on the title line follows
  await page.goto('/observability/audit-log');
  await head(page, 'Outcome').click();
  const read = page.waitForRequest(/\/api\/v2\/audit\?.*outcome=success/);
  await menu(page).getByLabel('Success').click();
  await read;
  await expect(menu(page)).toHaveCount(0);
  await expect(head(page, 'Outcome').locator('svg[data-icon="filter"]')).toBeVisible();
  const sorted = page.waitForRequest(/\/api\/v2\/audit\?.*sort=time&dir=asc/);
  await head(page, 'Time').click();
  await menu(page).getByRole('button', { name: 'Oldest first' }).click();
  await sorted;
});
