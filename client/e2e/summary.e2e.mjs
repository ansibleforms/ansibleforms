// Settings > Overview > Summary : the instance at a glance. What it says is this file's own, served
// in place of the server's, except in the first test.
import { test, expect, signIn } from './fixtures.mjs';

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const summary = (more = {}) => ({
  since: ago(600),
  today: { running: 1, approve: 2, success: 30, warning: 0, failed: 4 },
  topForms: [{ form: 'Deploy', runs: 21, failed: 3, lastJob: 9, lastEnd: ago(60) }],
  failingForms: [
    { form: 'Cleanup', runs: 8, failed: 6, lastFailedJob: 11, lastFailed: ago(90) },
    { form: 'Deploy', runs: 21, failed: 3, lastFailedJob: 7, lastFailed: ago(60) },
  ],
  slowForms: [{ form: 'Patch', runs: 4, average: 150, longest: 400, longestJob: 5, lastEnd: ago(30) }],
  topUsers: [
    { user: 'jdoe', type: 'local', id: 5, known: true, description: 'On call', runs: 8, failed: 1, lastEnd: ago(60) },
    { user: 'ann', type: 'ldap', id: null, known: true, description: '', runs: 6, failed: 0, lastEnd: ago(70) },
    { user: 'gone', type: 'local', id: null, known: false, description: '', runs: 1, failed: 0, lastEnd: ago(80) },
  ],
  runners: { checking: false, down: [{ id: 2, name: 'awx-prod', kind: 'awx' }], pending: [] },
  repositories: {
    pull: [
      { id: 1, name: 'forms' },
      { id: 4, name: 'playbooks' },
    ],
    push: [{ id: 1, name: 'forms' }],
  },
  disk: { usedPercent: 91.4, high: true },
  ...more,
});
const serve = (page, json) => page.route('**/api/v2/system/summary*', (route) => route.fulfill({ json }));
// the last minutes of today : still ahead, whenever the test runs
const tonight = (second) => new Date(new Date().setHours(23, 59, second, 0)).toISOString();
const run = (id, next_run) => ({ id, name: `Schedule ${id}`, form: 'Cleanup', next_run });
const serveRuns = (page, records) =>
  page.route('**/api/v2/schedule/upcoming*', (route) => route.fulfill({ json: { count: records.length, records } }));
const serveChecks = (page, checks) => page.route('**/api/v2/health', (route) => route.fulfill({ json: { checks } }));
// (a link : the grey copy's tabs, with the same words unseen, are none)
const tab = (page, name) => page.locator('.af-summary-tables a.nav-link', { hasText: name });
const rowsOf = (page) => page.locator('.af-summary-tables tbody tr');
const tile = (page, status) => page.locator('.af-summary-tile', { hasText: status });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await serveChecks(page, []);
  await serveRuns(page, [run(1, tonight(58)), run(1, tonight(59))]);
});

test('the header leads to it, and Refresh reads it again', async ({ page }) => {
  await page.goto('/jobs/all');
  // the jobs read : a click while the page still opens is lost, whatever the link
  await expect(page.locator('table tbody tr').first()).toBeVisible();
  await page.locator('nav').getByRole('link', { name: 'Settings', exact: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/summary$/);
  await expect(page.locator('a.af-summary-tile')).toHaveCount(4);
  const read = page.waitForResponse((r) => r.url().includes('/system/summary?since='));
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect((await read).status()).toBe(200);
});

test('what needs attention, and the numbers of today', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/settings/summary');
  const attention = page.locator('.af-summary > .af-notice');
  await expect(attention.locator('li')).toHaveText([
    /^Not connected\s*awx-prod$/,
    /^Repositories with a failed pull\s*forms, playbooks$/,
    /^Repository with a failed push\s*forms$/,
    /^Disk almost full\s*91 %$/,
  ]);
  await expect(tile(page, 'Failed today')).toContainText('4');
});

test("the Status page's checks that are not fine : each problem, the warnings together", async ({ page }) => {
  await serve(page, summary({ runners: null }));
  await serveChecks(page, [
    { key: 'schema', status: 'ok', value: 'complete' },
    { key: 'disk', status: 'warning', value: '91 %' },
    { key: 'secrets', status: 'warning', value: 'one unsafe' },
    { key: 'databaseUser', status: 'warning', value: 'rights on every database' },
    { key: 'secretStores', status: 'error', value: `2 of 9 store(s) need attention: ${'vault, '.repeat(60)}` },
  ]);
  await page.goto('/settings/summary');
  const lines = page.locator('.af-notice li');
  await expect(lines).toHaveText([
    /^Repositories with a failed pull/,
    /^Repository with a failed push/,
    /^Disk almost full/,
    /^\s*Secret stores\s*2 of 9 store\(s\) need attention: vault/,
    /^\s*Checks with a warning\s*Secrets, Database user\s*$/,
  ]);
  // each on one line, however long
  const heights = await lines.evaluateAll((all) => all.map((li) => Math.round(li.getBoundingClientRect().height)));
  expect(new Set(heights).size).toBe(1);
  await lines.nth(3).click();
  await expect(page).toHaveURL(/\/settings\/status$/);
});

test('its tabs : the forms run most, the runs of today, the forms failing most and slowest', async ({ page }) => {
  await serve(page, summary());
  // the same schedule twice : a line for each run ; one that started meanwhile has none
  await serveRuns(page, [run(2, ago(1)), run(1, tonight(58)), run(1, tonight(59))]);
  await page.goto('/settings/summary');
  await expect(page.locator('.af-summary-tables .nav-link')).toHaveText([
    /Scheduled runs for today\s*2/,
    /Most used forms\s*1/,
    /Most failing forms\s*2/,
    /Slowest forms\s*1/,
    /Most active users\s*3/,
  ]);
  // the first one open, at the page's plain address
  await expect(rowsOf(page)).toHaveText([/^\s*Cleanup\s*Schedule 1/, /^\s*Cleanup\s*Schedule 1/]);
  await tab(page, 'Most used forms').click();
  await expect(page).toHaveURL(/\/settings\/summary\/forms$/);
  await expect(rowsOf(page)).toHaveText([/Deploy\s*21\s*3\s*#9/]);
  await tab(page, 'Scheduled runs for today').click();
  await expect(page).toHaveURL(/\/settings\/summary$/);
  await tab(page, 'Slowest forms').click();
  await expect(rowsOf(page)).toHaveText([/Patch\s*4\s*2m 30s\s*6m 40s/]);
  await tab(page, 'Most failing forms').click();
  await expect(page).toHaveURL(/\/settings\/summary\/failing$/);
  await expect(rowsOf(page)).toHaveText([/Cleanup\s*8\s*6\s*75%/, /Deploy\s*21\s*3\s*14%/]);
  // the tab is in the address : kept on a reload
  await page.reload();
  await expect(rowsOf(page)).toHaveText([/Cleanup/, /Deploy/]);
});

test('a line leads to its job, a schedule to its page', async ({ page }) => {
  await serve(page, summary());
  for (const [path, url] of [
    ['/forms', /\/jobs\/9$/],
    ['/scheduled', /\/jobs\/scheduled\/1$/],
    ['/failing', /\/jobs\/11$/],
    ['/slowest', /\/jobs\/5$/],
  ]) {
    await page.goto(`/settings/summary${path}`);
    await rowsOf(page).first().click();
    await expect(page).toHaveURL(url);
  }
});

test("a form's last job is a link of its own", async ({ page }) => {
  await serve(page, summary());
  await page.goto('/settings/summary/forms');
  const link = rowsOf(page).first().getByRole('link', { name: '#9' });
  await expect(link).toHaveAttribute('href', /\/jobs\/9$/);
  await link.click();
  await expect(page).toHaveURL(/\/jobs\/9$/);
});

test('the most active users : each leads to its page, one without an account to none', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/settings/summary');
  await tab(page, 'Most active users').click();
  await expect(rowsOf(page)).toHaveText([/jdoe\s*On call\s*8\s*1/, /ann/, /gone/]);
  await rowsOf(page).nth(2).click();
  await expect(page).toHaveURL(/\/settings\/summary\/users$/);
  await rowsOf(page).nth(1).click();
  await expect(page).toHaveURL(/\/settings\/users\/ldap\/ann$/);
  await page.goto('/settings/summary/users');
  await rowsOf(page).first().click();
  await expect(page).toHaveURL(/\/settings\/users\/5$/);
});

test('opened, it reads the summary once', async ({ page }) => {
  let read = 0;
  await page.route('**/api/v2/system/summary*', (route) => {
    read++;
    // slower than the live connection, which says to read again as it opens
    setTimeout(() => route.fulfill({ json: summary() }), 1500);
  });
  const live = page.waitForResponse((res) => res.url().endsWith('/api/v2/events'));
  await page.goto('/settings/summary/forms');
  await live;
  await expect(rowsOf(page)).toHaveCount(1);
  await page.waitForTimeout(1500);
  expect(read).toBe(1);
});

test('a number opens its jobs, a line its page', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/settings/summary');
  await tile(page, 'Failed today').click();
  await expect(page).toHaveURL(/\/jobs\/failed$/);
  await page.goto('/settings/summary');
  await page.locator('.af-notice li', { hasText: 'Not connected' }).click();
  await expect(page).toHaveURL(/\/settings\/topology$/);
  // beside the lines, the first one's page
  await page.goto('/settings/summary');
  await page.locator('.af-notice-head').click();
  await expect(page).toHaveURL(/\/settings\/topology$/);
});

test('the search keeps what has the text typed', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/settings/summary/forms');
  const search = page.locator('.af-title-controls input').first();
  await expect(rowsOf(page)).toHaveCount(1);
  // each tab says how many of its rows have it
  await search.fill('deploy');
  await expect(page.locator('.af-summary-tile')).toHaveCount(0);
  await expect(tab(page, 'Scheduled runs for today').locator('.badge')).toHaveText('0');
  await expect(tab(page, 'Most failing forms').locator('.badge')).toHaveText('1');
  await tab(page, 'Most failing forms').click();
  await expect(rowsOf(page)).toHaveText([/Deploy/]);
  await expect(page.locator('.af-notice')).toHaveCount(0);
  await search.fill('awx');
  await expect(page.locator('.af-notice li')).toHaveCount(1);
  await expect(page.locator('.af-summary-tables')).toContainText('awx');
});

test('the open table ends at the window, full of rows, whatever the menu beside them', async ({ page }) => {
  const topForms = Array.from({ length: 100 }, (_, i) => ({
    form: `Form ${i}`,
    runs: 200 - i,
    failed: 0,
    lastJob: i + 1,
  }));
  await serve(page, summary({ topForms }));
  await page.setViewportSize({ width: 1888, height: 941 });
  await page.goto('/settings/summary/forms');
  const card = page.locator('.af-summary-tables > .card:has(table)');
  await expect(card).toBeVisible();
  // every section of the menu open : taller than the window, it scrolls by itself
  const closed = page.locator('.sidebar-section-header:has(+ ul[style*="display: none"])');
  while (await closed.count()) await closed.first().click();
  for (const height of [941, 1200]) {
    await page.setViewportSize({ width: 1888, height });
    // no room left for one more row, and none cut
    await expect
      .poll(() =>
        card.evaluate((c) => {
          const rows = c.querySelectorAll('tbody tr');
          const last = rows[rows.length - 1].getBoundingClientRect();
          const { bottom } = c.getBoundingClientRect();
          const left = bottom - last.bottom;
          return { under: Math.round(window.innerHeight - bottom), full: left >= 0 && left < last.height + 2 };
        }),
      )
      .toEqual({ under: 16, full: true });
  }
});

test('a header sorts all the rows read, not only those shown', async ({ page }) => {
  // the slowest first : the quickest under the fold ; by their seconds, not their text
  const slowForms = Array.from({ length: 60 }, (_, i) => ({
    form: `Form ${i}`,
    runs: 1,
    average: 600 - i * 10,
    longest: 600,
    longestJob: i + 1,
    lastEnd: ago(200 - i),
  }));
  await serve(page, summary({ slowForms }));
  await page.goto('/settings/summary/slowest');
  const header = (name) => page.locator('.af-summary-tables th', { hasText: name });
  await expect(page.locator('.af-summary-tables th .af-sort-icon')).toHaveCount(5);
  const first = rowsOf(page).first().locator('td').first();
  await expect(first).toHaveText('Form 0');
  await header('Average Duration').click();
  await expect(first).toHaveText('Form 59');
  await header('Last Run').click();
  await expect(first).toHaveText('Form 0');
  await header('Last Run').click();
  await expect(first).toHaveText('Form 59');
});

test('nothing to look at, nothing run', async ({ page }) => {
  const today = { running: 0, approve: 0, success: 0, warning: 0, failed: 0 };
  const none = { topForms: [], failingForms: [], slowForms: [], topUsers: [] };
  await serveRuns(page, []);
  await serve(page, summary({ today, ...none, runners: null, repositories: { pull: [], push: [] }, disk: null }));
  await page.goto('/settings/summary');
  const tables = page.locator('.af-summary-tables');
  // no run ahead : the forms first
  await expect(page.locator('.af-summary-tables .nav-link').first()).toHaveText(/Most used forms/);
  await expect(tables).toContainText('No form ran yet');
  for (const [name, says] of [
    ['Scheduled runs for today', 'Nothing more is scheduled for today'],
    ['Most failing forms', 'No form failed yet'],
    ['Slowest forms', 'No form succeeded yet'],
    ['Most active users', 'No user ran a form yet'],
  ]) {
    await tab(page, name).click();
    await expect(tables).toContainText(says);
  }
  await expect(page.locator('.af-summary > .af-notice')).toHaveCount(0);
});

for (const [path, open] of [
  ['', 'Scheduled runs for today'],
  ['/failing', 'Most failing forms'],
])
  test(`its grey copy while it loads : the tabs, the table and its rows where they come, ${open}`, async ({ page }) => {
    let held = null;
    await page.route('**/api/v2/system/summary*', async (route) => {
      await held;
      await route.fulfill({ json: summary() }).catch(() => {});
    });
    await page.goto(`/settings/summary${path}`);
    await expect(rowsOf(page)).toHaveCount(2);
    let release;
    held = new Promise((resolve) => (release = resolve));
    await page.reload();
    // each tab, the card, the columns and the first cell of each row : where they are
    const places = (heads, rows) =>
      page.evaluate(
        ([h, r]) =>
          ['.nav-link', '.card', h, r].flatMap((selector) =>
            [...document.querySelectorAll(`.af-summary-tables ${selector}`)].map((el) => {
              const { left, top } = el.getBoundingClientRect();
              return [Math.round(left), Math.round(top)];
            }),
          ),
        [heads, rows],
      );
    await expect(page.locator('.af-skeleton .af-summary-tables .nav-link.active')).toContainText(open);
    const grey = await places('.af-sk-grid-head > *', '.af-sk-grid-row:not(.af-sk-grid-head) > :first-child');
    release();
    await expect(rowsOf(page)).toHaveCount(2);
    const real = await places('thead th', 'tbody td:first-child');
    expect(grey).toHaveLength(real.length);
    // (a pixel or two : a border shared by two rows)
    const moved = grey.map(([x, y], i) => Math.max(Math.abs(x - real[i][0]), Math.abs(y - real[i][1])));
    expect(Math.max(...moved)).toBeLessThanOrEqual(2);
  });
