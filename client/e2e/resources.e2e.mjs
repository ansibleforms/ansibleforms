// Observability > Overview > Resources : what the server uses, as its cards show it. The numbers are this
// file's own, served to the page in place of the server's, except in the first test.
import { test, expect, signIn } from './fixtures.mjs';

const GB = 1073741824;
const sampleAt = (secondsAgo, cpu) => ({ at: new Date(Date.now() - secondsAgo * 1000).toISOString(), cpu, memory: 50 });
const resources = (more = {}) => ({
  everySeconds: 5,
  cpu: { usedPercent: 12, cores: 2, limited: true },
  memory: { usedBytes: GB, totalBytes: 2 * GB, usedPercent: 50, limited: true },
  disk: {
    path: '/app/persistent/backups',
    totalBytes: 100 * GB,
    usedBytes: 96 * GB,
    freeBytes: 4 * GB,
    usedPercent: 96,
  },
  history: [sampleAt(10, 10), sampleAt(5, 12)],
  ...more,
});
const cards = (page) => page.locator('.af-resources > .card');

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('the server measures its own, and Refresh measures again', async ({ page }) => {
  await page.goto('/observability/resources');
  await expect(cards(page)).toHaveCount(3);
  await expect(cards(page).nth(1)).toContainText(/[1-9]\d* %/);
  const fresh = page.waitForResponse((r) => r.url().includes('/system/resources?fresh=true'));
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect((await fresh).status()).toBe(200);
});

test('each card says how much is used, and when it is too much', async ({ page }) => {
  await page.route('**/api/v2/system/resources*', (route) => route.fulfill({ json: resources() }));
  await page.goto('/observability/resources');
  await expect(cards(page).nth(0)).toContainText('12 %');
  await expect(cards(page).nth(1)).toContainText('1 GB of 2 GB used');
  await expect(cards(page).nth(2)).toContainText('Very high');
  await expect(cards(page).nth(2)).toContainText('/app/persistent/backups');
  // the chart read under the pointer
  await page.locator('.af-usage-plot').first().hover();
  await expect(page.locator('.af-usage-tip')).toBeVisible();
  // the search leaves the cards that have its text
  await page.locator('.af-title-controls input').first().fill('free');
  await expect(cards(page)).toHaveCount(1);
});

test('a server just started, its disk not read', async ({ page }) => {
  const json = resources({ cpu: { usedPercent: null, cores: 2, limited: false }, disk: null, history: [] });
  await page.route('**/api/v2/system/resources*', (route) => route.fulfill({ json }));
  await page.goto('/observability/resources');
  await expect(cards(page).nth(0)).toContainText('Measuring…');
  await expect(cards(page).nth(2)).toContainText('Unknown');
});
