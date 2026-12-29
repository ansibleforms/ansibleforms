// A setting that is a list of names, as a dropdown of checkboxes (lib/pickList.js) : all, none, or some.
import { describe, it, expect } from 'vitest';
import { listOf, partOfText, partsOf, pickedOf, textOfPart, valueOfPicked } from '@/lib/pickList';

const FIELDS = ['username', 'email', 'groups'];

describe('a list of names', () => {
  it('empty or all is every one, none is none, in any case', () => {
    for (const all of ['', null, 'all', 'ALL', ' , ']) expect(pickedOf(all, FIELDS)).toEqual(FIELDS);
    expect(pickedOf('None', FIELDS)).toEqual([]);
  });

  it('some of them, in the order offered ; one written by hand is kept', () => {
    expect(pickedOf(' groups, username ', FIELDS)).toEqual(['username', 'groups']);
    expect(pickedOf('mine,email,mine', FIELDS)).toEqual(['email', 'mine']);
  });

  it('is written back the same : all of them is the default, empty', () => {
    expect(valueOfPicked(FIELDS, FIELDS)).toBe('');
    expect(valueOfPicked([], FIELDS)).toBe('none');
    expect(valueOfPicked(['email', 'mine'], FIELDS)).toBe('email,mine');
  });
});

it('a list with commas or spaces between, each name once', () => {
  expect(listOf(' a.com, 10.0.0.0/8  b.com,a.com ,')).toEqual(['a.com', '10.0.0.0/8', 'b.com']);
  expect(listOf('')).toEqual([]);
});

describe('the names of a pattern', () => {
  it('are its alternatives ; one in brackets or escaped does not split', () => {
    expect(partsOf('password|secret|token|secret')).toEqual(['password', 'secret', 'token']);
    expect(partsOf('^my_(key|pin)$|a\\|b|[|(]x')).toEqual(['^my_(key|pin)$', 'a\\|b', '[|(]x']);
    expect(partsOf('')).toEqual([]);
  });

  it('a text typed is matched as it is, and shown so ; a regular expression stays one', () => {
    expect(partOfText('[low]')).toBe('\\[low\\]');
    for (const text of ['[low]', 'a|b', 'C:\\dir', 'pin_code', '(']) {
      expect(partsOf(partOfText(text))).toEqual([partOfText(text)]);
      expect(new RegExp(`^${partOfText(text)}$`).test(text)).toBe(true);
      expect(textOfPart(partOfText(text))).toBe(text);
    }
    expect(textOfPart('^my_.*')).toBe('^my_.*');
  });

  it('a word matches on its own, and is shown plain', () => {
    expect(partOfText('low', true)).toBe('\\blow\\b');
    const low = new RegExp(partOfText('low', true), 'i');
    expect(['[low] Read', 'Low disk', 'Allow the port', 'slow'].map((name) => low.test(name))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    for (const text of ['low', '[low]', 'web server', '(x)'])
      expect(textOfPart(partOfText(text, true), true)).toBe(text);
  });
});
