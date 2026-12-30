// The server log is a table, as the audit log : the newest first, its messages whole on as many
// lines as they take, its levels filter it, and its new lines wait while older ones are read.
import { test, expect, signIn } from './fixtures.mjs';

const entry = (n, level, message, request = '') => ({
  id: `2026-12-28_${n}`,
  time: `2026-12-28T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
  ...{ level, message, request },
});
const LINES = Array.from({ length: 60 }, (_, i) => entry(i, i % 2 ? 'notice' : 'warning', `Line ${i}`));
LINES[59] = entry(59, 'error', 'Boom\n    at somewhere (file.js:1)', 'f69f02be-1c55-4a51-9a5e-0c2d8f0a1b2c');
const asked = (request, more = () => true) => {
  const url = new URL(request.url());
  return url.pathname.endsWith('/api/v2/log/entries') && more(Object.fromEntries(url.searchParams));
};

/**
 * Answers the log's reads as the server does, from this file's own lines.
 *
 * Args:
 *   page (Page): the page.
 *
 * Returns:
 *   Promise<function>: adds a line to the log.
 */
async function serveLog(page) {
  const log = [...LINES];
  await page.route(/\/api\/v2\/log\/entries(\?.*)?$/, (route) => {
    const q = Object.fromEntries(new URL(route.request().url()).searchParams);
    const hidden = (q.hidden || '').split(',');
    const text = (q.search || '').toLowerCase();
    const found = (list) =>
      list.filter(
        (e) =>
          !hidden.includes(e.level) &&
          (!text ||
            (q.levels || '').split(',').includes(e.level) ||
            `${e.message} ${e.request}`.toLowerCase().includes(text)),
      );
    const end = q.until ? Number(q.until.split('_')[1]) : log.length;
    const list = found(log.slice(0, end)).reverse();
    const offset = Number(q.offset);
    route.fulfill({
      json: {
        total: list.length,
        levels: ['error', 'warning', 'notice', 'info'],
        until: `2026-12-28_${end}`,
        newer: found(log.slice(end)).length,
        limit: Number(q.limit),
        offset,
        records: list.slice(offset, offset + Number(q.limit)),
      },
    });
  });
  return (level, message) => log.push(entry(log.length, level, message));
}

test('the log is a table : its messages whole, filtered by level, searched', async ({ page }) => {
  await signIn(page);
  await serveLog(page);
  await page.goto('/observability/server-log');
  const rows = page.locator('.log-row');
  await expect(rows.first()).toContainText('Boom');
  await expect(rows.first().locator('.af-pill')).toHaveText('Error');
  // the other lines of the message too, and nothing cut
  const message = rows.first().locator('.log-message');
  await expect(message).toContainText('at somewhere (file.js:1)');
  // its request after it, only where there is one
  await expect(message.locator('.log-request')).toHaveText('f69f02be');
  await expect(page.locator('.log-request')).toHaveCount(1);
  const one = (await rows.nth(1).locator('.log-message').boundingBox()).height;
  expect((await message.boundingBox()).height).toBeGreaterThan(one * 1.3);
  // its levels, as checkboxes
  await page.locator('.log-table th', { hasText: 'Level' }).click();
  await page.getByRole('checkbox', { name: 'Notice' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(rows.filter({ hasText: 'Notice' })).toHaveCount(0);
  await expect(page.locator('.af-table-count')).toContainText('31');
  // the search looks in the whole entry
  await page.locator('.af-title-controls .af-table-search input').fill('f69f02be');
  await expect(rows).toHaveCount(1);
  // and in the level, in the page's words
  await page.locator('.af-title-controls .af-table-search input').fill('Warning');
  await expect(page.locator('.af-table-count')).toContainText('30');
});

test('new lines wait while older ones are read, and come with New lines', async ({ page }) => {
  await signIn(page);
  const add = await serveLog(page);
  await page.goto('/observability/server-log');
  const rows = page.locator('.log-row');
  await expect(rows.first()).toContainText('Boom');
  // at the top : they come by themselves
  add('info', 'Second to last');
  await expect(rows.first()).toContainText('Second to last');
  // on another page : they wait
  await page.locator('.af-pager-nav .page-link', { hasText: /^2$/ }).click();
  await expect(rows.first()).not.toContainText('Second to last');
  add('info', 'The last');
  const button = page.locator('.af-follow').getByRole('button');
  await expect(button).toHaveText('New lines');
  await button.click();
  await expect(rows.first()).toContainText('The last');
  await expect(page.locator('.af-follow')).toHaveCount(0);
});

test('several days : From and To in the Time menu', async ({ page }) => {
  await signIn(page);
  await serveLog(page);
  await page.goto('/observability/server-log?period=kept');
  const rows = page.locator('.log-row');
  await expect(rows.first()).toContainText('Boom');
  const time = page.locator('.log-table th', { hasText: 'Time' });
  const menu = page.locator('.af-col-menu');

  // a first day : asked from it on, the menu still open for the last one
  await time.click();
  await menu.getByPlaceholder('From').click();
  const from = page.waitForRequest((r) => asked(r, (q) => q.from && !q.to));
  await page.locator('.dp--today').click();
  await from;
  await expect(menu).toBeVisible();
  await expect(time.locator('svg[data-icon="filter"]')).toBeVisible();
  await expect(rows.first()).toContainText('Boom');

  // no filter any more : the period again, from another day
  const day = new URL((await from).url()).searchParams.get('from');
  const period = page.waitForRequest((r) => asked(r, (q) => q.from !== day));
  await menu.getByRole('button', { name: 'Clear filter' }).click();
  await period;
  await expect(time.locator('svg[data-icon="filter"]')).toHaveCount(0);
});

test('the logs have figures and a chart, whose day the table then shows', async ({ page }) => {
  const now = new Date();
  await signIn(page);
  // today on the log's clock (LOG_TZ), whatever the browser's : its chart's days are the log's
  const { logTz } = await (await page.request.get('/api/v2/app/config')).json();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: logTz || undefined }).format(now);
  await serveLog(page);
  await page.route('**/api/v2/log/summary*', (route) =>
    route.fulfill({
      json: {
        from: today,
        since: null,
        hours: [{ at: `${today}T00:00`, errors: 2, warnings: 3, deprecated: 1, others: 10 }],
      },
    }),
  );
  await page.goto('/observability/server-log?period=kept');
  const figures = page.locator('.af-insight-figure');
  await expect(figures).toHaveText(['16', '2', '3', '1']);
  await expect(page.locator('.log-row').first()).toContainText('Boom');
  // the last day of the chart, picked : its lines only
  const day = page.waitForRequest((r) => asked(r, (q) => q.from === today && q.to === today));
  await page.locator('.af-days-day').last().click();
  await day;
  // a click in the lines keeps it, one outside lets it go
  await page.locator('.log-row').first().click();
  await expect(page.locator('.af-days-dimmed').first()).toBeAttached();
  const period = page.waitForRequest((r) => asked(r, (q) => q.from && !q.to));
  await figures.first().click();
  await period;

  // the audit log : the same
  await page.route('**/api/v2/audit/summary*', (route) =>
    route.fulfill({
      json: {
        from: now.toISOString(),
        since: now.toISOString(),
        users: 4,
        hours: [{ at: now.toISOString(), success: 5, failure: 1, denied: 2 }],
      },
    }),
  );
  await page.goto('/observability/audit-log?period=kept');
  await expect(figures).toHaveText(['8', '4', '1', '2']);
  const entries = page.waitForRequest((r) => /\/api\/v2\/audit\?.*from=.*&to=/.test(r.url()));
  await page.locator('.af-days-day').last().click();
  await entries;
});
