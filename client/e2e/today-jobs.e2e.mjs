// Observability > Overview > Jobs : the jobs of today. What it says is this file's own, served in place of
// the server's.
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
const tab = (page, name) => page.locator('.af-today-tables a.nav-link', { hasText: name });
const rowsOf = (page) => page.locator('.af-today-tables tbody tr');
const tile = (page, status) => page.locator('.af-today-tile', { hasText: status });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await serveChecks(page, []);
  await serveRuns(page, [run(1, tonight(58)), run(1, tonight(59))]);
});

test('a card and a tab for each thing followed, the runs of today first', async ({ page }) => {
  await serve(page, summary());
  // the same schedule twice : a line for each run ; one that started meanwhile has none
  await serveRuns(page, [run(2, ago(1)), run(1, tonight(58)), run(1, tonight(59))]);
  await page.goto('/observability/jobs');
  const says = [
    /^\s*Jobs scheduled for today\s*2\s*$/,
    /^\s*Running jobs\s*1\s*$/,
    /^\s*Paused jobs\s*1\s*$/,
    /^\s*Jobs waiting for approval\s*0\s*$/,
    /^\s*Successful jobs today\s*30\s*$/,
    /^\s*Failed jobs today\s*2\s*$/,
  ];
  await expect(page.locator('.af-today-tile')).toHaveText(says);
  await expect(page.locator('.af-today-tables .nav-link:has(.badge)')).toHaveText(says);
  await expect(rowsOf(page)).toHaveText([/^\s*Cleanup\s*Schedule 1/, /^\s*Cleanup\s*Schedule 1/]);
  // a card opens its tab, and is marked
  await tile(page, 'Failed jobs today').click();
  await expect(page).toHaveURL(/\/observability\/jobs\/failed$/);
  await expect(page.locator('.af-today-tile.active')).toContainText('Failed jobs today');
  await expect(rowsOf(page)).toHaveText([
    /11\s*Cleanup\s*playbook \(check\).*2m 00s\s*admin \(local\)/,
    /7\s*Deploy\s*playbook.*2m 00s\s*ann \(ldap\)/,
  ]);
  // so does the tab itself
  await tab(page, 'Paused jobs').click();
  await expect(page.locator('.af-today-tile.active')).toContainText('Paused jobs');
  await expect(rowsOf(page)).toHaveText([/20\s*Patch.*1m 30s\s*admin/]);
  // the tab is in the address : kept on a reload
  await page.reload();
  await expect(rowsOf(page)).toHaveText([/Patch/]);
});

test('the first tab with something opens, and stays while it is read again', async ({ page }) => {
  await serveRuns(page, []);
  await serve(page, summary());
  await page.goto('/observability/jobs');
  await expect(page.locator('.af-today-tile.active')).toContainText('Running jobs');
  // it ended meanwhile
  const { today, jobs } = summary();
  await serve(page, summary({ today: { ...today, running: 0 }, jobs: { ...jobs, running: [] } }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(tile(page, 'Running jobs')).toContainText('0');
  await expect(page.locator('.af-today-tile.active')).toContainText('Running jobs');
});

test('a line leads to its job or its schedule', async ({ page }) => {
  await serve(page, summary());
  for (const [key, one] of [
    ['scheduled', /\/jobs\/scheduled\/1$/],
    ['running', /\/jobs\/21$/],
    ['failed', /\/jobs\/11$/],
  ]) {
    await page.goto(`/observability/jobs/${key}`);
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
  // the live connection is this test's own : a job run on the server meanwhile is rightly read again.
  // It opens while the summary is awaited, ends at once, and opens again 2 s later
  let opened = 0;
  await page.route('**/api/v2/events', async (route) => {
    await expect.poll(() => read).toBeGreaterThan(0);
    opened++;
    // (one the page has left meanwhile takes no answer)
    await route.fulfill({ contentType: 'text/event-stream', body: 'event: hello\ndata: {}\n\n' }).catch(() => {});
  });
  await page.goto('/observability/jobs/success');
  await expect(rowsOf(page)).toHaveCount(1);
  const before = opened;
  await expect.poll(() => opened).toBeGreaterThan(before);
  // longer than a change waits to be read
  await page.waitForTimeout(500);
  expect(read).toBe(1);
});

test('the search keeps what has the text typed', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/jobs/failed');
  const search = page.locator('.af-title-controls input').first();
  await expect(rowsOf(page)).toHaveCount(2);
  // each tab says how many of its rows have it, the cards what they count
  await search.fill('deploy');
  await expect(rowsOf(page)).toHaveText([/Deploy/]);
  await expect(tab(page, 'Jobs scheduled for today').locator('.badge')).toHaveText('0');
  await expect(tab(page, 'Failed jobs today').locator('.badge')).toHaveText('1');
  await expect(tile(page, 'Failed jobs today')).toContainText('2');
  await search.fill('awx');
  await expect(page.locator('.af-today-tables')).toContainText('awx');
});

test('the open table has the rows that fit in the window, and ends after the last one, whatever the menu beside them', async ({
  page,
}) => {
  const success = Array.from({ length: 100 }, (_, i) => job(200 - i, `Form ${i}`));
  await serve(page, summary({ jobs: { ...summary().jobs, success } }));
  await page.setViewportSize({ width: 1888, height: 941 });
  await page.goto('/observability/jobs/success');
  const card = page.locator('.af-today-tables > .card:has(table)');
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
    await tab(page, 'Paused jobs').click();
    await tab(page, 'Successful jobs today').click();
    // no room left for one more row, and none cut
    await expect
      .poll(() =>
        card.evaluate((c) => {
          const rows = c.querySelectorAll('tbody tr');
          const last = rows[rows.length - 1].getBoundingClientRect();
          const { bottom } = c.getBoundingClientRect();
          const left = window.innerHeight - 16 - bottom;
          return { after: Math.abs(bottom - last.bottom) <= 2, full: left >= -1 && left < last.height + 2 };
        }),
      )
      .toEqual({ after: true, full: true });
  }
  // a few rows : it ends after them ; none : at the window's bottom
  const under = () => card.evaluate((c) => Math.round(window.innerHeight - c.getBoundingClientRect().bottom));
  await page.setViewportSize({ width: 1888, height: 941 });
  await tab(page, 'Failed jobs today').click();
  await expect(rowsOf(page)).toHaveCount(2);
  await expect
    .poll(() =>
      card.evaluate((c) => {
        const last = c.querySelector('tbody tr:last-child').getBoundingClientRect();
        return Math.abs(c.getBoundingClientRect().bottom - last.bottom) <= 2;
      }),
    )
    .toBe(true);
  expect(await under()).toBeGreaterThan(60);
  await tab(page, 'Jobs waiting for approval').click();
  await expect.poll(under).toBe(16);
});

test('a header sorts all the rows read, not only those shown', async ({ page }) => {
  // the last ones first : the shortest under the fold ; by their seconds, not their text
  const success = Array.from({ length: 60 }, (_, i) =>
    job(100 - i, `Form ${i}`, { start: ago(200 + i), end: ago(140 + 2 * i) }),
  );
  await serve(page, summary({ jobs: { ...summary().jobs, success } }));
  await page.goto('/observability/jobs/success');
  const header = (name) => page.locator('.af-today-tables th', { hasText: name });
  await expect(page.locator('.af-today-tables th .af-col-icons')).toHaveCount(7);
  const first = rowsOf(page).first().locator('td').nth(1);
  await expect(first).toHaveText('Form 0');
  const sort = async (name, order) => {
    await header(name).click();
    await page.getByRole('button', { name: order }).click();
  };
  await sort('Duration', 'Smallest first');
  await expect(first).toHaveText('Form 59');
  await sort('ID', 'Smallest first');
  await expect(first).toHaveText('Form 59');
  await sort('ID', 'Largest first');
  await expect(first).toHaveText('Form 0');
});

test('nothing run', async ({ page }) => {
  const today = { running: 0, paused: 0, approve: 0, success: 0, warning: 0, failed: 0 };
  const jobs = { running: [], paused: [], approve: [], success: [], failed: [] };
  await serveRuns(page, []);
  await serve(page, summary({ today, jobs, runners: null, repositories: { pull: [], push: [] }, disk: null }));
  await page.goto('/observability/jobs');
  const tables = page.locator('.af-today-tables');
  await expect(tables).toContainText('There are no jobs scheduled for today.');
  for (const [name, says] of [
    ['Running jobs', 'There are no jobs running at the moment.'],
    ['Paused jobs', 'There are no paused jobs at the moment.'],
    ['Jobs waiting for approval', 'There are no jobs waiting for approval.'],
    ['Successful jobs today', 'No jobs have succeeded today.'],
    ['Failed jobs today', 'No jobs have failed today.'],
  ]) {
    await tab(page, name).click();
    await expect(tables).toContainText(says);
  }
});

for (const [path, open] of [
  ['', 'Jobs scheduled for today'],
  ['/failed', 'Failed jobs today'],
])
  test(`its grey copy while it loads : the tabs, the table and its rows where they come, ${open}`, async ({ page }) => {
    await page.setViewportSize({ width: 1888, height: 941 });
    let held = null;
    await page.route('**/api/v2/system/summary*', async (route) => {
      await held;
      await route.fulfill({ json: summary() }).catch(() => {});
    });
    await page.goto(`/observability/jobs${path}`);
    await expect(rowsOf(page)).toHaveCount(2);
    let release;
    held = new Promise((resolve) => (release = resolve));
    await page.reload();
    // each tab, the card, the columns and the first cell of each row : where they are
    const places = (heads, rows) =>
      page.evaluate(
        ([h, r]) =>
          ['.nav-link', '.card', h, r].flatMap((selector) =>
            [...document.querySelectorAll(`.af-today-tables ${selector}`)].map((el) => {
              const { left, top } = el.getBoundingClientRect();
              return [Math.round(left), Math.round(top)];
            }),
          ),
        [heads, rows],
      );
    await expect(page.locator('.af-skeleton .af-today-tables .nav-link.active')).toContainText(open);
    const grey = await places('.af-sk-grid-head > *', '.af-sk-grid-row:not(.af-sk-grid-head) > :first-child');
    release();
    await expect(rowsOf(page)).toHaveCount(2);
    const real = await places('thead th', 'tbody td:first-child');
    expect(grey).toHaveLength(real.length);
    // (a pixel or two : a border shared by two rows)
    const moved = grey.map(([x, y], i) => Math.max(Math.abs(x - real[i][0]), Math.abs(y - real[i][1])));
    expect(Math.max(...moved)).toBeLessThanOrEqual(2);
  });

test('another day : its jobs that ended, the cards of today only disabled', async ({ page }) => {
  const asked = [];
  await page.route('**/api/v2/system/summary*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push([query.get('since'), query.get('until')]);
    const { today, jobs } = summary();
    return route.fulfill({
      json: query.has('until')
        ? {
            ...{ since: query.get('since'), kept: '2024-05-01T00:00:00.000Z' },
            today: { running: 0, paused: 0, approve: 0, success: 0, warning: 0, failed: 1 },
            jobs: { ...jobs, running: [], paused: [], success: [], failed: [job(3, 'Old one')] },
          }
        : summary({ today, kept: '2024-05-01T00:00:00.000Z' }),
    });
  });
  await page.goto('/observability/jobs');
  await expect(page.locator('a.af-today-tile')).toHaveCount(6);
  // the years since the oldest job
  const year = page.getByLabel('Year');
  const now = new Date().getFullYear();
  await expect(year.locator('option')).toHaveText(Array.from({ length: now - 2023 }, (_, i) => String(now - i)));
  await year.selectOption('2025');
  await page.getByLabel('Month').selectOption({ label: 'March' });
  await page.getByLabel('Day', { exact: true }).selectOption('9');
  await expect(page).toHaveURL(/\/observability\/jobs\?day=2025-03-09$/);
  expect(asked.at(-1)).toEqual([new Date(2025, 2, 9).toISOString(), new Date(2025, 2, 10).toISOString()]);
  await expect(page.locator('.af-today-tile')).toHaveText([
    /scheduled for today\s*–/,
    /Running jobs\s*–/,
    /Paused jobs\s*–/,
    /waiting for approval\s*–/,
    /^\s*Successful jobs\s*0\s*$/,
    /^\s*Failed jobs\s*1\s*$/,
  ]);
  await expect(page.locator('.af-today-disabled')).toHaveCount(4);
  await expect(page.locator('.af-today-tables a.nav-link.disabled')).toHaveCount(4);
  // a card keeps the day, so does a reload
  await tile(page, 'Failed jobs').click();
  await expect(page).toHaveURL(/\/jobs\/failed\?day=2025-03-09$/);
  await page.reload();
  await expect(rowsOf(page)).toHaveText([/Old one/]);
  await tab(page, 'Successful jobs').click();
  await expect(page.locator('.af-today-tables')).toContainText('No jobs succeeded that day.');
  // the address of a tab it does not have : the first it has
  await page.goto('/observability/jobs/running?day=2025-03-09');
  await expect(page.locator('.af-today-tile.active')).toContainText('Successful jobs');
});

test('back to today : all its cards again', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/jobs?day=2020-02-01');
  await expect(page.locator('.af-today-disabled')).toHaveCount(4);
  const today = new Date();
  await page.getByLabel('Year').selectOption(String(today.getFullYear()));
  await page.getByLabel('Month').selectOption(String(today.getMonth() + 1));
  await page.getByLabel('Day', { exact: true }).selectOption(String(today.getDate()));
  await expect(page).toHaveURL(/\/observability\/jobs$/);
  await expect(page.locator('a.af-today-tile')).toHaveCount(6);
  await expect(tile(page, 'Jobs scheduled for today')).toContainText('2');
});
