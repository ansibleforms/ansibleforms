// A day kept in an address or named by the server (YYYY-MM-DD), and the tabs of a day of jobs
import { describe, it, expect } from 'vitest';
import { isoDay, pickOfDay } from '@/lib/datePick';
import { firstTodayTab, tabsOfDay } from '@/config/settingsTabs';

describe('a day written as text', () => {
  it('is read back as it was written, one that does not exist is none', () => {
    expect(pickOfDay('2026-12-07')).toEqual({ year: 2026, month: 12, day: 7 });
    expect(isoDay(pickOfDay('2024-02-29'))).toBe('2024-02-29');
    for (const wrong of [undefined, '', 'x', '2026-02-29', '2026-13-01', '2026-00-10', '2026-1-1']) {
      expect(pickOfDay(wrong)).toBeNull();
    }
  });
});

describe('the tabs of a day of jobs', () => {
  it('another day than today has only those that ended, the others disabled', () => {
    expect(tabsOfDay(true).some((x) => x.disabled)).toBe(false);
    expect(tabsOfDay(false).map((x) => x.key)).toEqual(tabsOfDay(true).map((x) => x.key));
    const open = tabsOfDay(false).filter((x) => !x.disabled);
    expect(open.map((x) => x.key)).toEqual(['success', 'failed']);
    // never opened on one disabled
    expect(firstTodayTab(tabsOfDay(false))).toBe('success');
    expect(firstTodayTab(tabsOfDay(false).map((x) => ({ ...x, count: x.key === 'failed' ? 1 : 0 })))).toBe('failed');
  });
});
