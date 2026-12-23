// Settings > Overview > Summary : the instance at a glance. What it says is this file's own, served
// in place of the server's, except in the first test.
import { test, expect, signIn } from './fixtures.mjs';

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
// a job of two minutes
const job = (id, form, more = {}) => ({
  id,
  form,
  start: ago(62),
  end: ago(60),
  user: 'admin',
  user_type: 'local',
  job_type: 'ansible',
  ...more,
});
const summary = (more = {}) => ({
  since: ago(600),
  today: { running: 1, paused: 1, approve: 0, success: 30, warning: 0, failed: 2 },
  jobs: {
    running: [job(21, 'Deploy', { end: null })],
    // it ran a minute and a half before its pause
    paused: [job(20, 'Patch', { end: null, ran_before_pause: 90 })],
    approve: [],
    success: [job(9, 'Deploy')],
    failed: [job(11, 'Cleanup', { check_mode: 1 }), job(7, 'Deploy', { user: 'ann', user_type: 'ldap' })],
  },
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
  await expect(page.locator('a.af-summary-tile')).toHaveCount(6);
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
  await expect(tile(page, 'Failed today')).toContainText('2');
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

test('a card and a tab for each thing followed, the runs of today first', async ({ page }) => {
  await serve(page, summary());
  // the same schedule twice : a line for each run ; one that started meanwhile has none
  await serveRuns(page, [run(2, ago(1)), run(1, tonight(58)), run(1, tonight(59))]);
  await page.goto('/settings/summary');
  const says = [
    /^\s*Scheduled for today\s*2\s*$/,
    /^\s*Running now\s*1\s*$/,
    /^\s*Paused\s*1\s*$/,
    /^\s*Waiting for approval\s*0\s*$/,
    /^\s*Succeeded today\s*30\s*$/,
    /^\s*Failed today\s*2\s*$/,
  ];
  await expect(page.locator('.af-summary-tile')).toHaveText(says);
  await expect(page.locator('.af-summary-tables .nav-link:has(.badge)')).toHaveText(says);
  await expect(rowsOf(page)).toHaveText([/^\s*Cleanup\s*Schedule 1/, /^\s*Cleanup\s*Schedule 1/]);
  // a card opens its tab, and is marked
  await tile(page, 'Failed today').click();
  await expect(page).toHaveURL(/\/settings\/summary\/failed$/);
  await expect(page.locator('.af-summary-tile.active')).toContainText('Failed today');
  await expect(rowsOf(page)).toHaveText([
    /11\s*Cleanup\s*playbook \(check\).*2m 00s\s*admin \(local\)/,
    /7\s*Deploy\s*playbook.*2m 00s\s*ann \(ldap\)/,
  ]);
  // so does the tab itself
  await tab(page, 'Paused').click();
  await expect(page.locator('.af-summary-tile.active')).toContainText('Paused');
  await expect(rowsOf(page)).toHaveText([/20\s*Patch.*1m 30s\s*admin/]);
  // the tab is in the address : kept on a reload
  await page.reload();
  await expect(rowsOf(page)).toHaveText([/Patch/]);
});

test('the first tab with something opens, and stays while it is read again', async ({ page }) => {
  await serveRuns(page, []);
  await serve(page, summary());
  await page.goto('/settings/summary');
  await expect(page.locator('.af-summary-tile.active')).toContainText('Running now');
  // it ended meanwhile
  const { today, jobs } = summary();
  await serve(page, summary({ today: { ...today, running: 0 }, jobs: { ...jobs, running: [] } }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(tile(page, 'Running now')).toContainText('0');
  await expect(page.locator('.af-summary-tile.active')).toContainText('Running now');
});

test('a line leads to its job or its schedule', async ({ page }) => {
  await serve(page, summary());
  for (const [key, one] of [
    ['scheduled', /\/jobs\/scheduled\/1$/],
    ['running', /\/jobs\/21$/],
    ['failed', /\/jobs\/11$/],
  ]) {
    await page.goto(`/settings/summary/${key}`);
    await rowsOf(page).first().click();
    await expect(page).toHaveURL(one);
  }
});

test('opened, it reads the summary once', async ({ page }) => {
  let read = 0;
  await page.route('**/api/v2/system/summary*', (route) => {
    read++;
    // slower than the live connection, which says to read again as it opens
    setTimeout(() => route.fulfill({ json: summary() }), 1500);
  });
  const live = page.waitForResponse((res) => res.url().endsWith('/api/v2/events'));
  await page.goto('/settings/summary/success');
  await live;
  await expect(rowsOf(page)).toHaveCount(1);
  await page.waitForTimeout(1500);
  expect(read).toBe(1);
});

test('what needs attention opens its page', async ({ page }) => {
  await serve(page, summary());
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
  await page.goto('/settings/summary/failed');
  const search = page.locator('.af-title-controls input').first();
  await expect(rowsOf(page)).toHaveCount(2);
  // each tab says how many of its rows have it, the cards what they count
  await search.fill('deploy');
  await expect(rowsOf(page)).toHaveText([/Deploy/]);
  await expect(tab(page, 'Scheduled for today').locator('.badge')).toHaveText('0');
  await expect(tab(page, 'Failed today').locator('.badge')).toHaveText('1');
  await expect(tile(page, 'Failed today')).toContainText('2');
  await expect(page.locator('.af-notice')).toHaveCount(0);
  await search.fill('awx');
  await expect(page.locator('.af-notice li')).toHaveCount(1);
  await expect(page.locator('.af-summary-tables')).toContainText('awx');
});

test('the open table ends at the window, full of rows, whatever the menu beside them', async ({ page }) => {
  const success = Array.from({ length: 100 }, (_, i) => job(200 - i, `Form ${i}`));
  await serve(page, summary({ jobs: { ...summary().jobs, success } }));
  await page.setViewportSize({ width: 1888, height: 941 });
  await page.goto('/settings/summary/success');
  const card = page.locator('.af-summary-tables > .card:has(table)');
  await expect(card).toBeVisible();
  // every section of the menu open : taller than the window, it scrolls by itself
  const closed = page.locator('.sidebar-section-header:has(+ ul[style*="display: none"])');
  while (await closed.count()) await closed.first().click();
  // (1280 : a table whose columns give way)
  for (const [width, height] of [
    [1888, 941],
    [1888, 1200],
    [1280, 941],
  ]) {
    await page.setViewportSize({ width, height });
    // another table drawn in that window
    await tab(page, 'Paused').click();
    await tab(page, 'Succeeded today').click();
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
  // the last ones first : the shortest under the fold ; by their seconds, not their text
  const success = Array.from({ length: 60 }, (_, i) =>
    job(100 - i, `Form ${i}`, { start: ago(200 + i), end: ago(140 + 2 * i) }),
  );
  await serve(page, summary({ jobs: { ...summary().jobs, success } }));
  await page.goto('/settings/summary/success');
  const header = (name) => page.locator('.af-summary-tables th', { hasText: name });
  await expect(page.locator('.af-summary-tables th .af-sort-icon')).toHaveCount(7);
  const first = rowsOf(page).first().locator('td').nth(1);
  await expect(first).toHaveText('Form 0');
  await header('Duration').click();
  await expect(first).toHaveText('Form 59');
  await header('ID').click();
  await expect(first).toHaveText('Form 59');
  await header('ID').click();
  await expect(first).toHaveText('Form 0');
});

test('nothing to look at, nothing run', async ({ page }) => {
  const today = { running: 0, paused: 0, approve: 0, success: 0, warning: 0, failed: 0 };
  const jobs = { running: [], paused: [], approve: [], success: [], failed: [] };
  await serveRuns(page, []);
  await serve(page, summary({ today, jobs, runners: null, repositories: { pull: [], push: [] }, disk: null }));
  await page.goto('/settings/summary');
  const tables = page.locator('.af-summary-tables');
  await expect(tables).toContainText('No runs scheduled for today');
  for (const [name, says] of [
    ['Running now', 'No running jobs'],
    ['Paused', 'No paused jobs'],
    ['Waiting for approval', 'No jobs waiting for approval'],
    ['Succeeded today', 'No successful jobs today'],
    ['Failed today', 'No failed jobs today'],
  ]) {
    await tab(page, name).click();
    await expect(tables).toContainText(says);
  }
  await expect(page.locator('.af-summary > .af-notice')).toHaveCount(0);
});

for (const [path, open] of [
  ['', 'Scheduled for today'],
  ['/failed', 'Failed today'],
])
  test(`its grey copy while it loads : the tabs, the table and its rows where they come, ${open}`, async ({ page }) => {
    await page.setViewportSize({ width: 1888, height: 941 });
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
