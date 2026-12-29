// Observability > Resources : what the server uses, as its pages show it. The numbers are this
// file's own, served to the page in place of the server's, except in the first test.
import { test, expect, signIn } from './fixtures.mjs';

const GB = 1073741824;
const sampleAt = (secondsAgo, cpu) => ({
  at: new Date(Date.now() - secondsAgo * 1000).toISOString(),
  cpu,
  memory: 50,
  appCpu: 3,
  thread: 96,
  appMemory: 12,
  heap: 6,
});
const resources = (more = {}) => ({
  everySeconds: 5,
  cpu: { usedPercent: 12, cores: 2, limited: true, load: [1, 2, 3] },
  memory: { usedBytes: GB, totalBytes: 2 * GB, usedPercent: 50, limited: true, swapBytes: 0 },
  process: {
    usedBytes: GB / 4,
    externalBytes: GB / 64,
    heapUsedBytes: GB / 8,
    heapTotalBytes: GB / 6,
    heapLimitBytes: 2 * GB,
    startedAt: new Date().toISOString(),
    node: 'v24.0.0',
  },
  history: [sampleAt(10, 10), sampleAt(5, 12)],
  ...more,
});
const cards = (page) => page.locator('.af-insight-figures > .card');

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('the server measures its own, and Refresh measures again', async ({ page }) => {
  await page.goto('/observability/compute');
  await expect(cards(page)).toHaveCount(4);
  const fresh = page.waitForResponse((r) => r.url().includes('/system/resources?fresh=true'));
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect((await fresh).status()).toBe(200);
  await page.goto('/observability/memory');
  await expect(cards(page).nth(0)).toContainText(/[1-9]\d* %/);
});

test('the card of now says how much is used, and when it is too much', async ({ page }) => {
  let cpu = 12;
  await page.route(/\/system\/resources(\?|$)/, (route) =>
    route.fulfill({ json: resources({ history: [sampleAt(10, 10), sampleAt(5, cpu)] }) }),
  );
  await page.goto('/observability/compute');
  await expect(cards(page).nth(0)).toHaveText(/CPU now\s*12 %\s*Cores: 2\s*AnsibleForms: 3 %\s*$/);
  await expect(cards(page).nth(0).getByRole('meter')).toHaveAttribute('aria-valuenow', '12');
  await expect(cards(page).nth(0).locator('[title*="Main thread: 96 %"]')).toHaveCount(1);
  cpu = 96;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(cards(page).nth(0)).toContainText('Very high');
  await page.goto('/observability/memory');
  await expect(cards(page).nth(0)).toContainText('1 GB of 2 GB used');
});

test('a server just started', async ({ page }) => {
  await page.route(/\/system\/resources(\?|$)/, (route) => route.fulfill({ json: resources({ history: [] }) }));
  await page.goto('/observability/compute');
  await expect(cards(page).nth(0)).toHaveText(/CPU now\s*–/);
});

test('the disk and what the folders take of it above them, and one not read', async ({ page }) => {
  let disk = {
    path: '/app/persistent/backups',
    totalBytes: 100 * GB,
    usedBytes: 96 * GB,
    freeBytes: 4 * GB,
    usedPercent: 96,
  };
  const folder = {
    ...{ name: 'logs', path: '/app/persistent/logs', bytes: 2 * GB, files: 3, changedAt: null, partial: false },
    ...{ diskBytes: 100 * GB, freeBytes: 4 * GB, diskPercent: 2 },
  };
  await page.route('**/api/v2/system/storage*', (route) =>
    route.fulfill({ json: { disk, measuredAt: new Date().toISOString(), folders: [folder] } }),
  );
  const figures = page.locator('.af-insight-figures > .card');
  await page.goto('/observability/storage');
  await expect(figures).toHaveText([
    /Total disk space\s*100 GB\s*100% of disk/,
    /Used space\s*96 GB\s*96% of disk\s*Very high/,
    /Free space\s*4 GB\s*4% of disk/,
    /All folders\s*2 GB\s*2% of disk/,
  ]);
  disk = null;
  await page.reload();
  await expect(figures).toHaveText([
    /Total disk space\s*–\s*–/,
    /Used space\s*–\s*–/,
    /Free space\s*–\s*–/,
    /All folders\s*2 GB\s*–/,
  ]);
});

test('the disk day by day : a day clicked shows its figures and its folders', async ({ page }) => {
  const iso = (daysAgo) => {
    const at = new Date();
    at.setDate(at.getDate() - daysAgo);
    return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  };
  const folder = (name, bytes) => ({
    ...{ name, path: `/app/persistent/${name}`, bytes, files: 3, changedAt: null, partial: false },
    ...{ diskBytes: 100 * GB, freeBytes: 60 * GB, diskPercent: bytes / GB },
  });
  const disk = { path: '/app', totalBytes: 100 * GB, usedBytes: 40 * GB, freeBytes: 60 * GB, usedPercent: 40 };
  const history = [
    { day: iso(2), totalBytes: 100 * GB, usedBytes: 20 * GB, folders: [folder('old-logs', GB)] },
    // the folders not measured that day
    { day: iso(1), totalBytes: 100 * GB, usedBytes: 30 * GB, folders: [] },
  ];
  await page.route('**/api/v2/system/storage*', (route) =>
    route.fulfill({
      json: {
        disk,
        history,
        measuredAt: new Date().toISOString(),
        folders: [folder('logs', 2 * GB), folder('forms', GB)],
      },
    }),
  );
  await page.goto('/observability/storage');
  const used = page.locator('.af-insight-figures > .card').nth(1);
  const all = page.locator('.af-insight-figures > .card').nth(3);
  const rows = page.locator('.af-table tbody tr');
  const bars = page.locator('.af-days-some');
  // measured once a day : today is one bar
  await expect(page.locator('.af-days-day')).toHaveCount(1);
  await expect(page.locator('.af-days-axis')).toHaveText(/100 GB\s*50 GB\s*0/);
  await expect(rows).toHaveCount(2);
  // against yesterday, whose folders were not measured
  await expect(used).toHaveText(/40% of disk\s*\+33\.3%/);
  await expect(used.locator('[title*="30 GB"]')).toHaveCount(1);
  await expect(all).toHaveText(/3% of disk\s*$/);
  // all that is kept : nothing before it
  await page.locator('select.af-period').selectOption('kept');
  await expect(page.locator('.af-days-day')).toHaveCount(90);
  await expect(bars).toHaveCount(3);
  await expect(used).toHaveText(/40 GB\s*40% of disk\s*$/);
  // the first day has none before it
  await bars.nth(0).click();
  await expect(used).toHaveText(/20 GB\s*20% of disk\s*$/);
  await expect(all).toContainText('1 GB');
  await expect(rows).toHaveText([/old-logs/]);
  await bars.nth(1).click();
  await expect(used).toHaveText(/30 GB\s*30% of disk\s*\+50%/);
  await expect(all).toContainText('–');
  await expect(rows).toHaveText([/The folders were not measured then\./]);
  // a click beside : the period again
  await page.locator('.af-insight-figures').first().click();
  await expect(used).toContainText('40 GB');
  await expect(rows).toHaveCount(2);
  await bars.nth(0).click();
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(2);
});
