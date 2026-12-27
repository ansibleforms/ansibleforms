// Observability > Connections : whether the runners and the builders keep up, each page its own. They are
// this file's own, served to the page in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const one = (id, name, kind, more = {}) => ({
  id,
  name,
  description: null,
  kind,
  state: 'connected',
  maxJobs: 4,
  unlimited: false,
  running: 1,
  waiting: 0,
  full: false,
  ended: 0,
  failed: 0,
  history: [
    { at: new Date(Date.now() - 15000).toISOString(), jobs: 0 },
    { at: new Date().toISOString(), jobs: 1 },
  ],
  ...more,
});

test('the runners on one page, the builders on the other', async ({ page }) => {
  await signIn(page);
  let runners = [one(1, 'dmz', 'rte', { running: 4, waiting: 2, full: true }), one(2, 'forge', 'builder')];
  await page.route('**/api/v2/system/capacity*', (route) => route.fulfill({ json: { everySeconds: 15, runners } }));
  const cards = page.locator('.af-gauge-cards > .card');
  await page.goto('/observability/runners');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('dmz');
  await expect(cards).toContainText('Full');
  // to the other page by the menu : the same view, of the builders
  await page.locator('.af-sidebar .nav-link', { hasText: 'Builders' }).click();
  await expect(page).toHaveURL(/\/observability\/builders$/);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('forge');
  runners = [];
  await page.reload();
  await expect(page.getByText('No builder is enabled.')).toBeVisible();
});
