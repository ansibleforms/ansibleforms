// A setting that is a list of names, as a dropdown of checkboxes (lib/pickList.js) : all, none, or some.
import { describe, it, expect } from 'vitest';
import { pickedOf, valueOfPicked } from '@/lib/pickList';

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
