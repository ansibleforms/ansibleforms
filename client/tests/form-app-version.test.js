// A form for some versions of AnsibleForms (appVersion, issue #1609), in the Designer : every copy
// of a name is shown, its range next to it ; a copy the running version does not load is edited
// and saved with a warning that nothing here checks it ; only copies one version could load
// together are duplicates. The rules are the form engine's, shared with the server.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { copyStatuses, clashingCopies, isValidRange } from '@engine/appVersion.js';
import { designerSource } from './designerSource.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

describe('the rules, from the shared form engine', () => {
  it('per name : the copy for the version ; the others for other versions, or replaced', () => {
    const forms = [{ name: 'vm' }, { name: 'vm', appVersion: '>=7.9' }, { name: 'vm', appVersion: '<7.9' }];
    expect(copyStatuses(forms, '7.9.0')).toEqual(['replaced', 'used', 'otherVersion']);
    expect(copyStatuses(forms, '7.8.2')).toEqual(['replaced', 'otherVersion', 'used']);
  });

  it('duplicates : only copies one version could load together', () => {
    expect(
      clashingCopies([{ name: 'a' }, { name: 'a', appVersion: '>=7.9' }, { name: 'a', appVersion: '<7.9' }]),
    ).toEqual([]);
    expect(
      clashingCopies([
        { name: 'a', appVersion: '>=7' },
        { name: 'a', appVersion: '7.9.x' },
      ]),
    ).toEqual([1]);
  });

  it('a range is checked as one', () => {
    expect(isValidRange('>=7.5 <7.9')).toBe(true);
    expect(isValidRange('7.8.x || >=7.10')).toBe(true);
    expect(isValidRange('someday')).toBe(false);
  });
});

describe('the Designer', () => {
  // the designer's source, whatever file each part lives in (page, sections, composables)
  const designer = designerSource();
  const visual = read('src/components/AppFormVisualEditor.vue');

  it('its duplicate warning goes by clashing copies, not by name alone', () => {
    expect(designer).toMatch(/var dups = clashingCopies\(parsed\)\.map\(\(i\) => parsed\[i\]\);/);
    expect(designer).not.toMatch(/names\.filter\(\(item, index\) => names\.indexOf\(item\) !== index\)/);
  });

  it('a copy the running version does not load : a warning above both editors', () => {
    expect(
      designer.match(/<div v-if="currentVersionNote" class="alert alert-warning py-2 mb-2" role="alert">/g),
    ).toHaveLength(2);
    expect(designer).toMatch(/copyStatuses\(list, store\.version\)/);
  });

  it('the tree shows a copy’s range', () => {
    expect(designer).toMatch(/v-if="versionOf\(n\.id\)"/);
  });

  it('the Visual tab edits the range, an invalid one marked', () => {
    expect(visual).toMatch(/setText\('appVersion', \$event\.target\.value\)/);
    expect(visual).toMatch(/!isValidRange\(String\(setting\('appVersion'\)\)\)/);
  });

  it('semver is deduped, as yaml, so the shared engine resolves it from the client', () => {
    expect(read('vite.config.mjs')).toMatch(/dedupe: \['vue', 'yaml', 'semver'\]/);
    // and for the tests : CI has no server/node_modules either
    expect(read('vitest.config.mjs')).toMatch(/dedupe: \['vue', 'yaml', 'semver'\]/);
    expect(JSON.parse(read('package.json')).dependencies.semver).toBeTruthy();
  });
});
