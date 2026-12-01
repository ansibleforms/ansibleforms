// The Push of local content (lib/pushTarget.js, components/AppPushTargetDialog.vue) : which file
// is local, when the categories and the constants are, which repositories a section offers, and
// the one dialog every section opens.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { designerSource } from './designerSource';
import path from 'path';
import { fileURLToPath } from 'url';
import { SECTION_USAGE, repositoryOfFile, keyIsLocal, pushTargetChoices } from '@/lib/pushTarget';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '..', file), 'utf8');

describe('a file of a files section', () => {
  it('is in the repository its first folder names, else the root one, else local', () => {
    const repos = [
      { name: 'flows', prefix: 'flows' },
      { name: 'plays', prefix: '' },
    ];
    expect(repositoryOfFile('flows/deploy.yaml', repos)).toBe('flows');
    expect(repositoryOfFile('site.yml', repos)).toBe('plays');
    expect(repositoryOfFile('site.yml', [{ name: 'flows', prefix: 'flows' }])).toBe('');
    expect(repositoryOfFile('site.yml', undefined)).toBe('');
    expect(repositoryOfFile('', repos)).toBe('');
  });
});

describe('the categories and the constants', () => {
  it('are local in no repository : their local files, or a base configuration kept locally', () => {
    expect(keyIsLocal({ repository: 'design', local: false, files: ['c.yaml'] })).toBe(false);
    expect(keyIsLocal({ repository: null, local: true, files: ['c.yaml'] }, { baseRepository: 'forms' })).toBe(true);
    expect(keyIsLocal({ repository: null, local: true, files: [] }, { baseRepository: 'forms' })).toBe(false);
    expect(keyIsLocal({ repository: null, local: true, files: [] }, { baseRepository: null })).toBe(true);
    expect(
      keyIsLocal({ repository: null, local: false, files: [] }, { baseRepository: 'forms', configInDatabase: true }),
    ).toBe(true);
    expect(keyIsLocal(null)).toBe(false);
  });
});

describe('the repositories a section offers', () => {
  const formsRepos = [
    { name: 'forms', forms: true },
    { name: 'design', forms: false },
  ];
  it('the forms and the vars files : the forms repositories ; the workflows : their own', () => {
    expect(pushTargetChoices('Forms', { formsRepos })).toEqual(['forms']);
    expect(pushTargetChoices('VarsFiles', { formsRepos })).toEqual(['forms']);
    expect(pushTargetChoices('Workflows', { listingRepositories: [{ name: 'a' }, { name: 'a' }] })).toEqual(['a']);
  });
  it('none for the others : a repository of their usage would hold them already', () => {
    for (const s of ['Playbooks', 'Inventories', 'Categories', 'Constants'])
      expect(pushTargetChoices(s, { formsRepos, listingRepositories: [{ name: 'x' }] })).toEqual([]);
  });
  it('each section has its usage flag', () => {
    expect(SECTION_USAGE.VarsFiles).toBe('use_for_forms');
    expect(SECTION_USAGE.Constants).toBe('use_for_constants');
  });
});

describe('one push dialog', () => {
  it('is the only one : no section keeps a dialog of its own', () => {
    const designer = designerSource();
    expect(designer.match(/<AppPushTargetDialog/g)).toHaveLength(1);
    expect(designer).not.toMatch(/showPushModal/);
  });

  // read from its source, like the other component tests (no .vue compiler in the tests)
  const dialog = read('src/components/AppPushTargetDialog.vue');
  it('pushes the one chosen ; New repository on its own line, only when it may', () => {
    expect(dialog).toMatch(/@click="emit\('push', picked\)"/);
    expect(dialog).toMatch(/:disabled="busy \|\| !picked"/);
    expect(dialog).toMatch(/<div v-if="canCreate" class="mt-2">\s*<BsButton icon="plus"/);
    // the select : its label above it, an icon, and what to do without a repository
    expect(dialog).toMatch(/type="select"\s+icon="code-branch"/);
    expect(dialog).toMatch(/:isFloating="false"/);
    expect(dialog).toMatch(
      /props\.repositories\.length \|\| props\.canCreate \? props\.help : t\('designer\.pushTarget\.noneAsk'\)/,
    );
  });

  it('a new repository given takes the choice', () => {
    expect(dialog).toMatch(
      /if \(props\.selected && props\.repositories\.includes\(props\.selected\)\) picked\.value = props\.selected;/,
    );
  });
});
