// fnArray's filterBy and regexBy in the browser sandbox (Helpers.evalSandbox), the mirror of the
// server's : a value or a rule that is not a text (a boolean, a number) used to throw.
import { describe, it, expect } from 'vitest';
import Helpers from '@/lib/Helpers.js';

const rows = "fnArray.from([{n:'a',on:true,v:10},{n:'b',on:false,v:2},{n:'c'}])";
const names = (call) => Helpers.evalSandbox(`${rows}.${call}.map(x => x.n)`);

describe('fnArray (browser)', () => {
  it('filters by a boolean, a number or their text', () => {
    expect(names('filterBy({on:true})')).toEqual(['a']);
    expect(names("filterBy({on:'true'})")).toEqual(['a']);
    expect(names('filterBy({v:2})')).toEqual(['b']);
    expect(names("filterBy({n:'*'})")).toEqual(['a', 'b', 'c']);
  });

  it('matches a regex against a number, and passes over a missing value', () => {
    expect(names("regexBy({v:'^1'})")).toEqual(['a']);
  });
});
