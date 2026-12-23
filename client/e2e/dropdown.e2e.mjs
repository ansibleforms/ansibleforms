// A drop-down whose options are loaded again, as a field they read changed : what it shows as picked is
// what the job gets. The form is this file's own, served to the page in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const NAME = 'e2e dropdown';
const pick = (name, extra) => ({ name, type: 'enum', label: name, runLocal: true, ...extra });
const FORM = {
  name: NAME,
  type: 'ansible',
  playbook: 'none.yml',
  roles: ['public'],
  categories: [],
  fields: [
    { name: 'prefix', type: 'text', label: 'prefix', default: 'web' },
    // read by every option list, and changing none of them
    { name: 'note', type: 'text', label: 'note', default: 'n1' },
    pick('auto', { default: '__auto__', expression: "'$(note)' ? ['$(prefix)1', '$(prefix)2'] : []" }),
    pick('marked', {
      defaultColumn: 'best',
      columns: ['name'],
      expression: "'$(note)' ? [{ name: '$(prefix)1' }, { name: '$(prefix)2', best: true }] : []",
    }),
    pick('all', { default: '__all__', multiple: true, expression: "'$(note)' ? ['$(prefix)1'] : []" }),
    // a chain, each one's options read from the one before
    pick('second', { default: '__auto__', expression: "['$(auto)-a', '$(auto)-b']" }),
    { name: 'third', type: 'enum', label: 'third', default: '__auto__', expression: "['$(second)-x']" },
    { name: 'fourth', type: 'enum', label: 'fourth', default: '__auto__', expression: "['$(third)-y']" },
  ],
};

test.use({ allowConsole: [/not run/] });

/**
 * Opens the form, and keeps what it launches and the options it asks the server for.
 *
 * Args:
 *   page (Page): the page.
 *
 * Returns:
 *   object: { launch(), asked } : launches it and returns its extravars ; the fields asked for, in order.
 */
async function openForm(page) {
  const launched = [];
  const asked = [];
  const only = { constants: {}, categories: [], roles: [] };
  await page.route('**/api/v2/config/formlist?*', (route) =>
    route.fulfill({ json: { ...only, forms: [{ name: NAME, type: 'ansible', categories: [], roles: ['public'] }] } }),
  );
  await page.route('**/api/v2/config/form?*', (route) => route.fulfill({ json: { ...only, forms: [FORM] } }));
  await page.route('**/api/v2/job/check-mode*', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v2/expression*', async (route) => {
    const { fieldName, values } = route.request().postDataJSON();
    asked.push(fieldName);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const last = { third: 'x', fourth: 'y' }[fieldName];
    await route.fulfill({ json: [`${Object.values(values)[0]}-${last}`] }).catch(() => {});
  });
  await page.route('**/api/v2/job/', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    launched.push(route.request().postDataJSON().extravars);
    // refused : the page has no job to follow
    return route.fulfill({ status: 400, json: { error: 'not run' } });
  });
  await page.goto('/form/e2e-dropdown');
  const launch = async () => {
    const before = launched.length;
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect.poll(() => launched.length).toBe(before + 1);
    return launched.at(-1);
  };
  return { launch, asked };
}

// a field's input, by its label : the two are not tied together in the page
const input = (page, label) => page.locator(`.mt-3:has(> .d-flex > label:text-is("${label}")) input:visible`).first();
const settled = (page, first) => expect(input(page, 'fourth')).toHaveValue(`${first}-a-x-y`);
const change = async (page, label, value) => {
  await input(page, label).fill(value);
  await page.keyboard.press('Tab');
};
// what a job gets, for the prefix its options start with
const values = (prefix) => ({
  auto: `${prefix}1`,
  marked: `${prefix}2`,
  all: [`${prefix}1`],
  second: `${prefix}1-a`,
  third: `${prefix}1-a-x`,
  fourth: `${prefix}1-a-x-y`,
});

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test('the job gets what is shown, the options loaded again being the same', async ({ page }) => {
  const { launch, asked } = await openForm(page);
  await settled(page, 'web1');
  expect(await launch()).toMatchObject(values('web'));
  asked.length = 0;
  for (const note of ['n2', 'n3']) {
    await change(page, 'note', note);
    // the options come back, and the last of the chain with them
    await page.waitForTimeout(2500);
    await settled(page, 'web1');
    expect(await launch()).toMatchObject(values('web'));
  }
  // the server is asked once a change for each of the chain's two last, and then no more
  const count = asked.length;
  expect(count).toBe(4);
  await page.waitForTimeout(2000);
  expect(asked.length).toBe(count);
});

test('the job gets what is shown, the options loaded again being others', async ({ page }) => {
  const { launch } = await openForm(page);
  await settled(page, 'web1');
  await change(page, 'prefix', 'db');
  await settled(page, 'db1');
  expect(await launch()).toMatchObject(values('db'));
});
