// Approval delegations to a user, a group or a role : the Delegate to dropdown, the name field
// that follows it (its label, icon, example and help), the name kept, the type's icon before the
// name in the lists, the names offered, and the texts in every language, each on one line.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createI18n } from 'vue-i18n';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
const axios = (await import('axios')).default;
const {
  DELEGATE_TYPES,
  delegateTypeOf,
  delegateTypeChoices,
  delegateField,
  delegateRefOf,
  delegateCell,
  delegateSuggestions,
  delegateRoleNames,
  delegateRoleChoices,
  delegationColumns,
} = await import('@/lib/delegations');

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
const messages = {};
for (const lang of LANGS) messages[lang] = (await import(`../src/locales/${lang}.js`)).default;
const { t } = createI18n({ legacy: false, locale: 'en', messages }).global;

describe('the Delegate to dropdown', () => {
  it('offers User, Group and Role, a user when none is kept', () => {
    expect(DELEGATE_TYPES).toEqual(['user', 'group', 'role']);
    expect(delegateTypeChoices(t)).toEqual([
      { value: 'user', label: 'User' },
      { value: 'group', label: 'Group' },
      { value: 'role', label: 'Role' },
    ]);
    expect(delegateTypeOf(undefined)).toBe('user');
    expect(delegateTypeOf('Group')).toBe('group');
    expect(delegateTypeOf('team')).toBe('user');
  });
});

describe('the name field follows the type chosen', () => {
  it('in the profile : its label, icon, example and help, said to the user', () => {
    expect(delegateField(t, 'user', { mine: true })).toEqual({
      label: 'Delegate',
      icon: 'user',
      placeholder: 'ldap/maria',
      help: 'Who approves for you, as type/username; a bare name is a local user.',
    });
    expect(delegateField(t, 'group', { mine: true })).toEqual({
      label: 'Group',
      icon: 'users',
      placeholder: 'ldap/DBAs',
      help: 'Any member of the group may approve for you.',
    });
    expect(delegateField(t, 'role', { mine: true })).toEqual({
      label: 'Role',
      icon: 'user-shield',
      placeholder: 'dba',
      help: 'Anyone with the role may approve for you.',
    });
  });

  it('in Settings : the same field, its help about the user delegating', () => {
    expect(delegateField(t, 'group').help).toBe('Any member of the group may approve for them.');
    expect(delegateField(t, 'role').help).toBe('Anyone with the role may approve for them.');
    expect(delegateField(t, 'user').help).toMatch(/for them/);
  });

  it('the profile dialog binds it : the dropdown first, then the name field as the type has it', () => {
    const vue = read('src/components/AppProfileDelegations.vue');
    const dialog = vue.slice(vue.indexOf('<BsModal v-if="dialog"'));
    expect(dialog.indexOf('type="select"')).toBeLessThan(dialog.indexOf('id="af-deleg-to"'));
    expect(dialog).toMatch(/v-model="form\.delegate_type"[\s\S]*?icon="user-check"[\s\S]*?:values="typeChoices"/);
    expect(dialog).toMatch(/\{\{ nameField\.label \}\}/);
    expect(dialog).toMatch(/:icon="nameField\.icon"/);
    expect(dialog).toMatch(/:placeholder="nameField\.placeholder"/);
    expect(dialog).toMatch(/\{\{ nameField\.help \}\}/);
    expect(dialog).toMatch(/list="af-deleg-to-options"/);
    expect(vue).toMatch(/delegateField\(t, form\.value\.delegate_type, \{ mine: true \}\)/);
    expect(vue).toMatch(
      /delegate_type: f\.delegate_type,\s*delegate_to: delegateRefOf\(f\.delegate_type, f\.delegate_to\)/,
    );
  });

  it('Settings > Access > Delegations : the same dropdown and name field', () => {
    const settings = read('src/config/settings.js');
    const block = settings.slice(settings.indexOf('    delegations: {'), settings.indexOf('    labels: {'));
    expect(block).toMatch(/key: 'delegate_type'[\s\S]*?type: 'select'[\s\S]*?values: delegateTypeChoices\(t\)/);
    expect(block).toMatch(/dialogLabel: \(item\) => delegateField\(t, item\.delegate_type\)\.label/);
    expect(block).toMatch(/icon: \(item\) => delegateField\(t, item\.delegate_type\)\.icon/);
    expect(block.indexOf("key: 'delegate_type'")).toBeLessThan(block.indexOf("key: 'delegate_to'"));
    expect(read('src/components/AppAdminMulti.vue')).toMatch(/:icon="textOf\(field\.icon\)"/);
  });
});

describe('the name kept', () => {
  it('a user or a group as type/name, a role by its name', () => {
    expect(delegateRefOf('user', 'bob')).toBe('local/bob');
    expect(delegateRefOf('group', 'ldap/DBAs')).toBe('ldap/DBAs');
    expect(delegateRefOf('group', 'ops')).toBe('local/ops');
    expect(delegateRefOf('role', ' dba ')).toBe('dba');
    expect(delegateRefOf('role', '')).toBe('');
  });
});

describe('the columns', () => {
  it("Delegated to : the type's icon, titled, before the name, escaped", () => {
    const cell = delegateCell(t, { delegate_type: 'group', delegate_to: 'ldap/<DBAs>' });
    expect(cell).toMatch(/^<span class="af-delegate-type" title="Group"><svg[^>]*data-icon="users"/);
    expect(cell).toMatch(/ldap\/&lt;DBAs&gt;$/);
    expect(delegateCell(t, { delegate_to: 'ldap/john' })).toMatch(/data-icon="user"/);
    expect(delegateCell(t, { delegate_type: 'role', delegate_to: 'dba' })).toMatch(
      /data-icon="user-shield"[\s\S]*dba$/,
    );
  });

  it('every list shows it : mine, to me (whose and how), and Settings', () => {
    const [to] = delegationColumns(t);
    expect(to.key).toBe('delegate_to');
    expect(to.render('ldap/DBAs', { delegate_type: 'group', delegate_to: 'ldap/DBAs' })).toMatch(/title="Group"/);
    expect(delegationColumns(t, { user: true }).map((c) => c.key)).toEqual([
      'user',
      'delegate_to',
      'start',
      'end',
      'comment',
    ]);
    expect(read('src/components/AppProfileDelegations.vue')).toMatch(/delegationColumns\(t, \{ user: true \}\)/);
  });
});

describe('the names offered', () => {
  beforeEach(() => axios.get.mockReset());

  it("without the settings : the user's own groups and roles only, no request", async () => {
    const profile = { groups: ['ldap/Ops', 'ldap/DBAs'], roles: ['public', 'dba'], options: {} };
    expect(await delegateSuggestions('group', profile)).toEqual(['ldap/DBAs', 'ldap/Ops']);
    expect(await delegateSuggestions('role', profile)).toEqual([]);
    expect(await delegateSuggestions('user', profile)).toEqual([]);
    expect(axios.get).not.toHaveBeenCalled();
  });

  it("with the settings : the app's users, groups and roles too ; one that fails is left out", async () => {
    const profile = { groups: ['ldap/Ops'], roles: ['admin'], options: { showSettings: true } };
    const answers = {
      '/api/v2/user/': { data: { records: [{ username: 'bob' }, { username: 'ann' }] } },
      '/api/v2/group/': { data: { records: [{ name: 'admins' }] } },
    };
    // the roles' config refused : left out
    axios.get.mockImplementation((url) =>
      url === '/api/v2/settings/config'
        ? Promise.reject(new Error('403'))
        : Promise.resolve(answers[url] || { data: {} }),
    );
    expect(await delegateSuggestions('user', profile)).toEqual(['local/ann', 'local/bob']);
    expect(await delegateSuggestions('group', profile)).toEqual(['ldap/Ops', 'local/admins']);
    expect(await delegateSuggestions('role', profile)).toEqual([]);
  });
});

describe('a role picked from a list', () => {
  // braces : a function returned by beforeEach runs as its teardown, and mockReset returns the mock
  beforeEach(() => {
    axios.get.mockReset();
  });

  it('every role of the app, read by anyone from profile/roles, sorted, each once', async () => {
    axios.get.mockResolvedValue({ data: { records: [{ name: 'dba' }, { name: 'admin' }, { name: 'dba' }] } });
    const profile = { roles: ['default'], options: {} };
    expect(await delegateRoleNames(profile)).toEqual(['admin', 'dba']);
    expect(axios.get).toHaveBeenCalledWith('/api/v2/profile/roles');
  });

  it("the user's own roles when the list cannot be read", async () => {
    axios.get.mockImplementation(() => Promise.reject(new Error('500')));
    expect(await delegateRoleNames({ roles: ['public', 'dba'] })).toEqual(['dba', 'public']);
  });

  it('the dropdown : a first choice asking for one, then every role', () => {
    expect(delegateRoleChoices(t, ['admin', 'dba'])).toEqual([
      { value: '', label: 'Choose a role' },
      { value: 'admin', label: 'admin' },
      { value: 'dba', label: 'dba' },
    ]);
  });

  it('the profile dialog shows the dropdown for a role, the typed field otherwise', () => {
    const vue = read('src/components/AppProfileDelegations.vue');
    const dialog = vue.slice(vue.indexOf('<BsModal v-if="dialog"'));
    expect(dialog).toMatch(
      /<BsInput\s+v-if="isRole"\s+type="select"\s+v-model="form\.delegate_to"[\s\S]*?:values="roleChoices"/,
    );
    expect(dialog).toMatch(/<div v-else class="mb-3">\s*<label class="form-label fw-bold" for="af-deleg-to">/);
    expect(vue).toMatch(/delegateRoleNames\(store\.profile\)/);
  });

  it('Settings > Access > Delegations : the same dropdown, its list from profile/roles', () => {
    const settings = read('src/config/settings.js');
    const block = settings.slice(settings.indexOf('    delegations: {'), settings.indexOf('    labels: {'));
    const to = block.slice(block.indexOf("key: 'delegate_to'"));
    expect(to).toMatch(
      /typeOf: \(item\) => \(delegateTypeOf\(item\.delegate_type\) === 'role' \? 'select' : undefined\)/,
    );
    expect(to).toMatch(/values: 'profile\/roles',\s*valueKey: 'name',\s*labelKey: 'name',\s*clearable: true/);
    expect(read('src/components/AppAdminMulti.vue')).toMatch(/:type="textOf\(field\.typeOf\) \|\| field\.type"/);
  });
});

describe('the texts', () => {
  const KEYS = [
    'delegateTypeHelp',
    'delegateUser',
    'delegateGroup',
    'delegateRole',
    'delegateUserHelpMine',
    'delegateGroupHelpMine',
    'delegateRoleHelpMine',
    'delegateGroupHelp',
    'delegateRoleHelp',
    'type.user',
    'type.group',
    'type.role',
    'chooseRole',
  ];
  const at = (obj, key) => key.split('.').reduce((o, k) => o?.[k], obj);

  it('exist in every language, helps sentences on one line, labels not', () => {
    for (const lang of LANGS) {
      for (const key of KEYS) {
        const text = at(messages[lang].delegations, key);
        expect(typeof text, `${lang} ${key}`).toBe('string');
        expect(text.length, `${lang} ${key}`).toBeGreaterThan(0);
        expect(text, `${lang} ${key}`).not.toMatch(/\u2014/);
        if (/Help/.test(key)) {
          expect(text, `${lang} ${key}`).toMatch(/[.。]$/);
          expect(text.length, `${lang} ${key}`).toBeLessThanOrEqual(90);
        } else expect(text, `${lang} ${key}`).not.toMatch(/[.。]$/);
      }
    }
  });
});
