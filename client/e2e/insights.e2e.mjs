// Observability > Insights > Host failures and Host changes : the same table, each its own column. What
// they show is this file's own, served to the page in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const at = new Date().toISOString();
const row = (more) => ({ job_id: 42, host: 'web1', at, form: 'Deploy', user: 'ann', user_type: 'local', ...more });

test("a host's failed tasks and why, one a row under its caret", async ({ page }) => {
  await signIn(page);
  const tasks = [
    { task: 'Install', module: 'apt', error: 'no such package', unreachable: false, at },
    { task: 'Start', module: 'service', error: 'not found', unreachable: false, at },
  ];
  await page.route('**/api/v2/system/host-failures*', (route) =>
    route.fulfill({ json: { from: at, more: false, failures: [row({ tasks })] } }),
  );
  await page.route('**/api/v2/system/host-changes*', (route) =>
    route.fulfill({
      json: { from: at, more: false, changes: [row({ approvers: ['bob (local)'], tasks: tasks.slice(0, 1) })] },
    }),
  );
  await page.goto('/observability/host-failures');
  const rows = page.locator('.card table:not(.visually-hidden table) tbody tr');
  await expect(rows.first()).toContainText('no such package, not found');
  // the figures : its failures, hosts, jobs and forms ; the chart's day, read with the keyboard
  await expect(page.locator('.af-insight-figure')).toHaveText(['2', '1', '1', '1']);
  await page.locator('.af-days-plot').press('ArrowRight');
  await expect(page.locator('.af-days-tip')).toContainText('Failed2');
  await rows.first().locator('button, [role="button"]').first().click();
  await expect(rows.filter({ hasText: 'Start (service)' }).filter({ hasNotText: 'no such package' })).toHaveCount(1);
  await page.locator('.af-sidebar .nav-link', { hasText: 'Host changes' }).click();
  await expect(rows.first()).toContainText('bob (local)');
  // a row is picked by a click ; its job's number opens the job
  await rows.first().getByText('Deploy').click();
  await expect(rows.first()).toHaveClass(/af-row-picked/);
  await rows.first().getByRole('link', { name: '42' }).click();
  await expect(page).toHaveURL(/\/jobs\/42/);
});

test('the statistics and the deliveries, for a period', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/system/notifications*', (route) =>
    route.fulfill({
      json: {
        from: at,
        more: false,
        notifications: ['sent', 'sent', 'sent', 'failed', 'skipped'].map((outcome, id) => ({
          id,
          created_at: at,
          channel: 'ops',
          type: 'mail',
          event: 'status',
          outcome,
          job_id: 70 + id,
          job_exists: outcome !== 'skipped',
        })),
      },
    }),
  );
  await page.goto('/observability/notifications?period=kept');
  await expect(page.locator('.af-insight-figure')).toHaveText(['5', '75%', '1', '1']);
  // a bar for each day kept, today the last
  const last = (await page.locator('.af-days-day').count()) - 1;
  expect(last).toBeGreaterThan(0);
  // the chart's table for a screen reader takes no room : no blank page under the content
  expect((await page.locator('.af-insight .visually-hidden:has(table)').boundingBox()).height).toBeLessThan(2);
  // the period, then the search
  const left = async (selector) => (await page.locator(`.af-title-controls ${selector}`).boundingBox()).x;
  expect(await left('.af-period')).toBeLessThan(await left('.af-table-search'));
  // a delivery, then a day, then all ; the job last, a link while it is kept
  const rows = page.locator('.card table:not(.visually-hidden table) tbody tr');
  await rows.nth(3).getByText('ops').click();
  await expect(page.locator('.af-insight-figure')).toHaveText(['1', '0%', '1', '0']);
  await page.locator('h6').click();
  await page.locator('.af-days-day').nth(last).click();
  await expect(page.locator('.af-insight-figure')).toHaveText(['5', '75%', '1', '1']);
  await expect(page.locator('.af-days-dimmed')).toHaveCount(last);
  await expect(
    page.locator('.card table:not(.visually-hidden table) thead th').filter({ hasText: /\S/ }).last(),
  ).toHaveText('Job');
  await expect(rows.getByRole('link')).toHaveText(['70', '71', '72', '73']);
  // none sent : 0%, not a dash
  await page.route('**/api/v2/system/notifications*', (route) =>
    route.fulfill({ json: { from: at, more: false, notifications: [] } }),
  );
  await page.goto('/observability/notifications');
  await expect(page.locator('.af-insight-figure')).toHaveText(['0', '0%', '0', '0']);
  await page.route('**/api/v2/system/form-runs*', (route) =>
    route.fulfill({ json: { from: at, hours: [], forms: [] } }),
  );
  await page.goto('/observability/form-runs');
  await expect(page.locator('.af-insight-figure').nth(1)).toHaveText('0%');
  await page.unroute('**/api/v2/system/form-runs*');
  await page.goto('/observability/form-runs?period=kept');
  await expect(page.locator('.af-insight-figure')).toHaveCount(5);
  // the colours of the jobs' badges
  for (const [i, tone] of ['red', 'green', 'amber', 'amber', 'grey'].entries())
    await expect(page.locator('.af-days-legend i').nth(i)).toHaveClass(`af-pill-${tone}`);
  await expect(page.locator('.af-days-legend')).toHaveText(/Failed\s*Succeeded\s*Aborted\s*Rejected\s*Abandoned/);
});

test('a day picked in the chart and a row picked in the table', async ({ page }) => {
  await signIn(page);
  // today, and the day before
  const before = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const task = (name, when) => ({ task: name, module: 'apt', error: 'no', unreachable: false, at: when });
  await page.route('**/api/v2/system/host-failures*', (route) =>
    route.fulfill({
      json: {
        from: before,
        more: false,
        failures: [
          row({ tasks: [task('Late', before), task('Now', at)] }),
          row({ job_id: 41, host: 'web2', at: before, tasks: [task('Old', before)] }),
        ],
      },
    }),
  );
  await page.goto('/observability/host-failures?period=kept');
  const rows = page.locator('.card table:not(.visually-hidden table) tbody tr');
  const figures = page.locator('.af-insight-figure');
  const days = page.locator('.af-days-day');
  await expect(figures).toHaveText(['3', '2', '2', '1']);
  const last = (await days.count()) - 1;
  await expect(page.locator('h6')).toHaveText(/^Failures: last \d+ days$/);
  // today : its row, with its task of today alone
  await days.nth(last).click();
  await expect(page.locator('h6')).toHaveText('Failures: today');
  await expect(figures).toHaveText(['1', '1', '1', '1']);
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toContainText('Late');
  await expect(page.locator('.af-days-dimmed')).toHaveCount(last);
  // another day, then away from both : all again
  await days.nth(last - 1).click();
  await expect(figures).toHaveText(['2', '2', '2', '1']);
  await page.locator('h6').click();
  await expect(rows).toHaveCount(2);
  await days.nth(last).click();
  // a day with nothing : an empty table
  await days.nth(1).click();
  await expect(figures).toHaveText(['0', '0', '0', '0']);
  await expect(rows).toHaveText([/No job has failed on a host in this period\./]);
  await page.locator('h6').click();
  await expect(figures).toHaveText(['3', '2', '2', '1']);
  // a row : its figures and its days, every row still there ; again, all
  await rows.nth(1).getByText('Deploy').click();
  await expect(rows.nth(1)).toHaveClass(/af-row-picked/);
  await expect(figures).toHaveText(['1', '1', '1', '1']);
  await expect(page.locator('.af-days-bar')).toHaveCount(1);
  await expect(rows).toHaveCount(2);
  // a sort keeps it
  await page.locator('th.af-col-head', { hasText: 'Host' }).first().click();
  await page.getByRole('button', { name: 'Sort A to Z' }).click();
  await expect(figures).toHaveText(['1', '1', '1', '1']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.af-days-bar')).toHaveCount(2);
  await expect(page.locator('.af-row-picked')).toHaveCount(0);
});

test('a day and a form of the runs', async ({ page }) => {
  await signIn(page);
  const form = (name, runs) => ({
    form: name,
    runs,
    succeeded: runs,
    failed: 0,
    aborted: 0,
    rejected: 0,
    abandoned: 0,
    seconds: 10 * runs,
    timed: runs,
    longest: 10,
    waited: 4 * runs,
    waits: runs,
    users: 1,
    topUser: { user: 'ann', user_type: 'local', runs },
    last: at,
  });
  const before = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  await page.route('**/api/v2/system/form-runs*', (route) => {
    // a day is read by itself : its start and its end
    const day = new URL(route.request().url()).searchParams.has('to');
    return route.fulfill({
      json: {
        from: before,
        hours: [
          { at, form: 'Deploy', succeeded: 2 },
          { at: before, form: 'Deploy', succeeded: 3 },
          { at: before, form: 'Backup', succeeded: 4 },
        ],
        forms: day ? [form('Deploy', 2)] : [form('Deploy', 5), form('Backup', 4)],
      },
    });
  });
  await page.goto('/observability/form-runs?period=kept');
  const rows = page.locator('.card table:not(.visually-hidden table) tbody tr');
  const runs = page.locator('.af-insight-figure').first();
  await expect(runs).toHaveText('9');
  await rows.nth(1).click();
  await expect(runs).toHaveText('4');
  await expect(page.locator('.af-days-bar')).toHaveCount(1);
  await page.locator('h6').click();
  await page.locator('.af-days-day').last().click();
  await expect(runs).toHaveText('2');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('.af-days-bar')).toHaveCount(2);
  await page.locator('h6').click();
  await expect(runs).toHaveText('9');
});

test('the figures against the period before, when all of it is kept', async ({ page }) => {
  await signIn(page);
  const ago = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const sent = (outcomes) =>
    outcomes.map((outcome, id) => ({ id, created_at: at, channel: 'ops', type: 'mail', event: 'status', outcome }));
  await page.route('**/api/v2/system/notifications*', (route) => {
    // the period before ends in the past
    const before = new URL(route.request().url()).searchParams.has('to');
    return route.fulfill({
      json: {
        from: at,
        // everything of the last 20 days : enough for today and yesterday, nothing is before all that is kept
        since: ago(20),
        more: false,
        notifications: sent(before ? ['sent', 'failed'] : ['sent', 'sent', 'sent', 'failed', 'skipped', 'skipped']),
      },
    });
  });
  await page.goto('/observability/notifications');
  await expect(page.locator('select.af-period')).toHaveValue('today');
  const versus = page.locator('.af-insight-versus');
  await expect(versus).toHaveText([
    /^\+200%\s*vs yesterday$/,
    /^\+25 pts\s*vs yesterday$/,
    /^0%\s*vs yesterday$/,
    /^\+2\s*vs yesterday$/,
  ]);
  // yesterday, up to the same time
  await expect(versus.nth(1)).toHaveAttribute('title', /^\w+ \d+, \d{4} \(00:00 – .+\): 50%$/);
  await expect(versus.nth(1).locator('.text-success')).toHaveCount(1);
  // an hour of it : the one of now has them all, any other none
  // (on the clock the times are shown in : UTC, unless picked)
  const hour = new Date(at).getUTCHours();
  await page.locator('.af-days-day').nth(hour).click();
  await expect(page.locator('.af-insight-figure').first()).toHaveText('6');
  await expect(versus).toHaveText(['', '', '', '']);
  await page
    .locator('.af-days-day')
    .nth((hour + 1) % 24)
    .click();
  await expect(page.locator('.af-insight-figure').first()).toHaveText('0');
  await page.keyboard.press('Escape');
  await expect(page.locator('.af-insight-figure').first()).toHaveText('6');
  // the period picked is in the address ; a day of it has none before it
  await page.locator('select.af-period').selectOption('kept');
  await expect(page).toHaveURL(/\?period=kept$/);
  await expect(versus).toHaveText(['–', '–', '–', '–']);
  await page.locator('.af-days-day').last().click();
  await expect(versus).toHaveText(['', '', '', '']);
});
