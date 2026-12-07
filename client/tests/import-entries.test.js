// The Designer's Import in every section (lib/importEntries.js) : the categories, the constants and
// the execution environments read out of a YAML file whatever its shape, the entries offered (a name
// the section has unchecked), and the checks of a file uploaded as a new one. Then, from the
// sources, that every section offers it through the shared dialogs.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import YAML from 'yaml';
import { withoutComments } from './vueSource.js';
import { DESIGNER_FILES } from './designerSource.js';
import {
  yamlDocuments,
  keyEntriesFromYaml,
  rteDefinitionsFromYaml,
  pickEntries,
  fileAccepted,
  uploadPathProblem,
  inventoryNameProblem,
  inventoryNameFrom,
  inventoryFormatOf,
} from '@/lib/importEntries';

const read = (file) => withoutComments(readFileSync(join(import.meta.dirname, '../src', file), 'utf8'));
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;

// ─── a YAML file read ─────────────────────────────────────────────────────────

describe('a YAML file read', () => {
  test('gives each document, the empty ones left out', () => {
    expect(yamlDocuments('a: 1\n---\n---\n- b\n')).toEqual([{ a: 1 }, ['b']]);
  });

  test('gives nothing at all when a document does not read', () => {
    expect(yamlDocuments('a: 1\n---\nb: [\n')).toBeNull();
  });
});

// ─── the categories and the constants ─────────────────────────────────────────

describe('the categories of a file', () => {
  test('a plain list, a repository file and a base configuration', () => {
    const list = YAML.stringify([{ name: 'Ops', icon: 'cog' }, { name: 'Net' }]);
    expect(keyEntriesFromYaml(list, 'categories').entries.map(([n]) => n)).toEqual(['Ops', 'Net']);
    const repo = YAML.stringify({ controller_categories: [{ name: 'Ops' }] });
    expect(keyEntriesFromYaml(repo, 'categories').entries).toEqual([['Ops', { name: 'Ops' }]]);
    const base = YAML.stringify({ forms: [], categories: [{ name: 'Ops' }], constants: { a: 1 } });
    expect(keyEntriesFromYaml(base, 'categories').entries.map(([n]) => n)).toEqual(['Ops']);
  });

  test('skips a category without a name, and a name given twice', () => {
    const text = YAML.stringify([{ name: 'Ops' }, { icon: 'x' }, 'loose', { name: 'Ops' }, { name: ' Net ' }]);
    const got = keyEntriesFromYaml(text, 'categories');
    expect(got.entries).toEqual([
      ['Ops', { name: 'Ops' }],
      ['Net', { name: 'Net' }],
    ]);
    expect(got.skipped).toBe(3);
  });

  test('says when the file is no YAML', () => {
    expect(keyEntriesFromYaml('- name: [', 'categories')).toEqual({ error: 'badYaml' });
  });
});

describe('the constants of a file', () => {
  test('a plain map, a repository file and a base configuration', () => {
    expect(keyEntriesFromYaml('a: 1\nb: two\n', 'constants').entries).toEqual([
      ['a', 1],
      ['b', 'two'],
    ]);
    expect(keyEntriesFromYaml('controller_constants:\n  a: 1\n', 'constants').entries).toEqual([['a', 1]]);
    expect(keyEntriesFromYaml('forms: []\nconstants:\n  a: 1\n', 'constants').entries).toEqual([['a', 1]]);
  });

  test('a list is no constants', () => {
    const got = keyEntriesFromYaml('- a\n- b\n', 'constants');
    expect(got.entries).toEqual([]);
    expect(got.skipped).toBe(1);
  });
});

// ─── the execution environments ─────────────────────────────────────────────────

describe('the execution environments of a file', () => {
  test('a runner_rte: list, a plain list and a single definition', () => {
    const names = (text) => rteDefinitionsFromYaml(text, NAME).definitions.map((d) => d.name);
    expect(names('runner_rte:\n  - name: rte-a\n  - name: rte-b\n')).toEqual(['rte-a', 'rte-b']);
    expect(names('runner_execution_environments:\n  - name: rte-a\n')).toEqual(['rte-a']);
    expect(names('- name: rte-a\n  python: "3.13"\n')).toEqual(['rte-a']);
    expect(names('name: rte-a\n')).toEqual(['rte-a']);
  });

  test('skips a definition without a name the server takes, and a name given twice', () => {
    const got = rteDefinitionsFromYaml('- name: Bad Name\n- python: "3.13"\n- name: ok\n- name: ok\n', NAME);
    expect(got.definitions).toEqual([{ name: 'ok' }]);
    expect(got.skipped).toBe(3);
  });

  test('says when the file is no YAML', () => {
    expect(rteDefinitionsFromYaml('runner_rte: [', NAME)).toEqual({ error: 'badYaml' });
  });
});

// ─── the entries offered ──────────────────────────────────────────────────────

describe('the entries offered', () => {
  test('each checked ; a name the section has unchecked, off and marked', () => {
    expect(pickEntries(['a', 'b'], ['b'], 'there')).toEqual([
      { name: 'a', label: 'a', include: true, disabled: false, badge: '' },
      { name: 'b', label: 'b', include: false, disabled: true, badge: 'there' },
    ]);
  });
});

// ─── a file uploaded as a new one ─────────────────────────────────────────────

describe('a file uploaded as a new one', () => {
  test('of a kind the section takes', () => {
    expect(fileAccepted('site.yml', [])).toBe(true);
    expect(fileAccepted('hosts', [])).toBe(true);
    expect(fileAccepted('vars.YAML', ['yaml', 'yml'])).toBe(true);
    expect(fileAccepted('vars.json', ['yaml', 'yml'])).toBe(false);
    expect(fileAccepted('yaml', ['yaml', 'yml'])).toBe(false);
  });

  test('at a path of the folder no file nor folder has', () => {
    const existing = ['site.yml', 'roles/web/tasks/main.yml'];
    expect(uploadPathProblem('', existing)).toBe('');
    expect(uploadPathProblem('roles/db/main.yml', existing)).toBe('');
    expect(uploadPathProblem('site.yml', existing)).toBe('taken');
    expect(uploadPathProblem('roles/web', existing)).toBe('taken');
    expect(uploadPathProblem('site.yml/x.yml', existing)).toBe('taken');
    for (const bad of ['/abs.yml', 'a//b.yml', '../up.yml', 'a/./b.yml', 'a\\b.yml', 'dir/']) {
      expect(uploadPathProblem(bad, existing), bad).toBe('invalid');
    }
    expect(uploadPathProblem('notes.txt', existing, true)).toBe('notYaml');
    expect(uploadPathProblem('notes.txt', existing, false)).toBe('');
  });

  test("an inventory's name : the New inventory dialog's rules", () => {
    expect(inventoryNameProblem('', ['prod'])).toBe('');
    expect(inventoryNameProblem('staging', ['prod'])).toBe('');
    expect(inventoryNameProblem('PROD', ['prod'])).toBe('taken');
    expect(inventoryNameProblem('my inventory', [])).toBe('invalid');
    expect(inventoryNameProblem('..', [])).toBe('invalid');
  });

  test("an inventory's name from its file's", () => {
    expect(inventoryNameFrom('production.yaml')).toBe('production');
    expect(inventoryNameFrom('lab hosts.ini')).toBe('lab-hosts');
    expect(inventoryNameFrom('hosts')).toBe('hosts');
    expect(inventoryNameFrom('inventory.yml')).toBe('');
  });

  test('an inventory file is YAML or INI', () => {
    expect(inventoryFormatOf('prod.yml', '')).toBe('yaml');
    expect(inventoryFormatOf('prod.ini', 'all:\n')).toBe('ini');
    expect(inventoryFormatOf('hosts', 'all:\n  hosts:\n    web1:\n')).toBe('yaml');
    expect(inventoryFormatOf('hosts', '[web]\nweb1\nweb2\n')).toBe('ini');
    expect(inventoryFormatOf('hosts', 'web1\nweb2\n')).toBe('ini');
  });
});

// ─── every section offers it ──────────────────────────────────────────────────

describe('Import in every section', () => {
  // the designer's page, its sections and their configuration
  const designer = DESIGNER_FILES.map(read).join('\n');
  const forms = read('components/AppFormsSection.vue');
  const keys = read('components/AppKeySection.vue');
  const files = read('components/AppProjectFiles.vue');
  const rte = read('components/AppRteImages.vue');

  test('the forms, the categories and the constants : the toolbar shows it for each', () => {
    // each section's own actions : the forms', and the one the categories and the constants share
    expect(forms).toMatch(/\{ key: 'import', run: openImport, disabled: busyOrTemplated\.value \}/);
    expect(keys).toMatch(
      /key: 'import',\s+run: openKeyImport,\s+disabled: busyOrTemplated\.value \|\| keyReadOnly\.value/,
    );
    for (const section of ['components/AppCategoriesSection.vue', 'components/AppConstantsSection.vue']) {
      expect(read(section), section).toMatch(/<AppKeySection ref="keySection"/);
      expect(read(section), section).toContain('...(keySection.value?.actions || [])');
    }
    expect(read('pages/designer.vue')).toContain('...(configSection.value?.actions || [])');
  });

  test('the file sections : the toolbar runs their upload, off while they cannot write', () => {
    expect(designer).toMatch(/key: 'import',\s+run: \(\) => f\.importFile\(\),\s+disabled: f\.busy \|\| readOnly/);
    expect(files).toContain('importFile: startImport');
  });

  test('the execution environments : their own actions have it, off while read only', () => {
    expect(rte).toContain("{ key: 'import', run: openImport, disabled: busy.value || props.readOnly }");
  });

  test('every pick goes through the shared dialog, the uploads through the shared upload dialog', () => {
    expect(designer.match(/<AppImportPickDialog\b/g)).toHaveLength(2);
    expect(rte).toMatch(/<AppImportPickDialog\b/);
    expect(files).toMatch(/<AppImportFileDialog\b/);
    // no dialog of its own left in the forms' import
    expect(designer).not.toContain('v-if="showImportModal" @close');
  });
});
