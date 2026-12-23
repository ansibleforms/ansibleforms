// Observability > Overview > Topology : the controller, its runners and builders, and the lines between
// them. What they are is this file's own, served in place of the server's, except in the first test.
import { test, expect, signIn } from './fixtures.mjs';

const runner = (id, name, state, more = {}) => ({
  id,
  name,
  kind: 'rte',
  isDefault: false,
  mode: 'outbound',
  state,
  connection: state === 'pending' ? null : state === 'off' ? 'connected' : state,
  reason: null,
  node: null,
  version: '7.13.0',
  older: false,
  running: 0,
  maxJobs: null,
  lastSeen: null,
  enabled: state !== 'off',
  managed: false,
  ...more,
});
const node = (id, more = {}) => ({ id, role: 'controller', version: '7.13.0', isWorker: false, self: false, ...more });
const TOPOLOGY = {
  controllers: [node('controller-a-8000', { self: true }), node('worker-b-8000', { role: 'worker', isWorker: true })],
  runners: [
    runner(1, 'dmz', 'connected', {
      node: 'controller-a-8000',
      running: 1,
      maxJobs: 4,
      version: '7.12.0',
      older: true,
    }),
    runner(2, 'awx-prod', 'down', {
      kind: 'awx',
      mode: null,
      reason: 'AWX at https://awx is unreachable',
      lastSeen: new Date(Date.now() - 3 * 86400000),
    }),
    runner(3, 'new-one', 'pending', { pendingInfo: '{"host":"dmz-host-1"}' }),
    runner(4, 'spare', 'off', { lastSeen: new Date(Date.now() - 2 * 3600000) }),
    runner(5, 'jenkins', 'checking', { kind: 'jenkins', mode: null }),
  ],
  builders: [runner(6, 'builder', 'connected', { kind: 'builder', node: 'controller-a-8000' })],
};
const serve = (page, json) => page.route('**/api/v2/system/topology*', (route) => route.fulfill({ json }));
const card = (page, name) => page.locator('.af-topology-card', { hasText: name });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('the instance itself, and Refresh asks every runner again', async ({ page }) => {
  await page.goto('/observability/topology');
  await expect(page.locator('.af-topology-controller')).not.toHaveCount(0);
  const fresh = page.waitForResponse((r) => r.url().includes('/system/topology?fresh=true'));
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect((await fresh).status()).toBe(200);
  // their lists' own dialogs, over the page
  for (const name of ['Builder', 'Runner']) {
    await page.getByRole('button', { name: `Add ${name}` }).click();
    await expect(page.locator('.modal-title:visible')).toHaveText(new RegExp(`New ${name}`, 'i'));
    await page.locator('.modal:visible .btn-close').click();
    await expect(page.locator('.modal:visible')).toHaveCount(0);
  }
});

test('each one says how it is connected, with a line to it', async ({ page }) => {
  await serve(page, TOPOLOGY);
  await page.goto('/observability/topology');
  await expect(page.locator('.af-topology-controller')).toHaveCount(2);
  await expect(card(page, 'dmz')).toContainText('Running: 1 of 4');
  await expect(card(page, 'awx-prod')).toContainText('Not connected');
  await expect(card(page, 'awx-prod')).toContainText('AWX at https://awx is unreachable');
  await expect(card(page, 'new-one')).toContainText('Waiting for approval');
  await expect(card(page, 'spare')).toContainText('Disabled');
  await expect(card(page, 'jenkins')).toContainText('Checking…');
  await expect(page.locator('.af-topology-lines > path')).toHaveCount(6);
  await expect(page.locator('.af-topology-lines .af-line-connected')).toHaveCount(2);
  // the line of the one that runs a job moves, no other ; running nothing is not said
  await expect(page.locator('.af-line-running')).toHaveCount(1);
  await expect(page.locator('.af-topology-card').first()).not.toContainText('Running');
  // the one of an older release : a warning, on it alone
  await expect(page.locator('.af-topology-older')).toHaveCount(1);
  await expect(card(page, 'dmz')).toContainText('7.12.0 (older than controller 7.13.0)');
  await expect(card(page, 'dmz').getByRole('img', { name: 'Older than the controller' })).toBeVisible();
  // the builders come first ; one under the pointer, the others fade
  await expect(page.locator('.af-topology-card').first()).toContainText('builder');
  await card(page, 'dmz').hover();
  await expect(page.locator('.af-card-faded')).toHaveCount(5);
  await expect(page.locator('.af-line-faded')).toHaveCount(5);
  // the search leaves the ones that have its text, and their lines
  await page.locator('.af-title-controls input').first().fill('awx');
  await expect(page.locator('.af-topology-card')).toHaveCount(1);
  await expect(page.locator('.af-topology-lines > path')).toHaveCount(1);
  // the wheel zooms, a drag moves it and opens nothing ; a click opens its dialog, and from it its page
  const zoom = page.locator('.awx-zoom');
  await card(page, 'awx-prod').hover();
  await page.mouse.wheel(0, -200);
  await expect(zoom).not.toHaveText('100%');
  await zoom.click();
  await expect(zoom).toHaveText('100%');
  const before = await card(page, 'awx-prod').boundingBox();
  await page.mouse.move(before.x + 40, before.y + 40);
  await page.mouse.down();
  await page.mouse.move(before.x - 20, before.y + 70, { steps: 4 });
  await page.mouse.up();
  const after = await card(page, 'awx-prod').boundingBox();
  expect([Math.round(after.x - before.x), Math.round(after.y - before.y)]).toEqual([-60, 30]);
  await expect(page).toHaveURL(/\/observability\/topology/);
  await expect(page.locator('.modal:visible')).toHaveCount(0);
  await card(page, 'awx-prod').click();
  await expect(page.locator('.modal:visible')).toContainText('AWX at https://awx is unreachable');
  await expect(page.locator('.modal:visible')).toContainText('3 days ago');
  // turned off at once
  const off = page.waitForRequest((r) => r.method() === 'PUT');
  await page.route('**/api/v2/runner/2', (route) => route.fulfill({ json: {} }));
  await page.locator('.modal:visible').getByLabel('Enabled').click();
  expect((await off).postDataJSON()).toEqual({ enabled: 0 });
  // Test connection : it is asked again, and the graph then reads that one
  await page.route('**/api/v2/runner/2/check', (route) => route.fulfill({ json: { result: 'It answers' } }));
  const again = page.waitForRequest((r) => r.url().includes('/system/topology?fresh=2'));
  await page.locator('.modal:visible button', { hasText: 'Test connection' }).click();
  await again;
  await expect(page.getByText('It answers')).toBeVisible();
  await page.locator('.modal:visible button', { hasText: 'Open runner' }).click();
  await expect(page).toHaveURL(/\/settings\/runners\/2/);
});

test('one turned off : its card and its dialog say so', async ({ page }) => {
  await serve(page, TOPOLOGY);
  await page.goto('/observability/topology');
  await expect(card(page, 'spare')).toContainText('Disabled');
  await card(page, 'spare').click();
  await expect(page.locator('.modal:visible .af-pill')).toHaveText('Disabled');
  await expect(page.locator('.modal:visible')).toContainText('2 hours ago');
  await expect(page.locator('.modal:visible .af-pill')).toHaveClass(/af-pill-grey/);
  await expect(page.locator('.modal:visible').getByLabel('Enabled')).not.toBeChecked();
});

test('one waiting for approval is reviewed at once', async ({ page }) => {
  await serve(page, TOPOLOGY);
  await page.route('**/api/v2/runner/3/approve', (route) => route.fulfill({ json: {} }));
  await page.goto('/observability/topology');
  await page.getByRole('button', { name: 'Full screen' }).click();
  await card(page, 'new-one').click();
  const review = page.locator('.modal:visible');
  await expect(review).toContainText('dmz-host-1');
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await card(page, 'new-one').click();
  const read = page.waitForRequest('**/api/v2/system/topology*');
  await review.locator('button', { hasText: 'Approve' }).click();
  await read;
  await expect(review).toHaveCount(0);
});

test('full screen : Esc closes the dialog over it first', async ({ page }) => {
  await serve(page, TOPOLOGY);
  await page.goto('/observability/topology');
  await page.getByRole('button', { name: 'Full screen' }).click();
  await page.locator('.af-topology-controller').first().click();
  await expect(page.locator('.modal:visible')).toContainText('controller-a-8000');
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal:visible')).toHaveCount(0);
  await expect(page.locator('.awx-fullscreen')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.awx-fullscreen')).toHaveCount(0);
});

test('no runner yet', async ({ page }) => {
  await serve(page, { controllers: [node('one', { role: 'all', self: true })], runners: [], builders: [] });
  await page.goto('/observability/topology');
  await expect(page.locator('.af-topology')).toContainText('No runner yet');
  await expect(page.locator('.af-topology-controller')).toContainText('Controller');
  await expect(page.locator('.af-topology')).not.toContainText('Builders');
});
