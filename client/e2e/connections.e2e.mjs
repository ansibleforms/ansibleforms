// Observability > Connections : whether the runners and the builders keep up, each page its own, and their
// last days. They are this file's own, served to the page in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const one = (id, name, kind, more = {}) => ({
  id,
  name,
  description: null,
  kind,
  state: 'connected',
  maxJobs: 4,
  unlimited: false,
  running: 1,
  waiting: 0,
  full: false,
  ...more,
});

// an hour of a day some days ago, on the clock the pages show here (UTC)
const at = (daysAgo, hour) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, hour)).toISOString();
};
const kept = (daysAgo, hour, kind, runner, more = {}) => ({
  ...{ at: at(daysAgo, hour), kind, runner, minutes: 60, average: 1, highest: 2, highestAt: at(daysAgo, hour) },
  ...{ waiting: 0, waitingMinutes: 0, downMinutes: 0, maxJobs: 4 },
  ...{ succeeded: 0, failed: 0, aborted: 0, rejected: 0, abandoned: 0 },
  ...more,
});
const serve = (page, path, json) => page.route(`**/api/v2/system/${path}`, (route) => route.fulfill({ json: json() }));

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => localStorage.setItem('af_timezone', 'UTC'));
});

test('the runners on one page, the builders on the other', async ({ page }) => {
  await serve(page, 'capacity/hours*', () => ({ hours: [] }));
  let runners = [one(1, 'dmz', 'rte', { running: 4, waiting: 2, full: true }), one(2, 'forge', 'builder')];
  await serve(page, 'capacity?*', () => ({ runners }));
  await serve(page, 'capacity', () => ({ runners }));
  const now = page.locator('.af-insight-figures > .card').first();
  await page.goto('/observability/runners');
  await expect(now).toHaveText(/Running now\s*4 \/ 4.*Waiting: 2.*1 of 1 connected.*Full/);
  // to the other page by the menu : the same view, of the builders
  await page.locator('.af-sidebar .nav-link', { hasText: 'Builders' }).click();
  await expect(page).toHaveURL(/\/observability\/builders$/);
  await expect(now).toHaveText(/Running now\s*1 \/ 4.*Waiting: 0/);
  await expect(page.getByText('Nothing has been measured yet.')).toBeVisible();
  runners = [];
  await page.reload();
  await expect(page.getByText('No builder is enabled.')).toBeVisible();
});

test('their last days : a day clicked shows its figures and its hours', async ({ page }) => {
  const runners = [one(1, 'dmz', 'rte', { running: 3, waiting: 2 }), one(2, 'lan', 'rte', { state: 'down' })];
  const busy = { highest: 4, waiting: 3, waitingMinutes: 6 };
  const none = { minutes: 0, highest: 0, highestAt: null, maxJobs: null, downMinutes: null, succeeded: 2 };
  const hours = [
    // before it was measured : its jobs only
    kept(3, 8, 'runners', '', none),
    kept(3, 8, 'runners', 'dmz', none),
    kept(2, 9, 'runners', '', { highest: 2, succeeded: 5, maxJobs: 8 }),
    kept(2, 9, 'runners', 'dmz', { succeeded: 5 }),
    kept(1, 9, 'runners', '', { ...busy, maxJobs: 8, succeeded: 9, failed: 1 }),
    kept(1, 9, 'runners', 'dmz', { ...busy, succeeded: 9, failed: 1 }),
    kept(1, 9, 'runners', 'lan', { downMinutes: 12 }),
    kept(1, 9, 'builders', '', { succeeded: 7 }),
    kept(1, 9, 'builders', 'forge', { succeeded: 7 }),
  ];
  await serve(page, 'capacity/hours*', () => ({ hours }));
  await serve(page, 'capacity', () => ({ runners }));
  await page.goto('/observability/runners?period=kept');
  const figure = (i) => page.locator('.af-insight-figures > .card').nth(i);
  const rows = page.locator('.af-table tbody tr');
  await expect(figure(0)).toHaveText(/Running now\s*4 \/ 8.*Waiting: 2.*1 of 2 connected.*Disconnected/);
  await expect(page.locator('.af-days-some')).toHaveCount(3);
  await page.locator('.af-days-some').last().click();
  await expect(figure(1)).toHaveText(/Most at once\s*4 \/ 8.*Average: 1.*\+100%/);
  await expect(figure(2)).toHaveText(/Finished jobs\s*10.*Failed: 1.*\+100%/);
  await expect(figure(3)).toHaveText(/Time with jobs waiting\s*6m 00s.*\+6m 00s/);
  await expect(rows).toHaveText([
    /^\s*[\d-]{10} 09:00:00 UTC\s*dmz\s*4 \/ 4\s*6m 00s\s*0s\s*10\s*1\s*$/,
    /^\s*[\d-]{10} 09:00:00 UTC\s*lan\s*2 \/ 4\s*0s\s*12m 00s\s*0\s*0\s*$/,
  ]);
  await page.getByRole('button', { name: 'All days' }).click();
  await page.locator('.af-days-some').first().click();
  await expect(figure(1)).toHaveText(/Most at once\s*–/);
  await expect(rows).toHaveText([/dmz\s*–\s*–\s*–\s*2\s*0\s*$/]);
  // the other page : its own hours
  await page.locator('.af-sidebar .nav-link', { hasText: 'Builders' }).click();
  await expect(page).toHaveURL(/\/observability\/builders$/);
  await expect(page.locator('.af-days-some')).toHaveCount(0);
  await page.locator('select.af-period').selectOption('kept');
  await expect(page.locator('.af-days-some')).toHaveCount(1);
  await page.locator('.af-days-some').click();
  await expect(figure(2)).toHaveText(/Finished jobs\s*7/);
  await expect(rows).toHaveText([/forge/]);
});

test('each period, opened by its address', async ({ page }) => {
  // (an error of the page fails the test : fixtures.mjs)
  for (const path of ['runners', 'builders'])
    for (const period of ['week', 'last-week', 'month', 'last-month', 'kept']) {
      await page.goto(`/observability/${path}?period=${period}`);
      await expect(page.locator('select.af-period')).toHaveValue(period);
      await expect(page.locator('.af-insight-figures > .card')).toHaveCount(4);
    }
});
