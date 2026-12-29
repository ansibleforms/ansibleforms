// Settings > System > Jobs and Security : how the jobs run, and what keeps the instance safe, out of General.
import { test, expect, signIn } from './fixtures.mjs';

test('its tabs, each with its settings, and General without them', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/general');
  const tabs = page.locator('.nav-tabs .nav-link');
  await expect(tabs).toHaveText(['Server', 'Database', 'Retention', 'Backups', 'Git', 'YTT', 'Logging']);
  await expect(page.getByText('HTTP port')).toBeVisible();
  await expect(page.getByText('Request header size limit (bytes)')).toHaveCount(0);
  await expect(page.getByText('Enable HTTPS')).toHaveCount(0);

  // ytt's help : its project's address is a link, in a new tab
  await tabs.filter({ hasText: 'YTT' }).click();
  const project = page.getByRole('link', { name: 'https://github.com/carvel-dev/ytt' });
  await expect(project).toBeVisible();
  await expect(project).toHaveAttribute('target', '_blank');

  // the two backup retentions, told apart : one in days, one a number of backups
  await tabs.filter({ hasText: 'Retention' }).click();
  await expect(page.getByText('Designer backups kept (days)')).toBeVisible();
  await expect(page.getByText('Nightly backups kept (number)')).toBeVisible();

  // the log's time zone is picked, not typed
  await tabs.filter({ hasText: 'Logging' }).click();
  const zone = page.locator('.af-env-field', { hasText: 'Log time zone' }).locator('select');
  await expect(zone).toHaveValue('UTC');
  await expect(zone.locator('option[value="Europe/Madrid"]')).toHaveCount(1);

  // from one to the other by the menu : each its own tabs
  await page.locator('.af-sidebar a[href$="/settings/jobs"]').click();
  await expect(tabs).toHaveText(['Runs', 'Limits', 'Folders', 'Uploads', 'AWX']);
  await expect(page.locator('h1, h2, h3, h4').first()).toContainText('Jobs');
  // how long a job may wait, for someone or for its runner
  await tabs.filter({ hasText: 'Limits' }).click();
  await expect(page.getByText('Approval time limit (hours)')).toBeVisible();
  await expect(page.getByText('Wait for a busy or disconnected runner (minutes)')).toBeVisible();
  await tabs.filter({ hasText: 'Folders' }).click();
  await expect(page).toHaveURL(/\/settings\/jobs\/folders$/);
  await expect(page.getByText('Forms folder', { exact: true })).toBeVisible();

  await page.locator('a[href$="/settings/security"]').first().click();
  await expect(tabs).toHaveText(['Sign-in', 'Tokens', 'HTTPS', 'Headers', 'Expressions', 'Secrets']);
  await expect(page.getByText('Minimum password length')).toBeVisible();
  await tabs.filter({ hasText: 'HTTPS' }).click();
  await expect(page).toHaveURL(/\/settings\/security\/https$/);
  await expect(page.getByText('Enable HTTPS')).toBeVisible();
  await expect(page.getByText('Trusted reverse proxies')).toBeHidden();
  await tabs.filter({ hasText: 'Headers' }).click();
  await expect(page).toHaveURL(/\/settings\/security\/headers$/);
  await expect(page.getByText('Trusted reverse proxies')).toBeVisible();
  await expect(page.getByText('Request header size limit (bytes)')).toBeVisible();
  await expect(page.getByText('Minimum password length')).toBeHidden();
});

test('the search finds a setting in every tab', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs');
  await page.locator('.af-search input').first().fill('regex');
  await expect(page.getByText('Extravars to mask (regex)')).toBeVisible();
  await expect(page.getByText('Forms folder', { exact: true })).toHaveCount(0);
});
