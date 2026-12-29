// The jobs list, read a page at a time : the page asks the server for each search, order, filter and
// page, and holds only the rows shown. The jobs are this file's own, served in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const JOBS = Array.from({ length: 64 }, (_, i) => ({
  id: 64 - i,
  form: i % 2 ? 'Deploy web' : 'Restart web',
  job_type: i === 1 ? 'multistep' : 'ansible',
  status: i % 8 === 0 ? 'failed' : 'success',
  start: '2026-12-20T10:00:00.000Z',
  end: '2026-12-20T10:02:05.000Z',
  user: 'admin',
  user_type: 'local',
}));
const STEP = { ...JOBS[1], id: 900, parent_id: 63, target: 'Copy files', job_type: 'ansible' };
const counts = { failed: 8, success: 56 };
const rows = (page) => page.locator('.custom-table tbody tr');
const header = (page, name) => page.locator('.custom-table th', { hasText: name });

/**
 * Serves the list : what is asked, kept in order.
 *
 * Args:
 *   page (Page): the page.
 *
 * Returns:
 *   Promise<object[]>: the questions, each its parameters.
 */
async function serve(page) {
  const asked = [];
  await page.route('**/api/v2/job/counts*', (route) => route.fulfill({ json: counts }));
  await page.route('**/api/v2/job/list*', (route) => {
    const q = Object.fromEntries(new URL(route.request().url()).searchParams);
    asked.push(q);
    const hidden = JSON.parse(q.filters || '{}').form?.hidden || [];
    let found = JOBS.filter(
      (j) =>
        (!q.status || j.status === q.status) &&
        (!q.search || j.form.toLowerCase().includes(q.search.toLowerCase())) &&
        !hidden.includes(j.form),
    );
    if (q.sort === 'id' && q.dir === 'asc') found = [...found].reverse();
    const limit = Number(q.limit);
    const place = q.find ? found.findIndex((j) => String(j.id) === q.find) : -1;
    const at = place >= 0 ? place : Math.min(Number(q.offset), Math.max(found.length - 1, 0));
    const offset = Math.floor(at / limit) * limit;
    const records = found.slice(offset, offset + limit);
    route.fulfill({
      json: {
        total: found.length,
        selectable: found.length,
        limit,
        offset,
        records,
        steps: records.some((j) => j.id === 63) ? [STEP] : [],
      },
    });
  });
  await page.route('**/api/v2/job/list/values/form*', (route) =>
    route.fulfill({ json: { values: ['Restart web', 'Deploy web'] } }),
  );
  await page.route('**/api/v2/job/list/selectable*', (route) => route.fulfill({ json: { records: JOBS } }));
  return asked;
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => (document.cookie = 'pagination_jobs_perPage=10; path=/'));
});

test('pages, sorts, searches and filters on the server', async ({ page }) => {
  const asked = await serve(page);
  await page.goto('/jobs/all');
  await expect(rows(page)).toHaveCount(10);
  await expect(page.locator('.af-table-count')).toHaveText('1-10 of 64');
  // one read for the first page, not one more once the pager is drawn
  expect(asked).toHaveLength(1);
  // the next page
  await page.locator('.page-link', { hasText: /^\s*7\s*$/ }).click();
  await expect(page.locator('.af-table-count')).toHaveText('61-64 of 64');
  await expect(rows(page)).toHaveCount(4);
  // a search goes back to the first page of what it finds
  await page.locator('.af-table-search input').fill('deploy');
  await expect(page.locator('.af-table-count')).toHaveText('1-10 of 32');
  await expect(rows(page).first()).toContainText('Deploy web');
  await page.locator('.af-table-search input').fill('');
  await expect(page.locator('.af-table-count')).toHaveText('1-10 of 64');
  // an order
  await header(page, 'ID').click();
  await page.locator('.af-col-menu .dropdown-item').first().click();
  await expect(rows(page).first()).toContainText('Deploy web');
  expect(asked.at(-1)).toMatchObject({ sort: 'id', dir: 'asc', offset: '0' });
  // a column's values, one unticked
  await header(page, 'Form').click();
  await page.locator('.af-col-value', { hasText: 'Deploy web' }).locator('input').click();
  await expect(page.locator('.af-table-count')).toHaveText('1-10 of 32');
  await expect(rows(page).first()).toContainText('Restart web');
});

test('the menu counts every job, a status filters the list', async ({ page }) => {
  await serve(page);
  await page.goto('/jobs/all');
  const failed = page.locator('aside, .af-sidebar, nav').locator('a, button, li', { hasText: 'Failed' }).last();
  await expect(failed).toContainText('8');
  await failed.click();
  await expect(page).toHaveURL(/\/jobs\/failed$/);
  await expect(page.locator('.af-table-count')).toHaveText('1-8 of 8');
});

test("a multistep job's steps unfold, and Select all ticks the jobs of every page", async ({ page }) => {
  await serve(page);
  await page.goto('/jobs/all');
  await rows(page).nth(1).locator('.af-jobs-expand').click();
  await expect(rows(page)).toHaveCount(11);
  await expect(rows(page).nth(2)).toContainText('Copy files');
  await page.getByRole('button', { name: /Select all.*64/ }).click();
  await expect(page.getByText('64 selected')).toBeVisible();
  await page.locator('.page-link', { hasText: /^\s*2\s*$/ }).click();
  await expect(rows(page).first().locator('input')).toBeChecked();
});

test('back from a job, the list opens on the page that holds it', async ({ page }) => {
  const asked = await serve(page);
  await page.route('**/api/v2/job/30?*', (route) => route.fulfill({ json: { ...JOBS[34], output: '' } }));
  await page.route('**/api/v2/job/30', (route) => route.fulfill({ json: { ...JOBS[34], output: '' } }));
  await page.goto('/jobs/30');
  await expect(page.locator('.af-job-facts')).toBeVisible();
  // a job's page does not read the list
  expect(asked).toHaveLength(0);
  await page.goBack().catch(() => {});
  await page.goto('/jobs/30');
  await page.locator('.breadcrumb a, h1 a, h2 a', { hasText: 'Jobs' }).first().click();
  await expect(page.locator('.af-table-count')).toHaveText('31-40 of 64');
  await expect(page.locator('.table-selected')).toContainText('30');
});
