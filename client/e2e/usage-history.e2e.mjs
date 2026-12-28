// Observability > Resources > Compute, Memory and Network : their last days. The history is this file's
// own, served to the page in place of the server's ; the last minutes are the server's.
import { test, expect, signIn } from './fixtures.mjs';

const HOUR = 3600000;
// an hour of a day some days ago, on the clock the pages show here (UTC)
const at = (daysAgo, hour) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, hour)).toISOString();
};
const usage = (daysAgo, hour, average, highest, more = {}) => {
  const part = {
    average,
    highest,
    highestAt: new Date(Date.parse(at(daysAgo, hour)) + HOUR / 4).toISOString(),
    now: null,
  };
  return {
    ...{ at: at(daysAgo, hour), node: 'af-1', minutes: 60, busyMinutes: 0, cpu: part, memory: part, appMemory: 2 },
    ...more,
  };
};
const serve = (page, path, json) =>
  page.route(`**/api/v2/system/${path}*`, (route) => route.fulfill({ json: json(new URL(route.request().url())) }));
const figure = (page, i) => page.locator('.af-insight-figures > .card').nth(i);
const rows = (page) => page.locator('.af-table tbody tr');
const bars = (page) => page.locator('.af-days-some');

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => localStorage.setItem('af_timezone', 'UTC'));
});

test('a day of the processor : its figures, its hours, and back to today', async ({ page }) => {
  const hours = [
    usage(3, 4, 10, 20),
    usage(2, 9, 20, 60, { busyMinutes: 0 }),
    usage(2, 10, 40, 95, { busyMinutes: 3 }),
  ];
  await serve(page, 'resources/hours', () => ({ hours }));
  await page.goto('/observability/compute');
  await expect(page.locator('.af-days-day')).toHaveCount(30);
  await expect(bars(page)).toHaveCount(2);
  await expect(rows(page)).toHaveText([/Nothing has been measured yet\./]);
  await bars(page).nth(1).click();
  // against the day before that has something
  await expect(figure(page, 0)).toHaveText(/CPU now\s*–/);
  await expect(figure(page, 1)).toHaveText(/Average CPU\s*30 %.*\+20 pts/);
  await expect(figure(page, 2)).toHaveText(/Highest CPU\s*95 %.*\+75 pts/);
  await expect(figure(page, 3)).toHaveText(/Time above 90%\s*3m 00s.*\+3m 00s/);
  await expect(page.locator('.af-days-day')).toHaveCount(24);
  await expect(rows(page)).toHaveText([
    /^\s*[\d-]{10} 10:00:00 UTC\s*40 %\s*95 %\s*[\d-]{10} 10:15:00 UTC\s*3m 00s/,
    /^\s*[\d-]{10} 09:00:00 UTC\s*20 %/,
  ]);
  // its hours are only read
  await page.locator('.af-days-plot').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('.af-days-day')).toHaveCount(24);
  await page.getByRole('button', { name: 'All days' }).click();
  await expect(page.locator('.af-days-day')).toHaveCount(30);
  await bars(page).nth(0).click();
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.af-days-day')).toHaveCount(30);
});

test('several nodes : a row each', async ({ page }) => {
  const hours = [usage(1, 9, 20, 60), usage(1, 9, 40, 70, { node: 'af-2' }), usage(1, 10, 40, 50)];
  await serve(page, 'resources/hours', () => ({ hours }));
  await page.goto('/observability/memory');
  await bars(page).first().click();
  await expect(rows(page)).toHaveText([/af-1\s*30 %\s*60 %/, /af-2\s*40 %\s*70 %/]);
  await expect(figure(page, 3)).toHaveText(/AnsibleForms share\s*2 %/);
});

test('a day of the requests : its figures and what was requested', async ({ page }) => {
  const count = (daysAgo, way, requests, failed, ms) => ({
    ...{ at: at(daysAgo, 9), way, requests, failed, ended: requests, ms: ms * requests, highestMs: ms * 4 },
  });
  const hours = [count(2, 'in', 100, 0, 20), count(1, 'in', 150, 5, 10), count(1, 'out', 10, 10, 5)];
  const name = (way, text, requests, failed, daysAgo = 1) => ({
    ...{ at: at(daysAgo, 9), way, name: text, requests, failed, averageMs: 12 },
  });
  await serve(page, 'network/hours', () => ({ hours }));
  await serve(page, 'network/requests', (url) => {
    const from = url.searchParams.get('from');
    const picked = from === at(1, 0);
    return {
      from,
      names: picked ? [name('in', '/api/v2/job', 150, 5), name('out', '', 10, 10)] : [name('in', '/today', 1, 0, 0)],
    };
  });
  await page.goto('/observability/network');
  // what it does now, on today only
  await expect(figure(page, 0)).toHaveText(/Incoming requests.*Today.*\/ min/);
  await expect(rows(page)).toHaveText([/^\s*[\d-]{10} 09:00:00 UTC\s*\/today\s*Incoming\s*1\s*0\s*12 ms/]);
  await bars(page).last().click();
  await expect(figure(page, 0)).toHaveText(/Incoming requests\s*150.*\+50%/);
  await expect(figure(page, 0)).not.toContainText('/ min');
  await expect(figure(page, 2)).toHaveText(/Failed requests\s*15.*\+15/);
  await expect(figure(page, 3)).toHaveText(/Average response\s*10 ms.*Highest: 40 ms.*-50%/);
  await expect(rows(page)).toHaveText([
    /^\s*[\d-]{10} 09:00:00 UTC\s*\/api\/v2\/job\s*Incoming\s*150\s*5/,
    /Others\s*Outgoing\s*10\s*10/,
  ]);
  await page.locator('.af-title-controls input').first().fill('others');
  await expect(rows(page)).toHaveCount(1);
  // a click beside : today again
  await page.locator('.af-insight-figures').click();
  await page.locator('.af-title-controls input').first().fill('');
  await expect(rows(page)).toHaveText([/\/today/]);
});
