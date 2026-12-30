// Observability > Overview > Summary : the instance at a glance. What it says is this file's own, served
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
  failures: [
    {
      id: 11,
      form: 'Cleanup',
      end: ago(60),
      user: 'admin',
      user_type: 'local',
      hosts: ['web02', 'web04'],
      error: 'The mirror of web02 is down',
    },
    { id: 7, form: 'Deploy', end: ago(3000), user: 'ann', user_type: 'ldap', hosts: [], error: '' },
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
// the last minutes of today (on the clock the times are shown in : UTC, unless picked) : still ahead,
// whenever the test runs
const tonight = (second) => new Date(new Date().setUTCHours(23, 59, second, 0)).toISOString();
const run = (id, next_run) => ({ id, name: `Schedule ${id}`, form: 'Cleanup', next_run });
const serveRuns = (page, records) =>
  page.route('**/api/v2/schedule/upcoming*', (route) => route.fulfill({ json: { count: records.length, records } }));
const serveChecks = (page, checks) => page.route('**/api/v2/health', (route) => route.fulfill({ json: { checks } }));
// (not the chart's own table, for a screen reader)
const failures = (page) => page.locator('.af-summary .af-table tbody tr');
const tile = (page, status) => page.locator('.af-today-tile', { hasText: status });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await serveChecks(page, []);
  await serveRuns(page, [run(1, tonight(58)), run(1, tonight(59))]);
});

test('the header leads to it, and Refresh reads it again', async ({ page }) => {
  await page.goto('/jobs/all');
  // the jobs read : a click while the page still opens is lost, whatever the link
  await expect(page.locator('table tbody tr').first()).toBeVisible();
  await page.locator('nav').getByRole('link', { name: 'Observability', exact: true }).first().click();
  await expect(page).toHaveURL(/\/observability\/summary$/);
  await expect(page.locator('a.af-today-tile')).toHaveCount(6);
  const read = page.waitForResponse((r) => r.url().includes('/system/summary?since='));
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect((await read).status()).toBe(200);
});

test('what needs attention, and the numbers of today', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  const attention = page.locator('.af-summary > .af-notice');
  await expect(attention.locator('li')).toHaveText([
    /^Not connected\s*awx-prod$/,
    /^Repositories with a failed pull\s*forms, playbooks$/,
    /^Repository with a failed push\s*forms$/,
    /^Disk almost full\s*91 %$/,
  ]);
  await expect(tile(page, 'Failed jobs today')).toContainText('2');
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
  await page.goto('/observability/summary');
  const lines = page.locator('.af-summary > .af-notice li');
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
  await expect(page).toHaveURL(/\/observability\/status$/);
});

test('what needs attention opens its page', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  await page.locator('.af-summary > .af-notice li', { hasText: 'Not connected' }).click();
  await expect(page).toHaveURL(/\/observability\/topology$/);
  // beside the lines, the first one's page
  await page.goto('/observability/summary');
  await page.locator('.af-notice-head').click();
  await expect(page).toHaveURL(/\/observability\/topology$/);
});

test('what needs attention closes, until the page is entered or loaded again', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  const notice = page.locator('.af-summary > .af-notice');
  const close = notice.getByRole('button', { name: 'Close', exact: true });
  // not a click on the notice, which opens a page
  await close.click();
  await expect(notice).toHaveCount(0);
  await expect(page).toHaveURL(/\/observability\/summary$/);
  // still closed when it is read again
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(notice).toBeVisible();
  // by the keyboard, then another page and back
  await close.press('Enter');
  await expect(notice).toHaveCount(0);
  await failures(page).first().click();
  await expect(page).toHaveURL(/\/jobs\/11$/);
  await page.goBack();
  await expect(notice).toBeVisible();
});

test("a number opens its tab of the day's jobs, and Back returns", async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  await tile(page, 'Failed jobs today').click();
  await expect(page).toHaveURL(/\/observability\/jobs\/failed$/);
  await expect(page.locator('.af-today-tile.active')).toContainText('Failed jobs today');
  await page.goBack();
  await expect(page).toHaveURL(/\/observability\/summary$/);
});

test('the runs of the period : the chart, the figures against the one before', async ({ page }) => {
  const day = 24 * 60;
  const form = (succeeded, failed) => ({
    ...{ form: 'Deploy', runs: succeeded + failed, succeeded, failed, aborted: 0, rejected: 0, abandoned: 0 },
    ...{ seconds: 60, timed: 1, longest: 60, waited: 0, waits: 0, users: 1, topUser: null, last: ago(60) },
  });
  await page.route('**/api/v2/system/form-runs*', (route) => {
    const previous = new URL(route.request().url()).searchParams.has('to');
    const hour = { at: new Date().toISOString(), form: 'Deploy', succeeded: 9, failed: 1 };
    return route.fulfill({
      json: {
        from: ago(7 * day),
        since: ago(60 * day),
        hours: previous ? [] : [{ ...hour, aborted: 0, rejected: 0, abandoned: 0 }],
        forms: [previous ? form(4, 1) : form(9, 1)],
      },
    });
  });
  await page.goto('/observability/summary');
  await expect(page.locator('.af-summary-figures > div')).toHaveText([
    /Runs\s*10\s*\+100%/,
    /Success rate\s*90%\s*\+10 pts/,
    /Failed runs\s*1\s*0%/,
  ]);
  // today by its hours
  await expect(page.locator('.af-summary .af-days-day')).toHaveCount(24);
  await page.locator('select.af-period').selectOption('kept');
  await expect(page.locator('.af-summary .af-days-day')).not.toHaveCount(24);
  // a day shows its own numbers and its own failures : read for that day alone
  const read = page.waitForRequest((r) => /\/system\/summary\?since=/.test(r.url()));
  await page.locator('.af-summary .af-days-day').last().click();
  // (on the clock the times are shown in : UTC, unless picked)
  const midnight = new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString();
  expect(new URL((await read).url()).searchParams.get('since')).toBe(midnight);
  await expect(page.locator('.af-summary .af-days-picked')).toHaveCount(1);
  // another click beside : the period again
  const again = page.waitForRequest((r) => /\/system\/summary\?since=/.test(r.url()));
  await page.locator('.af-summary-figures').click();
  expect(new URL((await again).url()).searchParams.get('since')).not.toBe(midnight);
  // its title leads to the runs of the same period ; nowhere without that page
  const title = page.locator('.af-summary h6 a', { hasText: /^\s*Last \d+ days\s*$/ });
  if (await title.count()) {
    await title.click();
    await expect(page).toHaveURL(/\/observability\/form-runs\?period=kept$/);
  }
});

test('the runners and the server : a card each, leading to its page', async ({ page }) => {
  const runner = (id, state, running, waiting) => ({
    id,
    name: `r${id}`,
    kind: 'rte',
    state,
    running,
    waiting,
    history: [],
  });
  await page.route('**/api/v2/system/capacity*', (route) =>
    route.fulfill({
      json: {
        everySeconds: 15,
        runners: [
          runner(1, 'connected', 2, 1),
          runner(2, 'down', 0, 0),
          runner(3, 'off', 0, 0),
          { ...runner(4, 'connected', 5, 0), kind: 'builder' },
        ],
      },
    }),
  );
  await page.route('**/api/v2/system/resources*', (route) =>
    route.fulfill({
      json: {
        everySeconds: 5,
        cpu: { usedPercent: 12.5, cores: 8, load: [0, 0, 0] },
        memory: { usedPercent: 90, usedBytes: 9e9, totalBytes: 1e10 },
        disk: null,
        history: [],
      },
    }),
  );
  await page.goto('/observability/summary');
  const cards = page.locator('.af-summary-system .af-gauge-card');
  await expect(cards).toHaveText([
    /Runners\s*Disconnected\s*1 \/ 2\s*Running: 2\s*Waiting: 1/,
    /Compute\s*12\.5%\s*Cores: 8/,
    /Memory\s*High\s*90%/,
    /Storage\s*–\s*Unknown/,
  ]);
  for (const [name, address] of [
    ['Runners', '(runners|topology)'],
    ['Storage', '(storage|resources)'],
  ]) {
    await page.goto('/observability/summary');
    await cards.getByRole('link', { name }).click();
    await expect(page).toHaveURL(new RegExp(`/observability/${address}$`));
  }
});

test('the last failures : when, which form, why, and their job', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  await expect(failures(page)).toHaveText([
    /Cleanup\s*web02, web04\s*The mirror of web02 is down\s*admin \(local\)\s*11/,
    /Deploy\s*–\s*–\s*ann \(ldap\)\s*7/,
  ]);
  // its table under its title, not over it
  const card = page.locator('.af-summary .card', { hasText: 'Latest failures' });
  const [title, table] = [await card.locator('h6').boundingBox(), await card.locator('.af-table-frame').boundingBox()];
  expect(table.y).toBeGreaterThanOrEqual(title.y + title.height);
  await failures(page).first().click();
  await expect(page).toHaveURL(/\/jobs\/11$/);
  await serve(page, summary({ failures: [] }));
  await page.goto('/observability/summary');
  await expect(failures(page)).toHaveText([/No jobs failed in this period\./]);
});

test('the search keeps what has the text typed, in every part', async ({ page }) => {
  await serve(page, summary());
  await page.goto('/observability/summary');
  const search = page.locator('.af-title-controls input').first();
  await expect(failures(page)).toHaveCount(2);
  await search.fill('mirror');
  await expect(failures(page)).toHaveText([/The mirror of web02/]);
  await expect(page.locator('.af-summary > *')).toHaveCount(1);
  await search.fill('awx-prod');
  await expect(page.locator('.af-summary > .af-notice li')).toHaveText([/awx-prod/]);
  await search.fill('compute');
  await expect(page.locator('.af-summary .af-gauge-card')).toHaveCount(1);
  await search.fill('nothing like it');
  await expect(page.locator('.af-summary')).toHaveCount(0);
  await expect(page.locator('main')).toContainText('nothing like it');
  await search.fill('');
  await expect(failures(page)).toHaveCount(2);
});
