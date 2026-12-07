// A YAML file edited whole, its Visual tab in sync (composables/useWholeFileYaml.js).
//
// The categories' and the constants' files (useKeyFiles) and the execution environments
// (AppRteImages) each wrote the same steps : the file's text the one source of truth, the entry the
// Visual tab edits read from it and written back only when it changed (its comments and the rest
// of the file as they are), changed against the text as read, and the server's text taken after a
// save. One composable does it for both ; here with each one's own reading and writing.
import { describe, it, expect, vi } from 'vitest';
import { nextTick } from 'vue';
import { useWholeFileYaml, savedFile } from '@/composables/useWholeFileYaml';
import { valueIn, withEntries, entriesOf } from '@/lib/keyFiles';
import { rteListIn, withImageFields } from '@/lib/rteImageEdit';

// the constants' file as useKeyFiles reads and writes it
const constantsFile = () =>
  useWholeFileYaml({
    entryOf: (text) => valueIn(text, 'constants', 'constants.yaml'),
    withEntry: (text, before, now) => withEntries(text, 'constants', entriesOf(now, 'constants')),
    sameKey: (value) => JSON.stringify(entriesOf(value, 'constants')),
  });

describe('useWholeFileYaml', () => {
  it('reads the entry, writes a change back with the comments kept, and is changed until saved', () => {
    const file = constantsFile();
    const text = '---\n# the shared ones\ncontroller_constants:\n  a: 1 # first\n';
    file.load({ text, hash: 'h1' });
    expect(file.dirty.value).toBe(false);
    expect(file.entry.value).toEqual({ value: { a: 1 } });
    // the same entries : nothing written
    expect(file.writeEntry({ a: 1 })).toBe(false);
    expect(file.text.value).toBe(text);
    // one added : written back, the comments where they were
    expect(file.writeEntry({ a: 1, b: 2 })).toBe(true);
    expect(file.text.value).toContain('# the shared ones');
    expect(file.text.value).toContain('a: 1 # first');
    expect(file.text.value).toContain('b: 2');
    expect(file.dirty.value).toBe(true);
    file.revert();
    expect(file.text.value).toBe(text);
    expect(file.dirty.value).toBe(false);
  });

  it('a text that does not read is never written into', () => {
    const file = constantsFile();
    file.load({ text: 'controller_constants: [', hash: 'h' });
    expect(file.entry.value.error).toBeTruthy();
    expect(file.writeEntry({ a: 1 })).toBe(false);
    expect(file.text.value).toBe('controller_constants: [');
  });

  it('a text typed in is read by the Visual tab, one written back is not', async () => {
    const onRead = vi.fn();
    const file = useWholeFileYaml({
      entryOf: (text) => {
        const list = rteListIn(text).list;
        return list?.[0] ? { value: list[0] } : { error: 'none' };
      },
      withEntry: (text, before, now) => withImageFields(text, 0, before, now),
      onRead,
    });
    file.load({ text: 'runner_execution_environments:\n  - name: one # kept\n    arch: all\n', hash: 'h' });
    await nextTick();
    expect(onRead).not.toHaveBeenCalled();
    // a field changed in the Visual tab : only that field, the comment kept, not read back
    file.writeEntry({ name: 'one', arch: 'amd64' });
    await nextTick();
    expect(file.text.value).toBe('runner_execution_environments:\n  - name: one # kept\n    arch: amd64\n');
    expect(onRead).not.toHaveBeenCalled();
    // typed in the YAML tab : read
    file.text.value = 'runner_execution_environments:\n  - name: two\n';
    await nextTick();
    expect(onRead).toHaveBeenCalledWith('runner_execution_environments:\n  - name: two\n');
  });

  it('a save takes the text the server wrote, and keeps what was typed meanwhile', () => {
    const file = constantsFile();
    file.load({ text: 'controller_constants:\n  a: 1\n', hash: 'h1' });
    file.text.value = 'controller_constants:\n  a: 2\n';
    const sent = file.text.value;
    file.applySaved(sent, { text: `---\n${sent}`, hash: 'h2' });
    expect(file.read.value).toEqual({ text: `---\n${sent}`, hash: 'h2' });
    expect(file.text.value).toBe(`---\n${sent}`);
    expect(file.dirty.value).toBe(false);
    // typed during the save : kept, and changed
    file.text.value = 'controller_constants:\n  a: 3\n';
    file.applySaved('controller_constants:\n  a: 2\n', { text: '---\ncontroller_constants:\n  a: 2\n', hash: 'h3' });
    expect(file.text.value).toBe('controller_constants:\n  a: 3\n');
    expect(file.dirty.value).toBe(true);
  });

  it('savedFile says what a save did', () => {
    expect(savedFile('a: 1\n', 'a: 1\n', { removed: true })).toEqual({ removed: true });
    expect(savedFile('a: 1\n', 'a: 1\n', { text: '---\na: 1\n', hash: 'h' })).toEqual({
      read: { text: '---\na: 1\n', hash: 'h' },
      saved: '---\na: 1\n',
      shown: '---\na: 1\n',
      rewritten: true,
    });
    expect(savedFile('a: 1\n', 'a: 1\n', { text: 'a: 1\n', hash: 'h' }).rewritten).toBe(false);
  });
});
