// Settings > System > Security : the settings that keep the instance safe, out of General.
import { test, expect, signIn } from './fixtures.mjs';

test('its tabs, each with its settings, and General without them', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/general');
  const tabs = page.locator('.nav-tabs .nav-link');
  await expect(tabs).toHaveText(['Server', 'Database', 'Retention', 'Backups', 'Jobs', 'Git', 'YTT', 'Logging']);
  await expect(page.getByText('HTTP port')).toBeVisible();
  await expect(page.getByText('Enable HTTPS')).toHaveCount(0);

  // from one to the other by the menu : each its own tabs
  await page.locator('a[href$="/settings/security"]').first().click();
  await expect(tabs).toHaveText(['Sign-in', 'Sessions', 'Web', 'Expressions', 'Launches', 'Secrets']);
  await expect(page.getByText('Minimum password length')).toBeVisible();
  await tabs.filter({ hasText: 'Web' }).click();
  await expect(page).toHaveURL(/\/settings\/security\/web$/);
  await expect(page.getByText('Enable HTTPS')).toBeVisible();
  await expect(page.getByText('Minimum password length')).toBeHidden();
});

test('the search finds a setting in every tab', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/security');
  await page.locator('.af-search input').first().fill('regex');
  await expect(page.getByText('Extravars to mask (regex)')).toBeVisible();
  await expect(page.getByText('Minimum password length')).toHaveCount(0);
});
