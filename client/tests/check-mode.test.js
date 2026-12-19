// The check toggle of a form (lib/checkMode.js, #1728) : when it shows, what it sends.
import { describe, it, expect } from 'vitest';
import { decidesCheck, withCheck, noCheckText } from '@/lib/checkMode';

describe('decidesCheck', () => {
  it('a form that says nothing leaves it to the user', () => {
    expect(decidesCheck(null)).toBe(false);
    expect(decidesCheck({ fields: [{ name: 'a' }] })).toBe(false);
    expect(decidesCheck({ check: false, fields: [] })).toBe(false);
  });

  it('check: true, or a __check__ field anywhere, wins', () => {
    const field = [{ name: '__check__' }];
    expect(decidesCheck({ check: true })).toBe(true);
    expect(decidesCheck({ fields: field })).toBe(true);
    expect(decidesCheck({ fields: [{ name: 'dry', model: '__check__' }] })).toBe(true);
    expect(decidesCheck({ steps: [{ fields: field }] })).toBe(true);
    expect(decidesCheck({ wizard: [{ subform: 's' }], subforms: [{ name: 's', fields: field }] })).toBe(true);
    expect(decidesCheck({ fields: [], subforms: [{ name: 's', fields: field }] })).toBe(false);
  });
});

describe('withCheck', () => {
  it('leaves the form data as it was', () => {
    const data = { a: 1 };
    expect(withCheck(data, {})).toEqual({ a: 1, __check__: true });
    expect(data).toEqual({ a: 1 });
  });

  it('a schedule carries the diff and the mark too, the form deciding its own diff', () => {
    expect(withCheck({}, {}, true)).toEqual({ __check__: true, __checkMode__: true, __diff__: true });
    expect(withCheck({}, { diff: false }, true)).toEqual({ __check__: true, __checkMode__: true });
    expect(withCheck({ __diff__: false }, { fields: [{ name: '__diff__' }] }, true).__diff__).toBe(false);
  });
});

it('noCheckText says why, and nothing while it is not known', () => {
  const t = (key, args) => `${key}:${args.name}`;
  expect(noCheckText(null, t)).toBe('');
  expect(noCheckText({ available: true }, t)).toBe('');
  expect(noCheckText({ available: false, reason: 'runner', name: 'Jenkins' }, t)).toBe('form.noCheck.runner:Jenkins');
});
