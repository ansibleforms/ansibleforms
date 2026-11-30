// The categories and the constants over the files of their repository, as the designer edits
// them (lib/keyFiles.js) : each file's text whole (its top key, its comments), joined again, the
// base configuration's text ('') the value alone ; the Visual tab's entries laid back into a
// file's text without touching the rest of it.
import { describe, test, expect } from 'vitest';
import YAML from 'yaml';
import {
  splitByFile,
  joinFiles,
  homesOf,
  namesIn,
  withEntry,
  withoutEntry,
  withEntries,
  valueIn,
  entriesOf,
  namesGone,
} from '@/lib/keyFiles';

const CATS = YAML.stringify([{ name: 'Ops', icon: 'cog' }, { name: 'Network' }, { name: 'Storage' }]);
// a file as it is on disk : comments around the key and in the entries
const FILE =
  '# the menu of the ops team\ncontroller_categories:\n  # every form falls back to it\n  - name: Default\n    icon: bars\n\n  - name: Ops # the ops team\n    icon: server\n';

describe('the categories split by file and joined again', () => {
  test('each to the file it is in, a new one to the fallback ; joined in the files order', () => {
    const split = splitByFile(
      CATS,
      'categories',
      { Network: 'teams/net.yaml', Ops: 'categories.yaml' },
      'categories.yaml',
      ['categories.yaml', 'teams/empty.yaml'],
    );
    expect(Object.keys(split).sort()).toEqual(['categories.yaml', 'teams/empty.yaml', 'teams/net.yaml']);
    // a file's text : under its top key
    expect(YAML.parse(split['categories.yaml'])).toEqual({
      controller_categories: [{ name: 'Ops', icon: 'cog' }, { name: 'Storage' }],
    });
    expect(split['teams/empty.yaml']).toBe('');
    expect(YAML.parse(joinFiles(split, 'categories').text).map((c) => c.name)).toEqual(['Ops', 'Storage', 'Network']);
    expect(homesOf(split, 'categories')).toEqual({
      Ops: 'categories.yaml',
      Storage: 'categories.yaml',
      Network: 'teams/net.yaml',
    });
  });

  test("the base configuration's text ('') : the value alone", () => {
    const split = splitByFile(CATS, 'categories', {}, '', ['']);
    expect(YAML.parse(split[''])).toEqual(YAML.parse(CATS));
    expect(namesIn(split[''], 'categories')).toEqual(['Ops', 'Network', 'Storage']);
  });

  test('split again over the texts the files have : their comments kept', () => {
    const split = splitByFile(
      YAML.stringify([
        { name: 'Default', icon: 'bars' },
        { name: 'Ops', icon: 'server' },
        { name: 'New', icon: 'folder' },
      ]),
      'categories',
      { Default: 'categories.yaml', Ops: 'categories.yaml' },
      'categories.yaml',
      ['categories.yaml'],
      { 'categories.yaml': FILE },
    );
    expect(split['categories.yaml']).toContain('# the menu of the ops team');
    expect(split['categories.yaml']).toContain('# every form falls back to it');
    expect(split['categories.yaml']).toContain('# the ops team');
    expect(namesIn(split['categories.yaml'], 'categories', 'categories.yaml')).toEqual(['Default', 'Ops', 'New']);
  });

  test('a file not read : the join says which, its names unknown', () => {
    const joined = joinFiles(
      { 'a.yaml': 'controller_categories:\n  - name: A\n', 'b.yaml': '- name: [' },
      'categories',
    );
    expect(joined.file).toBe('b.yaml');
    expect(joined.error).toBeTruthy();
    expect(namesIn('- name: [', 'categories')).toBeNull();
    expect(splitByFile('- name: [', 'categories', {}, 'a.yaml')).toBeNull();
    // a file's text that is not a map of its key
    expect(valueIn('- name: A\n', 'categories', 'a.yaml').error).toBeTruthy();
  });
});

describe("a file's entries set from the Visual tab", () => {
  test('one category changed : the comments elsewhere in the file kept, its own entry rewritten', () => {
    const read = valueIn(FILE, 'categories', 'categories.yaml');
    const entries = entriesOf(read.value, 'categories');
    entries[1] = ['Ops', { name: 'Ops', icon: 'gear' }];
    const next = withEntries(FILE, 'categories', entries);
    expect(next).toContain('# the menu of the ops team');
    expect(next).toContain('# every form falls back to it');
    expect(YAML.parse(next).controller_categories).toEqual([
      { name: 'Default', icon: 'bars' },
      { name: 'Ops', icon: 'gear' },
    ]);
  });

  test('the same entries : the text as it is, byte for byte', () => {
    const entries = entriesOf(valueIn(FILE, 'categories', 'categories.yaml').value, 'categories');
    expect(withEntries(FILE, 'categories', entries)).toBe(FILE);
  });

  test('a constant added : the others and their comments kept', () => {
    const text = 'controller_constants:\n  # where the backups go\n  backup_host: nas01\n';
    const entries = [...entriesOf(valueIn(text, 'constants', 'c.yaml').value, 'constants'), ['smtp', 'mail01']];
    const next = withEntries(text, 'constants', entries);
    expect(next).toContain('# where the backups go');
    expect(YAML.parse(next)).toEqual({ controller_constants: { backup_host: 'nas01', smtp: 'mail01' } });
  });

  test('an empty file : its top key and its entries', () => {
    expect(YAML.parse(withEntries('', 'constants', [['a', 1]]))).toEqual({ controller_constants: { a: 1 } });
  });

  test('the entries a save would remove : named', () => {
    const now = FILE.replace('\n  - name: Ops # the ops team\n    icon: server\n', '\n');
    expect(namesGone(FILE, now, 'categories', 'categories.yaml')).toEqual(['Ops']);
    expect(namesGone(FILE, FILE, 'categories', 'categories.yaml')).toEqual([]);
    expect(namesGone(FILE, '- [', 'categories', 'categories.yaml')).toEqual([]);
  });
});

describe('the constants : a map', () => {
  test('split, a new one named on its own, one moved out', () => {
    const split = splitByFile('env: prod\nvlan: 12\n', 'constants', { vlan: 'net.yaml' }, 'constants.yaml');
    expect(YAML.parse(split['constants.yaml'])).toEqual({ controller_constants: { env: 'prod' } });
    const added = withEntry(split['constants.yaml'], 'constants', ['env', 'vlan', 'new_constant'], undefined, 'c.yaml');
    expect(YAML.parse(added)).toEqual({ controller_constants: { env: 'prod', new_constant_2: '' } });
    const out = withoutEntry(split['net.yaml'], 'constants', 'vlan', 'net.yaml');
    expect(out).toEqual({ text: '', entry: ['vlan', 12] });
    expect(YAML.parse(withEntry(added, 'constants', [], out.entry, 'c.yaml'))).toEqual({
      controller_constants: { env: 'prod', new_constant_2: '', vlan: 12 },
    });
  });

  test("a new category : a name of its own (the base configuration's text, the value alone)", () => {
    expect(YAML.parse(withEntry('', 'categories', ['New category']))).toEqual([
      { name: 'New category 2', icon: 'folder' },
    ]);
  });
});
