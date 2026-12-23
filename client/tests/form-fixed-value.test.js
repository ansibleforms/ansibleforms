// A fixed `value:` of false, 0 or '' on an expression or yaml field is a value like any other :
// the form fills it in, and it reaches the extravars.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hasFixedValue } from '@engine/values.js';

const src = readFileSync(resolve(__dirname, '../src/components/AppForm.vue'), 'utf8');

describe('a fixed value on a field', () => {
  it('counts when it is false, 0 or empty, not when there is none', () => {
    for (const value of [false, 0, '', 'eu']) expect(hasFixedValue({ type: 'expression', value })).toBe(true);
    for (const value of [undefined, null]) expect(hasFixedValue({ type: 'expression', value })).toBe(false);
    expect(hasFixedValue({ type: 'yaml', value: false })).toBe(true);
    expect(hasFixedValue({ type: 'enum', value: false })).toBe(false);
  });

  it('is what the form tests, to work the field out and to fill it in', () => {
    expect(src).toMatch(/\['isDynamic'\] =\s*!!\([^;]*\) \|\| hasFixedValue\(item\);/);
    expect(src).toMatch(/else if \(\(item\.value \|\| hasFixedValue\(item\)\) && flag == undefined\)/);
  });
});
