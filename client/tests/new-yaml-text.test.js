// Every YAML file the app creates starts with the document start marker (---), as Ansible and
// yamllint want it (lib/newYamlText.js) : a new workflow file, a new file of the categories or the
// constants. An existing file keeps the start it has while it is edited, with or without the marker ;
// its save gives it the marker on the server, and the editor then shows the text written. The end
// marker (...) is never written.
import { describe, test, expect } from 'vitest';
import YAML from 'yaml';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newYamlText, hasYamlStart, savedTexts } from '@/lib/newYamlText';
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

describe('a file saved : the editor shows the text the server wrote', () => {
  const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const source = (file) => readFileSync(path.join(SRC, file), 'utf8');

  test('the text written is the saved one ; the editor shows it while it has the text sent', () => {
    expect(savedTexts('a: 2\n', 'a: 2\n', '---\na: 2\n')).toEqual({ saved: '---\na: 2\n', shown: '---\na: 2\n' });
    // typed during the save : kept, the file seen as changed
    expect(savedTexts('a: 2\n', 'a: 3\n', '---\na: 2\n')).toEqual({ saved: '---\na: 2\n', shown: 'a: 3\n' });
    // no text in the answer : the text sent
    expect(savedTexts('a: 2\n', 'a: 2\n', undefined)).toEqual({ saved: 'a: 2\n', shown: 'a: 2\n' });
  });

  test("each save of a whole file takes the server's text : a project file, an execution environment's, a key file", () => {
    expect(source('components/AppProjectFiles.vue')).toMatch(
      /const after = savedTexts\(sent, content\.value, res\.data\?\.content\);\s+loadedContent\.value = after\.saved;\s+content\.value = after\.shown;/,
    );
    // a whole file's YAML (useWholeFileYaml) : the text written read from now on, and the editor's
    const whole = source('composables/useWholeFileYaml.js');
    expect(whole).toMatch(/const after = savedTexts\(sent, shown, data\?\.text\);/);
    expect(whole).toMatch(/read\.value = after\.read;\s+text\.value = after\.shown;/);
    // an execution environment's file
    expect(source('components/AppRteImages.vue')).toMatch(/rteFile\.applySaved\(sent, res\.data\);/);
    // the categories' and the constants' files (useKeyFiles), saved by the configuration's save
    const designer = source('composables/useKeyFiles.js') + source('composables/useDesignerConfig.js');
    expect(designer).toMatch(/savedFile\(f\.text, keyBuffers\.value\[key\]\[f\.file\], res\.data\)/);
    expect(designer).toMatch(
      /if \(f\.file in keyBuffers\.value\[key\]\) keyBuffers\.value\[key\]\[f\.file\] = after\.shown;/,
    );
    // the baseline reads the text written : the file is not seen as changed after its save
    expect(designer).toMatch(/withWrittenTexts\(baseline, await saveKeyTexts\(baseline\.raw\.keyBuffers\)\);/);
    expect(designer).toMatch(
      /function withWrittenTexts\(baseline, rewritten\) \{[\s\S]{0,300}baseline\.snapshot = JSON\.stringify\(snapshot\);/,
    );
  });
});
