// A setting that is a list of names, as a dropdown of checkboxes (lib/pickList.js) : all, none, or some.
import { describe, it, expect } from 'vitest';
import { isPart, partsOf, pickedOf, valueOfPicked } from '@/lib/pickList';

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

describe('the names of a pattern', () => {
  it('are its alternatives ; one in brackets or escaped does not split', () => {
    expect(partsOf('password|secret|token|secret')).toEqual(['password', 'secret', 'token']);
    expect(partsOf('^my_(key|pin)$|a\\|b|[|(]x')).toEqual(['^my_(key|pin)$', 'a\\|b', '[|(]x']);
    expect(partsOf('')).toEqual([]);
  });

  it('one that does not compile is refused', () => {
    expect(isPart('api_key')).toBe(true);
    for (const bad of ['', '|', '(', '[a']) expect(isPart(bad)).toBe(false);
  });
});
