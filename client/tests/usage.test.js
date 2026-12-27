// How much is used, as the dashboards say it (lib/usage.js)
import { describe, it, expect } from 'vitest';
import { usageLevel, usageOver } from '@/lib/usage';

describe('what is used', () => {
  it('is a lot from 85 %, too much from 95 %', () => {
    expect([null, 84.9, 85, 95].map(usageLevel)).toEqual(['ok', 'ok', 'warning', 'error']);
  });

  it('has an average and a highest, none without a sample', () => {
    expect(usageOver([1, 2, 6])).toEqual({ average: 3, highest: 6 });
    expect(usageOver([])).toEqual({ average: null, highest: null });
  });
});
