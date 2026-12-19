// Profile > Account's tables (components/AppProfileAccount.vue) : the same columns as the Users,
// Groups and Roles lists of Settings > Access, from the lists' own definitions, read only.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import getSettings from '@/config/settings';
import { roleListColumns } from '@/config/roles';
import { fieldColumns } from '@/lib/dataTable';
import { listColumns } from '@/lib/listSkeleton';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');
const t = (key) => key;

describe('the account tables', () => {
  it('take the lists own columns : no password, a hidden field hidden by default', () => {
    const users = fieldColumns(getSettings(t).users.fields);
    expect(users.map((c) => c.key)).toContain('username');
    expect(users.map((c) => c.key)).not.toContain('password');
    expect(users.find((c) => c.key === 'stored_job_count').defaultHidden).toBe(true);
    expect(fieldColumns(getSettings(t).groups.fields).map((c) => c.key)).toContain('source');
  });

  it('show a select field naming a parent list by the render given, a field render first', () => {
    const fields = [
      { key: 'group_id', label: 'Group', type: 'select', parent: 'group' },
      { key: 'own', label: 'Own', type: 'select', parent: 'group', render: () => 'mine' },
    ];
    const [plain, own] = fieldColumns(fields, { selectRender: () => () => 'parent' });
    expect(plain.render(1)).toBe('parent');
    expect(own.render(1)).toBe('mine');
    expect(fieldColumns(fields)[0].render).toBeUndefined();
  });

  it('render the roles as the Roles list : the Required badge, All for the role everyone has', () => {
    const [name, description, users] = roleListColumns(t);
    expect(name.render('admin', { required: true })).toContain('af-required-badge');
    expect(name.render('<b>', { required: false })).toBe('&lt;b&gt;');
    expect(description.render('')).toBe('–');
    expect(users.render(null)).toBe('settings.settingsPage.roleUsersAll');
    expect(users.render(3)).toBe('3');
  });

  it('are the lists : the same definitions, read only, the placeholders the lists without tick or menu', () => {
    expect(read('pages/admin/roles.vue')).toMatch(/roleListColumns\(t\)/);
    expect(read('components/AppAdminMulti.vue')).toMatch(/fieldColumns\(fields\.value/);
    const view = read('components/AppProfileAccount.vue');
    expect(view).toMatch(/:selectable="false"/);
    expect(view).not.toMatch(/row-actions/);
    expect(listColumns('account/roles')).toEqual(
      listColumns('roles').filter((c) => !['check', 'menu'].includes(c.kind)),
    );
  });
});
