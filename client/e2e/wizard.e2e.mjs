// A wizard whose review step lists, in tables the user edits, what an earlier step works out (#1784).
// The form is this file's own, served to the page in place of the server's : it needs no forms file,
// its expressions can be slow, and what it launches is read here instead of run.
import { test, expect, signIn } from './fixtures.mjs';

const NAME = 'e2e wizard';
const SLOW = 1500; // ms, a server expression's answer

const hosts = "['1', '2'].map((n) => ({ host: '$(prefix)' + n }))";
const list = (name, extra) => ({ name, type: 'list', subform: 'e2e row', columns: ['host'], label: name, ...extra });
const FORM = {
  name: NAME,
  type: 'ansible',
  playbook: 'none.yml',
  roles: ['public'],
  categories: [],
  wizard: [
    { name: 'topology', title: 'Topology', subform: 'e2e topology' },
    { name: 'middle', title: 'Middle', subform: 'e2e middle' },
    { name: 'review', title: 'Review', subform: 'e2e review', defaultModel: 'review' },
  ],
  subforms: [
    {
      name: 'e2e topology',
      type: 'subform',
      fields: [
        { name: 'prefix', type: 'text', label: 'Prefix', default: 'web' },
        // the hosts are worked out again when it changes, and come out the same
        { name: 'note', type: 'text', label: 'Note', default: 'n1' },
        { name: 'hosts', type: 'expression', runLocal: true, expression: `'$(note)' ? ${hosts} : []` },
        { name: 'slow', type: 'expression', expression: "[{ host: '$(prefix)$(note)' }]" },
        // as slow, the note changing nothing : its default shows until the answer comes
        { name: 'same', type: 'expression', default: 'none', expression: "'$(prefix)$(note)'" },
      ],
    },
    {
      name: 'e2e middle',
      type: 'subform',
      fields: [
        { name: 'hosts', type: 'expression', runLocal: true, expression: '$(__parent__.topology.hosts).slice(0, 2)' },
      ],
    },
    {
      name: 'e2e review',
      type: 'subform',
      fields: [
        list('direct', { runLocal: true, expression: '$(__parent__.topology.hosts)' }),
        list('bydefault', { evalDefault: true, default: '$(__parent__.topology.hosts)' }),
        list('chained', { runLocal: true, expression: '$(__parent__.middle.hosts)' }),
        // reads nothing slow, in a step that has a slow one
        { name: 'quick', type: 'expression', runLocal: true, expression: "'quick-$(__parent__.topology.prefix)'" },
        list('slowly', { runLocal: true, expression: '$(__parent__.topology.slow)' }),
        list('named', { runLocal: true, expression: "[{ host: '$(__parent__.topology.same)' }]" }),
        list('queried', { query: "select '$(__parent__.topology.same)'" }),
      ],
    },
    { name: 'e2e row', type: 'subform', fields: [{ name: 'host', type: 'text', label: 'Host' }] },
  ],
};

/**
 * Serves the wizard to the page, answers its server expressions slowly, and keeps what it launches.
 *
 * Args:
 *   page (Page): the page.
 *
 * Returns:
 *   object: { launched } : the body of each launch, in order.
 */
async function serveWizard(page) {
  const launched = [];
  const only = { constants: {}, categories: [], roles: [] };
  await page.route('**/api/v2/config/formlist?*', (route) =>
    route.fulfill({ json: { ...only, forms: [{ name: NAME, type: 'ansible', categories: [], roles: ['public'] }] } }),
  );
  await page.route('**/api/v2/config/form?*', (route) => route.fulfill({ json: { ...only, forms: [FORM] } }));
  await page.route('**/api/v2/job/check-mode*', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v2/expression*', async (route) => {
    const { fieldName, values } = route.request().postDataJSON();
    const answers = {
      slow: [{ host: `${values.prefix}${values.note}` }],
      same: values.prefix,
    };
    await new Promise((resolve) => setTimeout(resolve, SLOW));
    // the page may be gone by then
    await route.fulfill({ json: answers[fieldName] }).catch(() => {});
  });
  await page.route('**/api/v2/query*', (route) => route.fulfill({ json: ['1', '2'].map((n) => ({ host: `q${n}` })) }));
  await page.route('**/api/v2/job/', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    launched.push(route.request().postDataJSON());
    // refused : the page has no job to follow
    return route.fulfill({ status: 400, json: { error: 'not run' } });
  });
  return { launched };
}

const step = (page, title) => page.locator(`.wizard-step-btn[title="${title}"]:visible`).first().click();
// a field's input, by its label : the two are not tied together in the page
const input = (page, label) => page.locator(`.mt-3:has(> .d-flex > label:text-is("${label}")) input:visible`);
const table = (page, index) => page.locator('table:visible').nth(index);
// the hosts a table shows, its last row (the add button) left out
const rowsOf = async (page, index) =>
  (await table(page, index).locator('tbody tr td:nth-child(2)').allInnerTexts()).map((s) => s.trim()).filter(Boolean);
const expectRows = (page, index, rows) => expect.poll(() => rowsOf(page, index)).toEqual(rows);

async function fill(page, label, value) {
  await step(page, 'Topology');
  await input(page, label).fill(value);
}

async function deleteSecondRow(page, index) {
  await table(page, index).locator('tbody tr').nth(1).getByTitle('Delete').click();
  await page.locator('[role=dialog]:visible button', { hasText: 'Delete' }).click();
  await expect(page.locator('[role=dialog]:visible')).toHaveCount(0);
}

async function openReview(page) {
  await page.goto('/form/e2e-wizard');
  await expect(input(page, 'Prefix')).toHaveValue('web');
  // the step after the last one shown opens once this one is valid
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Next' }).click();
  await expectRows(page, 0, ['web1', 'web2']);
  await expectRows(page, 3, ['webn1']);
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('its tables follow a change in the earlier step, through another step too', async ({ page }) => {
  await serveWizard(page);
  await openReview(page);
  await expectRows(page, 1, ['web1', 'web2']);
  await expectRows(page, 2, ['web1', 'web2']);
  await fill(page, 'Prefix', 'db');
  await step(page, 'Review');
  for (const index of [0, 1, 2]) await expectRows(page, index, ['db1', 'db2']);
  await expectRows(page, 3, ['dbn1']);
});

test('the rows the user edited stay while the earlier step gives the same ones', async ({ page }) => {
  await serveWizard(page);
  await openReview(page);
  for (const index of [0, 1, 2]) await deleteSecondRow(page, index);
  await fill(page, 'Note', 'n2');
  await step(page, 'Review');
  // this one did change : by now the others would have been worked out again too
  await expectRows(page, 3, ['webn2']);
  for (const index of [0, 1, 2]) await expectRows(page, index, ['web1']);
});

test.describe('a submit right after the change', () => {
  test.use({ allowConsole: [/not run|400/] });

  test('waits for the slow answer, and launches the new rows', async ({ page }) => {
    const { launched } = await serveWizard(page);
    await openReview(page);
    await fill(page, 'Prefix', 'db');
    await step(page, 'Review');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.poll(() => launched.length).toBe(1);
    const { review } = launched[0].extravars;
    const names = (rows) => rows.map((row) => row.host);
    expect(names(review.direct)).toEqual(['db1', 'db2']);
    expect(names(review.bydefault)).toEqual(['db1', 'db2']);
    expect(names(review.chained)).toEqual(['db1', 'db2']);
    expect(names(review.slowly)).toEqual(['dbn1']);
  });
});

test('a stored wizard opens with the rows it was stored with', async ({ page }) => {
  await serveWizard(page);
  const rows = (...names) => names.map((host) => ({ host }));
  const drafts = {
    topology: { prefix: 'db', note: 'n1', hosts: rows('db1', 'db2'), slow: rows('dbn1') },
    middle: { hosts: rows('db1', 'db2') },
    review: { direct: rows('db1'), bydefault: rows('db1'), chained: rows('db1'), slowly: rows('mine') },
  };
  await page.route('**/api/v2/stored-jobs/7', (route) =>
    route.fulfill({
      json: { id: 7, name: 'kept', form_name: NAME, form_data: JSON.stringify({ __wizard__: true, drafts }) },
    }),
  );
  await page.goto('/form/e2e-wizard?storedJob=7');
  // long enough for the slow answer to come, and to change what it must not
  await page.waitForTimeout(SLOW + 2000);
  await step(page, 'Review');
  for (const index of [0, 1, 2]) await expectRows(page, index, ['db1']);
  await expectRows(page, 3, ['mine']);
  // then followed as usual
  await fill(page, 'Prefix', 'app');
  await step(page, 'Review');
  for (const index of [0, 1, 2]) await expectRows(page, index, ['app1', 'app2']);
  await expectRows(page, 3, ['appn1']);
});

test('a slow answer holds up only what reads it, without a warning', async ({ page }) => {
  await serveWizard(page);
  await openReview(page);
  await fill(page, 'Prefix', 'db');
  await step(page, 'Review');
  const quick = page.getByText('quick-db', { exact: true });
  const started = Date.now();
  while (Date.now() - started < SLOW - 400 && !(await quick.isVisible())) await page.waitForTimeout(50);
  // the slow one is still the old one
  expect(await rowsOf(page, 3)).toEqual(['webn1']);
  await expect(quick).toBeVisible({ timeout: 1 });
  // nothing is wrong meanwhile : no warning sign, all the time it takes
  const sign = page.locator('.af-form-toolbar .fa-triangle-exclamation:visible');
  let waits = 0;
  while ((await rowsOf(page, 3))[0] === 'webn1') {
    expect(await sign.count()).toBe(0);
    waits += 1;
    await page.waitForTimeout(50);
  }
  expect(waits).toBeGreaterThan(3);
  await expectRows(page, 3, ['dbn1']);
});

/**
 * Opens a stored wizard and stops while it is being restored : the first step's slow answers are held.
 *
 * Args:
 *   page (Page): the page.
 *
 * Returns:
 *   function: lets the slow answers through.
 */
async function openHalfRestored(page) {
  await serveWizard(page);
  const mine = [{ host: 'mine' }];
  const drafts = {
    topology: { prefix: 'db', note: 'n1', hosts: [{ host: 'old1' }], slow: [{ host: 'old' }] },
    middle: { hosts: [{ host: 'old1' }] },
    review: { direct: mine, bydefault: mine, chained: mine, slowly: mine, queried: mine },
  };
  await page.route('**/api/v2/stored-jobs/7', (route) =>
    route.fulfill({
      json: { id: 7, name: 'kept', form_name: NAME, form_data: JSON.stringify({ __wizard__: true, drafts }) },
    }),
  );
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/api/v2/expression*', async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto('/form/e2e-wizard?storedJob=7');
  await expect(input(page, 'Prefix')).toHaveValue('db');
  return release;
}

test('a stored wizard follows a change made while it is still restored', async ({ page }) => {
  const release = await openHalfRestored(page);
  await input(page, 'Prefix').fill('app');
  await step(page, 'Review');
  release();
  // every table reads the prefix : straight, through another step or through a slow answer
  for (const index of [0, 1, 2]) await expectRows(page, index, ['app1', 'app2']);
  await expectRows(page, 3, ['appn1']);
  await expectRows(page, 5, ['q1', 'q2']);
});

test('a stored wizard keeps the rows a change made meanwhile does not reach', async ({ page }) => {
  const release = await openHalfRestored(page);
  // once the hosts are worked out from what is stored : what the change then gives is compared with them
  await page.waitForTimeout(1000);
  // looked at only : still what was stored
  await input(page, 'Prefix').click();
  await input(page, 'Note').fill('n2');
  await step(page, 'Review');
  release();
  // the slow table reads the note ; the hosts of the others come out the same
  await expectRows(page, 3, ['dbn2']);
  for (const index of [0, 1, 2]) await expectRows(page, index, ['mine']);
});

test('a stored wizard opened and only looked at keeps all its rows', async ({ page }) => {
  const release = await openHalfRestored(page);
  await input(page, 'Prefix').click();
  await step(page, 'Review');
  release();
  await page.waitForTimeout(SLOW + 1500);
  for (const index of [0, 1, 2, 3, 5]) await expectRows(page, index, ['mine']);
});

test('a stored wizard keeps its rows when the earlier step now gives others', async ({ page }) => {
  await serveWizard(page);
  const rows = (...names) => names.map((host) => ({ host }));
  const drafts = {
    topology: { prefix: 'db', note: 'n1', hosts: rows('old1'), slow: rows('old') },
    middle: { hosts: rows('old1') },
    review: {
      direct: rows('mine'),
      bydefault: rows('mine'),
      chained: rows('mine'),
      slowly: rows('mine'),
      queried: rows('mine'),
    },
  };
  await page.route('**/api/v2/stored-jobs/7', (route) =>
    route.fulfill({
      json: { id: 7, name: 'kept', form_name: NAME, form_data: JSON.stringify({ __wizard__: true, drafts }) },
    }),
  );
  await page.goto('/form/e2e-wizard?storedJob=7');
  await page.waitForTimeout(SLOW + 1500);
  await step(page, 'Review');
  for (const index of [0, 1, 2, 3, 5]) await expectRows(page, index, ['mine']);
  // it is all restored : no warning, and a change is followed at once
  await expect(page.locator('.af-form-toolbar .fa-triangle-exclamation:visible')).toHaveCount(0);
  await fill(page, 'Prefix', 'app');
  await step(page, 'Review');
  for (const index of [0, 1, 2]) await expectRows(page, index, ['app1', 'app2']);
  await expectRows(page, 3, ['appn1']);
  await expectRows(page, 5, ['q1', 'q2']);
});

test('a table worked out while the earlier step has no answer yet is worked out again', async ({ page }) => {
  await serveWizard(page);
  await openReview(page);
  await expectRows(page, 4, ['web']);
  const answer = page.waitForResponse(
    (response) => response.url().includes('/expression') && response.request().postDataJSON().fieldName === 'same',
  );
  await fill(page, 'Prefix', 'db');
  // a text counts once the field is left
  await page.keyboard.press('Tab');
  await answer;
  // the table waits for the typing to pause (300 ms) : the value it is to read goes in that time
  await page.waitForTimeout(150);
  await fill(page, 'Note', 'n2');
  await page.keyboard.press('Tab');
  // and comes back the same
  await page.waitForTimeout(SLOW + 1000);
  await step(page, 'Review');
  await expectRows(page, 4, ['db']);
});
