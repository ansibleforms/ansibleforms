// The tabs of the Jobs page of a period (config/settingsTabs.js) : one that is over has only the jobs
// that ended in it.
import { describe, it, expect } from 'vitest';
import { firstTodayTab, tabsOfPeriod } from '@/config/settingsTabs';

describe('the tabs of a period of jobs', () => {
  it('one that is over has only those that ended, the others disabled', () => {
    const open = (period) => tabsOfPeriod(period).filter((x) => !x.disabled);
    expect(open({ key: 'today', current: true })).toHaveLength(6);
    expect(open({ key: 'week', current: true })).toHaveLength(6);
    const past = tabsOfPeriod({ key: 'last-week', current: false });
    expect(past.filter((x) => !x.disabled).map((x) => x.key)).toEqual(['success', 'failed']);
    // never opened on one disabled
    expect(firstTodayTab(past)).toBe('success');
    expect(firstTodayTab(past.map((x) => ({ ...x, count: x.key === 'failed' ? 1 : 0 })))).toBe('failed');
  });
});
