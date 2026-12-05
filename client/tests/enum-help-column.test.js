// An enum's or a radio's helpColumn : the option picked shows that column's text as the
// field's help line, the field's own help while none (or several) is picked. The rule lives
// in lib/Helpers.js ; the wiring is read from the component source.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Helpers from '@/lib/Helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

describe("an enum's option help", () => {
  const field = { name: 'env', type: 'enum', helpColumn: 'description' };

  it('is the column of the record picked', () => {
    expect(Helpers.optionHelp(field, { name: 'dev', description: 'Rebuilt every night.' })).toBe(
      'Rebuilt every night.',
    );
    expect(Helpers.optionHelp(field, [{ name: 'dev', description: 'One.' }])).toBe('One.');
    expect(Helpers.optionHelp(field, { name: 'x', description: 4 })).toBe('4');
  });

  it('is none when nothing, several or an option without the column is picked', () => {
    expect(Helpers.optionHelp(field, undefined)).toBeUndefined();
    expect(Helpers.optionHelp(field, [{ description: 'a' }, { description: 'b' }])).toBeUndefined();
    expect(Helpers.optionHelp(field, { name: 'prod' })).toBeUndefined();
    expect(Helpers.optionHelp(field, { name: 'prod', description: '  ' })).toBeUndefined();
    expect(Helpers.optionHelp(field, 'dev')).toBeUndefined();
  });

  it('is none without a helpColumn, or on another type', () => {
    expect(Helpers.optionHelp({ type: 'enum' }, { description: 'a' })).toBeUndefined();
    expect(Helpers.optionHelp({ type: 'text', helpColumn: 'description' }, { description: 'a' })).toBeUndefined();
  });
});

describe("a radio's option help", () => {
  const field = {
    name: 'size',
    type: 'radio',
    helpColumn: 'specs',
    values: [{ label: 'Small', value: 'small', specs: '2 vCPU' }, { label: 'Large', value: 'large' }, 'plain'],
  };

  it('is the column of the value picked, found among its values', () => {
    expect(Helpers.optionHelp(field, 'small')).toBe('2 vCPU');
    expect(Helpers.optionHelp(field, 'large')).toBeUndefined();
    expect(Helpers.optionHelp(field, 'plain')).toBeUndefined();
    expect(Helpers.optionHelp(field, undefined)).toBeUndefined();
  });
});

describe('the form', () => {
  it("shows the option's help, else the field's", () => {
    const src = read('src/components/AppForm.vue');
    expect(src).toMatch(/Helpers\.optionHelp\(field, form\.value\[field\.name\]\) \?\? field\.help \?\? ''/);
  });
});
