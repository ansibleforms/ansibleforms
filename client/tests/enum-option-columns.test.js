// An enum's or a radio's disabledColumn and defaultColumn : an option whose column is true
// cannot be picked, or is picked when the field has no default. The flag is read by
// lib/Helpers.js ; the wiring is read from the component sources.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Helpers from '@/lib/Helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

describe("an option's flag column", () => {
  it('is true for a true value, false for the texts a database gives for false', () => {
    expect(Helpers.optionFlag({ full: true }, 'full')).toBe(true);
    expect(Helpers.optionFlag({ full: 1 }, 'full')).toBe(true);
    expect(Helpers.optionFlag({ full: 'yes' }, 'full')).toBe(true);
    for (const no of [false, 0, null, '', 'false', '0', 'no', ' FALSE ']) {
      expect(Helpers.optionFlag({ full: no }, 'full')).toBe(false);
    }
  });

  it('is false without a column, on a plain value, or a missing column', () => {
    expect(Helpers.optionFlag({ full: true }, '')).toBe(false);
    expect(Helpers.optionFlag('dev', 'full')).toBe(false);
    expect(Helpers.optionFlag({ name: 'dev' }, 'full')).toBe(false);
  });

  it('makes an option disabled', () => {
    expect(Helpers.isOptionDisabled({ full: true }, 'full')).toBe(true);
    expect(Helpers.isOptionDisabled({ full: false }, 'full')).toBe(false);
  });
});

describe('the dropdown', () => {
  const table = read('src/components/BsInputSelectAdvancedTable.vue');

  it('never picks a disabled option, nor selects it with the others', () => {
    expect(table).toMatch(
      /if \(Helpers\.isOptionDisabled\(items\.value\[index\], props\.disabledColumn\)\) return false;/,
    );
    expect(table).toMatch(
      /filtered\.value\.map\(\(row\) => row\.index\)\.filter\(\(index\) => isSelectable\(index\)\)/,
    );
  });

  it('picks the marked option when the field has no default (an empty one counts as none)', () => {
    expect(table).toMatch(/const noDefault = \[undefined, null, '', '__none__'\]\.includes\(props\.defaultValue\);/);
    expect(table).toMatch(/Helpers\.optionFlag\(values\[i\], props\.defaultColumn\) && isSelectable\(i\)/);
  });
});

describe('the radio', () => {
  it('greys out a disabled value', () => {
    expect(read('src/components/BsInputRadiobuttonRaw.vue')).toMatch(
      /:disabled="disabled \|\| Helpers\.isOptionDisabled\(radiovalue, disabledColumn\)"/,
    );
  });

  it('takes the marked value as its default', () => {
    expect(read('src/components/AppForm.vue')).toMatch(/if \(field\?\.type === 'radio' && field\.defaultColumn\)/);
  });
});

describe("a radio's orientation", () => {
  it('lays its choices side by side unless vertical', () => {
    const radio = read('src/components/BsInputRadiobuttonRaw.vue');
    expect(radio).toMatch(/:inline="orientation !== 'vertical'"/);
    expect(radio).toMatch(/orientation: \{\s*type: String,\s*default: 'horizontal',/);
  });

  it('is handed down from the form', () => {
    expect(read('src/components/AppForm.vue')).toMatch(/:orientation="field\.orientation \|\| 'horizontal'"/);
    expect(read('src/components/BsInputForForm.vue')).toMatch(/:orientation="orientation"/);
  });
});
