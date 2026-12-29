// The History button of a form : its panel's figures and runs, and where they lead.
import { test, expect, signIn } from './fixtures.mjs';

const history = (more = {}) => ({ usual: 360, days: 30, runs: 33, succeeded: 32, last: [], ...more });
const run = (id, status, minutes, user = 'admin') => ({
  id,
  status,
  start: new Date(Date.now() - 3600000).toISOString(),
  end: new Date(Date.now() - 3600000 + minutes * 60000).toISOString(),
  user,
  user_type: 'local',
  paused_seconds: 0,
  ran_before_pause: null,
});

/**
 * Opens a form whose history is the one given, and its History panel.
 *
 * Args:
 *   page (Page): the page.
 *   answer (object): the history.
 *
 * Returns:
 *   Promise<Locator>: the panel.
 */
async function openHistory(page, answer) {
  await page.route('**/api/v2/job/form-history?*', (route) => route.fulfill({ json: answer }));
  await signIn(page);
  await page.goto('/');
  const link = page.locator('a[href^="/form/"]').first();
  await link.waitFor();
  await page.goto(await link.getAttribute('href'));
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const panel = page.locator('.af-form-history');
  await expect(panel).toBeVisible();
  return panel;
}

test('the usual time, the success rate and the last runs, each leading to its job', async ({ page }) => {
  const panel = await openHistory(page, history({ last: [run(9001, 'success', 6), run(9000, 'failed', 2, 'jdoe')] }));
  await expect(panel).toContainText('about 6 min');
  await expect(panel).toContainText('97% (32 of 33 runs succeeded in the last 30 days)');
  const runs = panel.locator('.af-form-history-run');
  await expect(runs).toHaveCount(2);
  await expect(runs.first()).toHaveAttribute('href', '/jobs/9001');
  // who ran it, only for another user's
  await expect(runs.first()).not.toContainText('admin');
  await expect(runs.nth(1)).toContainText('jdoe');
  // open beside the extravars, closed by its button
  await page.getByRole('button', { name: 'Extravars', exact: true }).click();
  await expect(page.locator('.af-form-extravars')).toBeVisible();
  // pressed while its card is shown, its words readable on the fill
  const pressed = page.getByRole('button', { name: 'Extravars', exact: true });
  await page.mouse.move(0, 0);
  await expect(pressed).toHaveAttribute('aria-pressed', 'true');
  await expect(pressed).toHaveCSS('color', 'rgb(248, 249, 250)');
  await expect(pressed).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(panel).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(panel).toBeHidden();
});

test('all its runs in the jobs, searched by its name', async ({ page }) => {
  const panel = await openHistory(page, history({ last: [run(9001, 'success', 6)] }));
  await panel.getByRole('link', { name: 'See all runs in Jobs' }).click();
  await expect(page).toHaveURL(/\/jobs\/all\?search=/);
  await expect(page.locator('.af-search input').first()).not.toHaveValue('');
});

test('a usual time under a minute is said in numbers', async ({ page }) => {
  const panel = await openHistory(page, history({ usual: 2, last: [run(9001, 'success', 0)] }));
  await expect(panel).toContainText('< 1 minute');
});

test('a form that has not run says so', async ({ page }) => {
  const panel = await openHistory(page, history({ usual: null, runs: 0, succeeded: 0 }));
  await expect(panel).toContainText('This form has not run yet.');
});
