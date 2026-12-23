// A wizard step whose field reads an earlier step kept the value worked out when the form opened :
// going back and changing the earlier step launched the job with the old one.
import { describe, it, expect } from 'vitest';
import { earlierReads, earlierValues, targetOf } from '../src/lib/earlierSteps.js';

describe('what a field reads of the earlier steps', () => {
  const steps = ['basics', 'net-work'];

  it('from its expression, its query and its default, each once', () => {
    expect(earlierReads({ expression: "'$(__parent__.basics.a)' + '$(__parent__.basics.a)'" }, steps)).toEqual([
      '__parent__.basics.a',
    ]);
    expect(earlierReads({ query: 'select $(__parent__.net-work.vlan.id)' }, steps)).toEqual([
      '__parent__.net-work.vlan.id',
    ]);
    expect(earlierReads({ default: '$(__parent__.basics.host).local' }, steps)).toEqual(['__parent__.basics.host']);
  });

  it('never from its own step, a later one, its own fields or the vars', () => {
    const expression = '$(__parent__.later.a) $(a) $(__parent__.someVar) $(__parent__.basics)';
    expect(earlierReads({ expression }, steps)).toEqual([]);
  });

  it('nothing for a field without any, or outside a wizard', () => {
    expect(earlierReads({ name: 'a', default: 3 }, steps)).toEqual([]);
    expect(earlierReads({ expression: '$(__parent__.basics.a)' }, [])).toEqual([]);
  });
});

it('the step and field a path leads to', () => {
  expect(targetOf('__parent__.basics.a')).toEqual({ step: 'basics', field: 'a' });
  expect(targetOf('__parent__.net-work.vlan.id')).toEqual({ step: 'net-work', field: 'vlan' });
  expect(targetOf('__parent__.basics.rows[0].id')).toEqual({ step: 'basics', field: 'rows' });
});

describe('what those paths hold', () => {
  const read = (parent) => earlierValues(['__parent__.s1.city.name', '__parent__.s1.rows[0].id'], parent);

  it('is the same text for the same values, another once one changes', () => {
    const before = read({ s1: { city: { name: 'a', x: 1 }, rows: [{ id: 1 }] } });
    expect(read({ s1: { city: { name: 'a', x: 2 }, rows: [{ id: 1 }, { id: 9 }] } })).toBe(before);
    expect(read({ s1: { city: { name: 'b' }, rows: [{ id: 1 }] } })).not.toBe(before);
    expect(read({ s1: { city: { name: 'a' }, rows: [{ id: 2 }] } })).not.toBe(before);
  });

  it('a path that leads nowhere is no value, and null is one', () => {
    expect(read(null)).toBe(read({ s1: {} }));
    expect(earlierValues(['__parent__.s1.a'], { s1: { a: null } })).not.toBe(
      earlierValues(['__parent__.s1.a'], { s1: {} }),
    );
  });
});
