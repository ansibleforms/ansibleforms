// The categories and the constants over the files of their repository, as the designer edits
// them (lib/keyFiles.js) : split by file, joined again, the file of each sent with the save.
import { describe, test, expect } from 'vitest';
import YAML from 'yaml';
import { splitByFile, joinFiles, homesOf, namesIn, withEntry, withoutEntry } from '@/lib/keyFiles';

const CATS = YAML.stringify([{ name: 'Ops', icon: 'cog' }, { name: 'Network' }, { name: 'Storage' }]);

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
    expect(YAML.parse(split['categories.yaml'])).toEqual([{ name: 'Ops', icon: 'cog' }, { name: 'Storage' }]);
    expect(split['teams/empty.yaml']).toBe('');
    expect(YAML.parse(joinFiles(split, 'categories').text).map((c) => c.name)).toEqual(['Ops', 'Storage', 'Network']);
    expect(homesOf(split, 'categories')).toEqual({
      Ops: 'categories.yaml',
      Storage: 'categories.yaml',
      Network: 'teams/net.yaml',
    });
  });

  test('a file not read : the join says which, its names unknown', () => {
    const joined = joinFiles({ 'a.yaml': '- name: A\n', 'b.yaml': '- name: [' }, 'categories');
    expect(joined.file).toBe('b.yaml');
    expect(joined.error).toBeTruthy();
    expect(namesIn('- name: [', 'categories')).toBeNull();
    expect(splitByFile('- name: [', 'categories', {}, 'a.yaml')).toBeNull();
  });
});

describe('the constants : a map', () => {
  test('split, a new one named on its own, one moved out', () => {
    const split = splitByFile('env: prod\nvlan: 12\n', 'constants', { vlan: 'net.yaml' }, 'constants.yaml');
    expect(YAML.parse(split['constants.yaml'])).toEqual({ env: 'prod' });
    const added = withEntry(split['constants.yaml'], 'constants', ['env', 'vlan', 'new_constant']);
    expect(YAML.parse(added)).toEqual({ env: 'prod', new_constant_2: '' });
    const out = withoutEntry(split['net.yaml'], 'constants', 'vlan');
    expect(out).toEqual({ text: '', entry: ['vlan', 12] });
    expect(YAML.parse(withEntry(added, 'constants', [], out.entry))).toEqual({
      env: 'prod',
      new_constant_2: '',
      vlan: 12,
    });
  });

  test('a new category : a name of its own', () => {
    expect(YAML.parse(withEntry('', 'categories', ['New category']))).toEqual([
      { name: 'New category 2', icon: 'folder' },
    ]);
  });
});
