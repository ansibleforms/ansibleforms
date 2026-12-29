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
  await expect(page.getByText('Runner wait time limit (minutes)')).toBeVisible();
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

test('the user fields sent to a playbook are ticked in a dropdown, All first', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs');
  const field = page.locator('.af-env-field', { hasText: 'User fields in the extravars' });
  const button = field.locator('button.form-select');
  await button.click();
  await field.getByLabel('All', { exact: true }).check();
  await expect(button).toHaveText('All');
  await field.getByLabel('groups', { exact: true }).uncheck();
  // the menu stays open for the next one
  await field.getByLabel('options', { exact: true }).uncheck();
  await expect(button).toHaveText('id, username, displayName, email, type, directory, roles');
  await field.getByLabel('All', { exact: true }).check();
  await expect(button).toHaveText('All');
  await field.getByLabel('All', { exact: true }).uncheck();
  await expect(button).toHaveText('None');
  await field.getByLabel('username', { exact: true }).check();
  // saved, and there after a reload
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
  await page.reload();
  await expect(button).toHaveText('username');
  // the default again, for the next run
  await button.click();
  await field.getByLabel('All', { exact: true }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
});

test('the extravars to mask are ticked too, and one of your own can be added', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs');
  const field = page.locator('.af-env-field', { hasText: 'Extravars to mask' });
  const button = field.locator('button.form-select');
  const add = field.getByRole('button', { name: 'Add name' });
  const other = field.getByLabel('Another name');
  await expect(button).toHaveText('password, secret, token');
  await button.click();
  await field.getByLabel('api_key', { exact: true }).check();
  await expect(add).toBeDisabled();
  await other.fill('(');
  await expect(add).toBeDisabled();
  await other.fill('pin_code');
  await add.click();
  await expect(button).toHaveText('password, secret, token, api_key, pin_code');
  await expect(other).toHaveValue('');
  // saved, and there after a reload ; Save closed the menu
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
  await page.reload();
  await expect(button).toHaveText('password, secret, token, api_key, pin_code');
  // the last one ticked stays
  await button.click();
  for (const name of ['api_key', 'pin_code', 'secret', 'token'])
    await field.getByLabel(name, { exact: true }).uncheck();
  await expect(field.getByLabel('password', { exact: true })).toBeDisabled();
  // the default again, for the next run
  await field.getByLabel('secret', { exact: true }).check();
  await field.getByLabel('token', { exact: true }).check();
  await expect(button).toHaveText('password, secret, token');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
});
