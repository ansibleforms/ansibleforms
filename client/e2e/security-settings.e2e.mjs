// Settings > System > Jobs and Security : how the jobs run, and what keeps the instance safe, out of General.
import { test, expect, signIn } from './fixtures.mjs';

test('its tabs, each with its settings, and General without them', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/general');
  // the real tabs : their grey placeholders have the same names
  const tabs = page.locator('.nav-tabs a.nav-link');
  await expect(tabs).toHaveText(['Server', 'Database', 'Folders', 'Retention', 'Backups', 'Git', 'YTT', 'Logging']);
  await expect(page.getByText('HTTP port')).toBeVisible();
  await expect(page.getByText('Request header size limit (bytes)')).toHaveCount(0);
  await expect(page.getByText('Enable HTTPS')).toHaveCount(0);

  // where the forms and what they run live
  await tabs.filter({ hasText: 'Folders' }).click();
  await expect(page).toHaveURL(/\/settings\/general\/folders$/);
  await expect(page.getByText('Forms folder', { exact: true })).toBeVisible();
  await expect(page.getByText('Playbooks folder', { exact: true })).toBeVisible();

  // ytt's help : its project's address is a link, in a new tab
  await tabs.filter({ hasText: 'YTT' }).click();
  const project = page.getByRole('link', { name: 'https://github.com/carvel-dev/ytt' });
  await expect(project).toBeVisible();
  await expect(project).toHaveAttribute('target', '_blank');

  // the two backup retentions, told apart : one in days, one a number of backups
  await tabs.filter({ hasText: 'Retention' }).click();
  await expect(page.getByText('Designer backup retention (days)')).toBeVisible();
  await expect(page.getByText('Nightly backup retention (number)')).toBeVisible();

  // the log's time zone is picked, not typed
  await tabs.filter({ hasText: 'Logging' }).click();
  const zone = page.locator('.af-env-field', { hasText: 'Log time zone' }).locator('select');
  await expect(zone).toHaveValue('UTC');
  await expect(zone.locator('option[value="Europe/Madrid"]')).toHaveCount(1);

  // from one to the other by the menu : each its own tabs
  await page.locator('.af-sidebar a[href$="/settings/jobs"]').click();
  await expect(tabs).toHaveText(['Launch', 'Output', 'Limits', 'Uploads', 'AWX / Ascender']);
  await expect(page.locator('h1, h2, h3, h4').first()).toContainText('Jobs');
  // how long a job may wait, for someone or for its runner
  await tabs.filter({ hasText: 'Limits' }).click();
  await expect(page.getByText('Approval time limit (hours)')).toBeVisible();
  await expect(page.getByText('Runner wait time limit (minutes)')).toBeVisible();

  await page.locator('a[href$="/settings/security"]').first().click();
  await expect(tabs).toHaveText(['Sign-in', 'Tokens', 'HTTPS', 'Headers', 'Expressions']);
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
  await expect(page.getByText('Extravars to mask', { exact: true })).toBeVisible();
  await expect(page.getByText('Forms folder', { exact: true })).toHaveCount(0);
});

test('the user fields sent to a playbook are ticked in a dropdown, All first', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs');
  const field = page.locator('.af-env-field', { hasText: 'User fields in the extravars' });
  const button = field.locator('button.form-select');
  const save = page.getByRole('button', { name: 'Save', exact: true });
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
  await field.getByLabel('email', { exact: true }).check();
  // saved (nothing left to save), and there after a reload
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(button).toHaveText('email');
  // the default again, for the next run
  await button.click();
  await field.getByLabel('All', { exact: true }).check();
  await save.click();
  await expect(save).toBeDisabled();
});

test('the extravars to mask are a list : each with its X, and one of your own added', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs/output');
  const field = page.locator('.af-env-field', { hasText: 'Extravars to mask' });
  const button = field.locator('button.form-select');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const add = field.getByRole('button', { name: 'Add value' });
  const other = field.getByLabel('Another value');
  const remove = (name) => field.getByRole('button', { name: `Remove ${name}`, exact: true });
  await expect(button).toHaveText('password, secret, token');
  await button.click();
  await expect(add).toBeDisabled();
  await other.fill('pin_code');
  await add.click();
  await expect(other).toHaveValue('');
  // the menu stays open for the next one
  await remove('secret').click();
  await expect(button).toHaveText('password, token, pin_code');
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(button).toHaveText('password, token, pin_code');
  // the last one stays
  await button.click();
  await remove('pin_code').click();
  await remove('token').click();
  await expect(remove('password')).toBeDisabled();
  // the default again, for the next run
  for (const name of ['secret', 'token']) {
    await other.fill(name);
    await other.press('Enter');
  }
  await expect(button).toHaveText('password, secret, token');
  await save.click();
  await expect(save).toBeDisabled();
});

test('the job output filter is the same list, of plain words', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs/output');
  const field = page.locator('.af-env-field', { hasText: 'Job output filter' });
  const button = field.locator('button.form-select');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(button).toHaveText('low');
  await button.click();
  await field.getByLabel('Another value').fill('debug');
  await field.getByRole('button', { name: 'Add value' }).click();
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(button).toHaveText('low, debug');
  // the default again, for the next run
  await button.click();
  await field.getByRole('button', { name: 'Remove debug', exact: true }).click();
  await expect(button).toHaveText('low');
  await save.click();
  await expect(save).toBeDisabled();
});

test('the hosts of REST expressions are lists too, empty : all allowed, none blocked', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/security/expressions');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const field = (title) => page.locator('.af-env-field', { hasText: title });
  const allowed = field('Allowed hosts for REST expressions');
  const blocked = field('Blocked hosts for REST expressions');
  await expect(allowed.locator('button.form-select')).toHaveText('All');
  await expect(blocked.locator('button.form-select')).toHaveText('None');
  await blocked.locator('button.form-select').click();
  await blocked.getByLabel('Another value').fill('169.254.169.254, 127.0.0.0/8');
  await blocked.getByRole('button', { name: 'Add value' }).click();
  await expect(blocked.locator('button.form-select')).toHaveText('169.254.169.254, 127.0.0.0/8');
  await blocked.getByRole('button', { name: 'Remove 127.0.0.0/8', exact: true }).click();
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(blocked.locator('button.form-select')).toHaveText('169.254.169.254');
  // the last one goes too : none blocked, as at first
  await blocked.locator('button.form-select').click();
  await blocked.getByRole('button', { name: 'Remove 169.254.169.254', exact: true }).click();
  await expect(blocked.locator('button.form-select')).toHaveText('None');
  await save.click();
  await expect(save).toBeDisabled();
});

test('a field its switch turns off is not shown, but found by the search', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/jobs/awx');
  const websocket = page.locator('.af-env-field', { hasText: 'Follow jobs through the websocket' });
  const downtime = page.getByText('Websocket downtime before polling (seconds)');
  await expect(websocket).toBeVisible();
  await expect(downtime).toHaveCount(0);
  await websocket.locator('select').selectOption('1');
  await expect(downtime).toBeVisible();
  await websocket.locator('select').selectOption('0');
  await expect(downtime).toHaveCount(0);
  await page.locator('.af-search input').first().fill('downtime');
  await expect(downtime).toBeVisible();
  // a deprecated setting nobody set
  await page.goto('/settings/security');
  await expect(page.getByText('Failed sign-in limit per account')).toBeVisible();
  await expect(page.getByText('(deprecated)')).toHaveCount(0);
});

test('choices read in words, and a value that is less safe says so', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/security');
  const failures = page.locator('.af-env-field', { hasText: 'Failed sign-in limit per account' });
  await expect(failures.getByText('Less safe')).toHaveCount(0);
  await failures.locator('input').fill('0');
  await expect(failures.getByText('Less safe: an account never locks')).toBeVisible();
  await page.goto('/settings/jobs');
  await page
    .getByRole('button', { name: /leave|discard/i })
    .first()
    .click({ timeout: 2000 })
    .catch(() => {});
  const launches = page.locator('.af-env-field', { hasText: 'Validate every launch' }).locator('select');
  await expect(launches.locator('option:checked')).toHaveText('Refuse the launch');
  await page.goto('/settings/security/tokens');
  const access = page.locator('.af-env-field', { hasText: 'Access token expiration' }).locator('select');
  await expect(access.locator('option:checked')).toHaveText('30 minutes');
  await access.selectOption('1h');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(access.locator('option:checked')).toHaveText('1 hour');
  await access.selectOption('30m');
  await save.click();
  await expect(save).toBeDisabled();
});

test('the trusted proxies are a list : none is 0', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/security/headers');
  const field = page.locator('.af-env-field', { hasText: 'Trusted reverse proxies' });
  const button = field.locator('button.form-select');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(button).toHaveText('None');
  await button.click();
  await field.getByLabel('Another value').fill('10.0.0.5');
  await field.getByRole('button', { name: 'Add value' }).click();
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(button).toHaveText('10.0.0.5');
  await button.click();
  await field.getByRole('button', { name: 'Remove 10.0.0.5', exact: true }).click();
  await expect(button).toHaveText('None');
  await save.click();
  await expect(save).toBeDisabled();
});

test('a dropdown list opens as wide as its field, from edge to edge', async ({ page }) => {
  await signIn(page);
  for (const [address, label] of [
    ['/settings/jobs/output', 'Extravars to mask'],
    ['/settings/jobs/launch', 'User fields in the extravars'],
    ['/settings/defaults/language', 'Default language'],
    ['/profile/preferences/language', 'Language'],
  ]) {
    await page.goto(address);
    const group = page.locator('main .input-group:visible', { has: page.locator('button.form-select') }).first();
    await expect(group, label).toBeVisible();
    await group.locator('button.form-select').click();
    const menu = group.locator('.dropdown-menu');
    await expect(menu).toBeVisible();
    const [field, list] = [await group.boundingBox(), await menu.boundingBox()];
    expect(Math.abs(list.x - field.x), label).toBeLessThan(2);
    expect(Math.abs(list.x + list.width - field.x - field.width), label).toBeLessThan(2);
  }
});

test('SSH, the chat assistant and MCP are in the System section, around Security', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/security');
  const links = await page
    .locator('.af-sidebar a[href*="/settings/"]')
    .evaluateAll((all) => all.map((a) => a.getAttribute('href')));
  const at = links.indexOf('/settings/security');
  expect(links.slice(at - 1, at + 3)).toEqual([
    '/settings/ssh',
    '/settings/security',
    '/settings/chat',
    '/settings/mcp',
  ]);
  await page.locator('.af-sidebar a[href$="/settings/ssh"]').click();
  await expect(page.getByText('Known hosts').first()).toBeVisible();
});

test('a feature switched off shows its switch only, a note in its other tabs', async ({ page }) => {
  await signIn(page);
  for (const [address, other, note, hidden] of [
    ['/settings/mcp', 'client-configuration', 'MCP is off', 'Read-only'],
    ['/settings/chat', 'limits', 'The chat assistant is off', 'Let the assistant follow its jobs'],
  ]) {
    await page.goto(address);
    const card = page.locator('main .card-body').first();
    const toggle = card.locator('input[type=checkbox]:visible').first();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);
    // the card ends at its own padding under the switch's help
    const [box, help] = [await card.boundingBox(), await card.locator('.form-text:visible').last().boundingBox()];
    expect(Math.round(box.y + box.height - help.y - help.height), address).toBeLessThan(20);
    await toggle.check();
    await expect(page.getByText(hidden, { exact: true })).toBeVisible();
    await toggle.uncheck();
    await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);
    await page.goto(`${address}/${other}`);
    await expect(card.locator('.alert:visible')).toContainText(note);
    await expect(card.locator('input:visible')).toHaveCount(0);
  }
});

test('leaving MCP or the chat assistant with its switch changed asks to save it', async ({ page }) => {
  await signIn(page);
  for (const address of ['/settings/mcp', '/settings/chat']) {
    await page.goto(address);
    const toggle = page.locator('main .card-body input[type=checkbox]:visible').first();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    // away by the menu : asked, Cancel stays with the change
    const away = page.locator('.af-sidebar a[href$="/settings/security"]');
    await away.click();
    const dialog = page.locator('.modal.show, .modal-dialog:visible').first();
    await expect(dialog).toContainText('Unsaved changes');
    await dialog.locator('button', { hasText: 'Cancel' }).click();
    await expect(page).toHaveURL(new RegExp(address + '$'));
    await expect(toggle).toBeChecked();
    // left without saving : still off
    await away.click();
    await dialog.locator('button', { hasText: 'Leave without saving' }).click();
    await expect(page).toHaveURL(/settings.security$/);
    await page.goto(address);
    await expect(toggle).not.toBeChecked();
    // saved and left : on, then off again as it was
    await toggle.check();
    await away.click();
    await dialog.locator('button', { hasText: 'Save and leave' }).click();
    await expect(page).toHaveURL(/settings.security$/);
    await page.goto(address);
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    await expect(save).toBeDisabled();
  }
});

test('a private key typed and not saved : the Known hosts tab asks before dropping it', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/ssh');
  const key = page.locator('main textarea:visible').first();
  const tab = (name) => page.locator('main .nav-tabs a', { hasText: name });
  const dialog = page.locator('.modal-dialog:visible');
  await key.fill('typed');
  await tab('Known hosts').click();
  await expect(dialog).toContainText('Unsaved changes');
  // Cancel : on the key's tab, what was typed kept
  await dialog.locator('button', { hasText: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/settings.ssh$/);
  await expect(key).toHaveValue('typed');
  // again, left without saving
  await tab('Known hosts').click();
  await dialog.locator('button', { hasText: 'Leave without saving' }).click();
  await expect(page).toHaveURL(/settings.ssh.known-hosts$/);
  await expect(tab('Known hosts')).toHaveClass(/active/);
  // nothing typed : no question
  await tab('Key').click();
  await expect(key).toHaveValue('');
  await tab('Known hosts').click();
  await expect(page).toHaveURL(/settings.ssh.known-hosts$/);
  await expect(dialog).toHaveCount(0);
});
