// An address the app no longer has is not found, the address kept : no redirect from it.
import { test, expect, signIn } from './fixtures.mjs';

test('old addresses are not found, those of today open their tab', async ({ page }) => {
  await signIn(page);
  for (const old of [
    '/settings/jobs/folders',
    '/settings/jobs/runs',
    '/settings/environment',
    '/settings/sso/providers',
    '/observability/server-log/log',
    '/profile/settings',
  ]) {
    await page.goto(old);
    await expect(page.getByText('404').first(), old).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${old}$`));
  }
  for (const [address, setting] of [
    ['/settings/general/folders', 'Categories folder'],
    ['/settings/jobs/output', 'Job output filter'],
    ['/settings/jobs/limits', 'Approval time limit (hours)'],
    ['/settings/security/tokens', 'API token'],
  ]) {
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`${address}$`));
    await expect(page.locator('.af-env-field:visible', { hasText: setting }).first(), address).toBeVisible();
  }
});
