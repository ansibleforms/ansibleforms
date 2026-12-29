// Observability > Connections > Repositories : the pulls and pushes of the repositories.
import { test, expect, signIn } from './fixtures.mjs';

const rows = (page) => page.locator('.card table:not(.visually-hidden table) tbody tr');
const figures = (page) => page.locator('.af-insight-figure');

test('a pull that fails is on the page, with who started it and why', async ({ page }) => {
  await signIn(page);
  const token = page.waitForRequest((r) => r.url().includes('/api/v2/') && !!r.headers().authorization);
  await page.goto('/observability/repositories');
  await expect(page.locator('.af-insight-figures')).toBeVisible();
  const headers = { authorization: (await token).headers().authorization };
  const name = `e2e-${Date.now()}`;
  const uri = 'https://ann:s3cret@127.0.0.1:1/nothing.git';
  const made = await page.request.post('/api/v2/repository', {
    headers,
    data: { name, uri, branch: 'main', use_for_forms: 0 },
  });
  expect(made.ok(), await made.text()).toBe(true);
  // the first pull is the server's own, once saved ; then one asked for
  const mine = rows(page).filter({ hasText: name });
  const refresh = () => page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(async () => {
    await refresh();
    await expect(mine).toHaveCount(1, { timeout: 1000 });
  }).toPass();
  await expect(mine).toContainText('Settings change');
  await page.request.post(`/api/v2/repository/${name}/clone`, { headers });
  await expect(async () => {
    await refresh();
    await expect(mine).toHaveCount(2, { timeout: 1000 });
  }).toPass();
  await expect(mine.first()).toContainText(/Clone\s*admin/);
  await expect(mine.first()).toContainText(/Failed.*unable to access/);
  await expect(page.locator('body')).not.toContainText('s3cret');
  await page.request.delete(`/api/v2/repository/${name}`, { headers });
});

test('the figures count all of them, a day and a row only theirs', async ({ page }) => {
  await signIn(page);
  const now = new Date().toISOString();
  const before = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const one = (id, more) => ({
    ...{ id, started_at: now, repository: 'forms', action: 'pull', source: 'schedule', user: null },
    ...{ duration_ms: 1200, status: 'success', error: null },
    ...more,
  });
  const today = [
    one(3, { action: 'push', source: 'user', user: 'ann', duration_ms: 2400 }),
    one(2, { status: 'failed', duration_ms: null, source: 'unknown', error: 'interrupted' }),
  ];
  const old = one(1, { started_at: before });
  await page.route('**/api/v2/system/repositories*', (route) => {
    // (the day picked is read by itself)
    const from = Date.parse(new URL(route.request().url()).searchParams.get('from'));
    const day = Date.now() - from < 24 * 60 * 60 * 1000;
    const totals = day
      ? { pulls: 1, pushes: 1, failed: 1, succeeded: 1, milliseconds: 2400 }
      : { pulls: 1500, pushes: 1, failed: 1, succeeded: 1500, milliseconds: 1500 * 1200 };
    const hours = [
      { at: before, pulled: 1499, pushed: 0, failed: 0 },
      { at: now, pulled: 0, pushed: 1, failed: 1 },
    ];
    const json = { from: before, since: before, hours, totals, more: !day, operations: day ? today : [...today, old] };
    return route.fulfill({ json });
  });
  await page.goto('/observability/repositories?period=kept');
  await expect(page.locator('h6')).toHaveText('Pulls and pushes: last 90 days');
  await expect(figures(page)).toHaveText(['1,500', '1', '1', '1.2 s']);
  await expect(page.getByText('Only the last 3 are shown.')).toBeVisible();
  await expect(rows(page).nth(0)).toContainText(/forms\s*Push\s*ann\s*2\.4 s\s*Succeeded/);
  await expect(rows(page).nth(1)).toContainText(/forms\s*Pull\s*–\s*–\s*Failed\s*Interrupted/);
  await expect(rows(page).nth(2)).toContainText(/forms\s*Pull\s*Schedule\s*1\.2 s\s*Succeeded/);
  // today
  await page.locator('.af-days-day').last().click();
  await expect(figures(page)).toHaveText(['1', '1', '1', '2.4 s']);
  await expect(rows(page)).toHaveCount(2);
  // its push
  await rows(page).first().getByText('forms').click();
  await expect(figures(page)).toHaveText(['0', '1', '0', '2.4 s']);
  await page.locator('h6').click();
  await expect(figures(page)).toHaveText(['1,500', '1', '1', '1.2 s']);
});
