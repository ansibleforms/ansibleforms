// The connections turned on or off : repositories, databases, secret stores, credentials and
// registries have an Enabled, as the runners do. Their list shows it first, a yes or no column,
// with Enable or Disable in a row's menu ; their page has its switch at the end of its Details,
// its title above and On or Off beside it, written by Save as the other fields. A repository turned
// off is neither pulled, pushed nor reset : its Pull, Push and Reset greyed, Pull all and Push all
// leaving it alone.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import getSettings, { enabledColumn, enabledToggle } from '@/config/settings';
import { isEnabled } from '@/lib/enabledRecords';
import { toPush } from '@/lib/repositoryUsage';
import en from '@/locales/en';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
// the keys themselves : what a text is, not how it reads
const t = (key) => key;
const all = getSettings(t);
const LISTS = ['repositories', 'databases', 'secretStores', 'credentials', 'registries'];

// ------------------------------------------------------------------
// THE FLAG
// ------------------------------------------------------------------
describe('a connection is on unless it is turned off', () => {
  it('reads the flag as the server keeps it : on without one, off at 0', () => {
    expect(isEnabled({})).toBe(true);
    expect(isEnabled({ enabled: null })).toBe(true);
    expect(isEnabled({ enabled: 1 })).toBe(true);
    expect(isEnabled({ enabled: 0 })).toBe(false);
    expect(isEnabled({ enabled: '0' })).toBe(false);
  });
});

// ------------------------------------------------------------------
// THE LISTS
// ------------------------------------------------------------------
describe('the Enabled column of the connections', () => {
  it.each(LISTS)('%s : Enabled is its first column, a yes or no, not in the dialog', (key) => {
    const columns = all[key].fields.filter((f) => !f.noTable && !(f.key === 'id' && f.hidden));
    expect(columns[0]).toEqual(enabledColumn(t));
    expect(columns[0]).toMatchObject({ key: 'enabled', type: 'checkbox', noInput: true });
  });

  it.each(LISTS)('%s : Enable or Disable in a row menu, the one that changes it', (key) => {
    const actions = all[key].actions;
    const enable = actions.find((a) => a.name === 'enable');
    const disable = actions.find((a) => a.name === 'disable');
    expect(enable.shownWhen({ enabled: 0 })).toBe(true);
    expect(enable.update({})).toEqual({ enabled: 1 });
    expect(disable.shownWhen({ enabled: 1 })).toBe(true);
    expect(disable.update({})).toEqual({ enabled: 0 });
    // Delete stays last
    expect(actions[actions.length - 1].name).toBe('delete');
  });

  it("the runners' column, the same yes or no", () => {
    const runners = all.runners.fields.find((f) => f.key === 'enabled');
    expect(runners).toMatchObject({ key: 'enabled', type: 'checkbox', noInput: true });
  });
});

// ------------------------------------------------------------------
// THE RECORD PAGES
// ------------------------------------------------------------------
describe('the Enabled switch at the end of a connection page Details', () => {
  it('the shared toggle : a switch on the Details tab, its help under it', () => {
    expect(enabledToggle(t, 'help')).toEqual({
      key: 'enabled',
      tab: 'details',
      label: 'settings.common.enabled',
      help: 'help',
      type: 'checkbox',
      isToggle: true,
    });
  });

  it.each([
    ['database', 'databases'],
    ['registry', 'registries'],
  ])('%s page : the toggle after its fields (togglesLast), no Enable nor Disable at once', (page, key) => {
    const src = read(`src/pages/admin/${page}.vue`);
    expect(src).toContain(`enabledToggle(t, t('settings.${key}.enabledHelp'))`);
    expect(src).toContain('togglesLast: true');
    expect(src).toContain("!['edit', 'enable', 'disable'].includes(a.name)");
  });

  it.each([
    ['repository', 'repositories', 'repo'],
    ['secret-store', 'secretStores', 'store'],
    ['credential', 'credentials', 'credential'],
  ])('%s page : the switch last in Details, edited and written by Save', (page, key, id) => {
    const src = read(`src/pages/admin/${page}.vue`);
    // edited as its other fields, on for one from before the flag
    expect(src).toMatch(/const EDITED = \[[\s\S]*?'enabled',\s*\];/);
    expect(src).toMatch(/enabled(: | = )isEnabled\(record\)/);
    // the shared switch, its help the type's
    expect(src).toContain(`id="af-${id}-enabled"`);
    expect(src).toContain('v-model="edit.enabled"');
    expect(src).toContain(`:help="t('settings.${key}.enabledHelp')"`);
    // last of the Details : the next tab comes right after it
    const details = src.slice(src.indexOf("tabShown('details')"));
    const end = details.indexOf('</template>\n', details.indexOf('<AppEnabledSwitch'));
    expect(details.slice(details.indexOf('<AppEnabledSwitch'), end)).not.toMatch(/<BsInput|<div v-show/);
  });

  it('the switch component : its title above, the switch, its help', () => {
    const src = read('src/components/AppEnabledSwitch.vue');
    expect(src).toContain('class="form-label fw-bold d-block"');
    expect(src).toContain('<BsSwitch :id="id" v-model="model"');
    expect(src).toContain('<div v-if="help" class="form-text">{{ help }}</div>');
  });
});

// ------------------------------------------------------------------
// A REPOSITORY TURNED OFF
// ------------------------------------------------------------------
describe('a repository turned off', () => {
  const action = (name) => all.repositories.actions.find((a) => a.name === name);

  it('has its Pull, Push and Reset greyed in its row menu', () => {
    expect(action('trigger').enabledWhen({ enabled: 0 })).toBe(false);
    expect(action('trigger').enabledWhen({ enabled: 1 })).toBe(true);
    expect(action('sync').enabledWhen({ enabled: 0, unpushed: true })).toBe(false);
    expect(action('sync').enabledWhen({ enabled: 1, unpushed: true })).toBe(true);
    expect(action('reset').enabledWhen({ enabled: 0 })).toBe(false);
  });

  it('is left alone by Pull all and Push all', () => {
    const flag = { use_for_forms: 1, unpushed: true };
    expect(
      toPush([
        { name: 'on', ...flag },
        { name: 'off', ...flag, enabled: 0 },
      ]).map((r) => r.name),
    ).toEqual(['on']);
    expect(read('src/pages/admin/repositories.vue')).toContain(
      '(Array.isArray(result.data.records) ? result.data.records : []).filter(isEnabled)',
    );
  });

  it('has its page Pull, Push and Reset greyed until it is on again', () => {
    const src = read('src/pages/admin/repository.vue');
    expect(src).toContain('const enabled = computed(() => isEnabled(repo.value));');
    expect(src).toContain(`:disabled="running || !enabled" @click="run('clone')"`);
    expect(src).toContain(`:disabled="running || !enabled" @click="run('reset')"`);
    expect(src).toContain(':disabled="running || !enabled || !canPush || !repo?.unpushed"');
  });
});

// ------------------------------------------------------------------
// THE TEXTS
// ------------------------------------------------------------------
describe('the texts of the Enabled', () => {
  it('a label and a help line per type, each a sentence', () => {
    expect(en.settings.common.enabled).toBe('Enabled');
    for (const key of LISTS) expect(en.settings[key].enabledHelp).toMatch(/^Turned off, .+\.$/);
  });
});
