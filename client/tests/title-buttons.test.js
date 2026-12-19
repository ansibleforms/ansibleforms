// The grey buttons of a title line by their names (lib/titleButtons.js) : each drawn by its icon and
// label, so as wide as the real one in any language ; a table's controls ; each profile view's ; a
// list's Add button in the list's own words ; Select all with the count the list had.
import { describe, it, expect, beforeEach } from 'vitest';
import { BUTTONS, resolveButton, tableButtons, profileButtons } from '@/lib/titleButtons';
import { listControls } from '@/lib/listControls';
import { rememberListTotal } from '@/lib/listSkeleton';
import en from '@/locales/en.js';

// the English words, as vue-i18n would give them
const lookup = (key) => key.split('.').reduce((o, k) => o?.[k], en);
const t = (key, args = {}) => String(lookup(key) ?? key).replace(/\{(\w+)\}/g, (_, k) => args[k] ?? '');
const te = (key) => typeof lookup(key) === 'string';
const i18n = { t, te, locale: 'en' };
const labels = (items) => items.map((w) => resolveButton(w, i18n)).map((b) => (typeof b === 'string' ? b : b?.label));

beforeEach(() => sessionStorage.clear());

describe('the title lines placeholders', () => {
  it('name only buttons whose words exist in English', () => {
    for (const [name, b] of Object.entries(BUTTONS)) expect(te(b.label), name).toBe(true);
  });

  it('draw a table controls, Select all with the count the list had, none when nothing could be ticked', () => {
    expect(labels(tableButtons('users'))).toEqual(['search', 'Select all 0', 'Columns', 'Export CSV']);
    rememberListTotal('users', 46);
    expect(labels(tableButtons('users'))[1]).toBe('Select all 46');
    rememberListTotal('roles', 0);
    expect(
      tableButtons('roles')
        .map((w) => resolveButton(w, i18n))
        .filter(Boolean),
    ).toHaveLength(3);
    expect(labels(tableButtons('x', { selectable: false }))).toEqual(['search', 'Columns', 'Export CSV']);
  });

  it("say a list's Add button as the list does", () => {
    expect(labels(listControls('users')).at(-1)).toBe('Add user');
    expect(labels(listControls('runners')).at(-1)).toBe('Add Runner');
    expect(labels(listControls('repositories')).slice(-3)).toEqual(['Pull all', 'Push all', 'Add repository']);
  });

  it('draw each profile view as its page does', () => {
    expect(profileButtons('account', true)).toEqual(['search', 'columns', 'export']);
    expect(profileButtons('preferences', true)).toEqual(['search', 'save']);
    expect(profileButtons('password', true)).toEqual(['changeOwnPassword']);
    expect(profileButtons('password', false)).toBeNull();
    expect(profileButtons('permissions', true)).toEqual(['columns', 'export', 'search']);
    expect(profileButtons('token', true).at(-1)).toBe('newToken');
  });
});
