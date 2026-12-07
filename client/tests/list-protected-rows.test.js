// A list's protected rows (#1522) : a row whose protectMarker column is true cannot be
// deleted, and its protectedColumns stay read only, on top of the list's readonlyColumns.
// The rules live in lib/Helpers.js ; the wiring is read from the component source.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Helpers from '@/lib/Helpers';
import { listMarkers, buildFormOutput } from '@engine/output.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

const field = {
  name: 'operations',
  type: 'list',
  subform: 'Operation',
  readonlyColumns: ['id'],
  protectMarker: 'protected',
  protectedColumns: ['operation', 'id'],
};

describe('a protected row', () => {
  it('is one whose marker column is true', () => {
    expect(Helpers.isProtectedRow(field, { protected: true })).toBe(true);
    expect(Helpers.isProtectedRow(field, { protected: 1 })).toBe(true);
    expect(Helpers.isProtectedRow(field, { protected: false })).toBe(false);
    expect(Helpers.isProtectedRow(field, {})).toBe(false);
    expect(Helpers.isProtectedRow({ name: 'a' }, { protected: true })).toBe(false);
    expect(Helpers.isProtectedRow(field, null)).toBe(false);
  });

  it('keeps its protected columns read only, each name once, with the readonlyColumns', () => {
    expect(Helpers.readonlyColumnsFor(field, false, { protected: true })).toEqual(['id', 'operation']);
  });

  it('an unprotected row keeps only the readonlyColumns, a new row none', () => {
    expect(Helpers.readonlyColumnsFor(field, false, { protected: false })).toEqual(['id']);
    expect(Helpers.readonlyColumnsFor(field, true, { protected: true })).toEqual([]);
  });
});

describe('the protect marker in the output', () => {
  it('is one of the list markers', () => {
    expect(listMarkers(field).protect).toBe('protected');
    expect(listMarkers({}).protect).toBe('');
  });

  it('stays on a protected row, even when it is not a subform field', () => {
    const subforms = [{ name: 'Operation', type: 'subform', fields: [{ name: 'operation', type: 'text' }] }];
    const out = buildFormOutput(
      [field],
      { operations: [{ operation: 'create', protected: true }, { operation: 'extra' }] },
      { subforms },
    );
    expect(out.operations).toEqual([{ operation: 'create', protected: true }, { operation: 'extra' }]);
  });
});

describe('the list field', () => {
  const src = read('src/components/AppListField.vue');

  it('never deletes a protected row', () => {
    expect(src).toMatch(
      /function canDelete\(row\) \{\s*if \(Helpers\.isProtectedRow\(props\.field, row\)\) return false;/,
    );
    expect(src).toMatch(/if \(!row \|\| !canDelete\(row\)\) return;/);
  });

  it("edits only the subform's fields, and keeps the row's other columns on save", () => {
    expect(src).toMatch(/row: row \? fieldsOf\(row\) : defaultRow\(\)/);
    expect(src).toMatch(/value = \{ \.\.\.columnsBesideFields\(existing\), \.\.\.value \};/);
  });
});
