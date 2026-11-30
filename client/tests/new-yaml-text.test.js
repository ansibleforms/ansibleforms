// Every YAML file the app creates starts with the document start marker (---), as Ansible and
// yamllint want it (lib/newYamlText.js) : a new workflow file, a new file of the categories or the
// constants. An existing file keeps the start it has, with or without the marker ; the end marker
// (...) is never written.
import { describe, test, expect } from 'vitest';
import YAML from 'yaml';
import { newYamlText, hasYamlStart } from '@/lib/newYamlText';
import { workflowSkeleton } from '@/config/workflowFile';
import { splitByFile, withEntry, withEntries } from '@/lib/keyFiles';

describe('the helper', () => {
  test("the marker found after comments, empty lines and directives ; a key or a '---x' is none", () => {
    for (const text of [
      '---\na: 1\n',
      '--- # start\na: 1\n',
      '# header\n\n---\na: 1\n',
      '%YAML 1.2\n---\na: 1\n',
      '---',
    ]) {
      expect(hasYamlStart(text)).toBe(true);
    }
    for (const text of ['', 'a: 1\n', '# only a comment\n', '---x: 1\n', 'a: 1\n---\nb: 2\n']) {
      expect(hasYamlStart(text)).toBe(false);
    }
  });

  test('a new text gets the marker once, never the end marker', () => {
    expect(newYamlText('a: 1\n')).toBe('---\na: 1\n');
    expect(newYamlText('---\na: 1\n')).toBe('---\na: 1\n');
    expect(newYamlText('')).toBe('---\n');
    expect(newYamlText('a: 1\n')).not.toMatch(/\.\.\./);
  });
});

describe('the files the app creates', () => {
  test('a new workflow file', () => {
    const text = workflowSkeleton('deploy');
    expect(text).toMatch(/^---\ncontroller_workflows:\n/);
    expect(YAML.parse(text).controller_workflows[0].name).toBe('deploy');
  });

  test('a new file of the categories or the constants, and the base entries moved into one', () => {
    expect(withEntry('', 'categories', [], undefined, 'cats.yaml')).toMatch(
      /^---\ncontroller_categories:\n {2}- name: New category\n/,
    );
    const split = splitByFile('env: prod\nvlan: 12\n', 'constants', { vlan: 'net.yaml' }, 'constants.yaml');
    expect(split['constants.yaml']).toBe('---\ncontroller_constants:\n  env: prod\n');
    expect(split['net.yaml']).toBe('---\ncontroller_constants:\n  vlan: 12\n');
  });
});

describe('an existing file keeps its start', () => {
  test('without the marker : still without it', () => {
    const text = 'controller_constants:\n  env: prod\n';
    const next = withEntry(text, 'constants', ['env'], undefined, 'c.yaml');
    expect(next.startsWith('controller_constants:\n')).toBe(true);
    expect(withEntries(text, 'constants', [['env', 'test']])).toBe('controller_constants:\n  env: test\n');
  });

  test('with the marker : still with it', () => {
    const text = '---\ncontroller_constants:\n  env: prod\n';
    const next = withEntry(text, 'constants', ['env'], undefined, 'c.yaml');
    expect(next.startsWith('---\ncontroller_constants:\n')).toBe(true);
    expect(withEntries(text, 'constants', [['env', 'test']])).toBe('---\ncontroller_constants:\n  env: test\n');
  });
});
