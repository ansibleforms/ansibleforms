// The period an Observability page shows (lib/period.js) : when each starts and ends, what it is compared
// with, what was counted in it, its name ; and the tabs of a period of jobs.
import { beforeEach, describe, it, expect } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { firstTodayTab, tabsOfPeriod } from '@/config/settingsTabs';
import { useAppStore } from '@/stores/app';
import {
  countsIn,
  chartTitle,
  dayInstants,
  dayName,
  keptDaysOf,
  periodAt,
  periodBefore,
  periodFrom,
  periodLabel,
  PERIODS,
  rangeText,
  versusText,
} from '@/lib/period';

// a Tuesday
const now = new Date(2026, 11, 29, 15, 30);
const at = (month, day, ...time) => new Date(2026, month - 1, day, ...time);
const read = (path) => readFileSync(resolve(__dirname, '../src', path), 'utf8');

describe('a period', () => {
  it('is one of those offered, today for any other', () => {
    expect(PERIODS.map(periodFrom)).toEqual(PERIODS);
    for (const other of [undefined, '7', 'x']) expect(periodFrom(other)).toBe('today');
  });

  it('has whole days, today the last one of those not over yet', () => {
    const days = (key) => {
      const { from, until, days: n, current } = periodAt(key, 90, now);
      return [dayName(from), dayName(until), n, current];
    };
    expect(days('today')).toEqual(['2026-12-29', '2026-12-30', 1, true]);
    expect(days('week')).toEqual(['2026-12-28', '2026-12-30', 2, true]);
    expect(days('last-week')).toEqual(['2026-12-21', '2026-12-28', 7, false]);
    expect(days('month')).toEqual(['2026-12-01', '2026-12-30', 29, true]);
    expect(days('last-month')).toEqual(['2026-11-01', '2026-12-01', 30, false]);
    expect(days('kept')).toEqual(['2026-10-01', '2026-12-30', 90, true]);
    // a Sunday ends its week, a Monday begins one
    expect(periodAt('week', 90, at(12, 27, 9)).from).toEqual(at(12, 21));
    expect(periodAt('week', 90, at(12, 28, 9)).days).toBe(1);
    // January's last month is of the year before
    expect(dayName(periodAt('last-month', 90, at(1, 5)).from)).toBe('2025-12-01');
  });

  it('compares with the one before, up to the same time when it is not over', () => {
    const before = (key, when = now) => periodBefore(periodAt(key, 90, when), when);
    expect(before('today')).toEqual({ from: at(12, 28), to: at(12, 28, 15, 30) });
    expect(before('week')).toEqual({ from: at(12, 21), to: at(12, 22, 15, 30) });
    expect(before('last-week')).toEqual({ from: at(12, 14), to: at(12, 21) });
    expect(before('month')).toEqual({ from: at(11, 1), to: at(11, 29, 15, 30) });
    expect(before('last-month')).toEqual({ from: at(10, 1), to: at(11, 1) });
    // the 31st, after a month of 30 days : all of it
    expect(before('month', at(12, 31, 9))).toEqual({ from: at(11, 1), to: at(12, 1) });
    expect(before('kept')).toBeNull();
  });

  it('is counted by day, a single one by hour, those with nothing too', () => {
    const items = [
      { at: at(12, 28, 9).toISOString(), failed: 2 },
      { at: at(12, 29, 9, 10).toISOString(), failed: 1, done: 3 },
      { at: at(12, 27, 23).toISOString(), done: 9 },
    ];
    const days = countsIn(items, ['failed', 'done'], periodAt('week', 90, now));
    expect(days.map(({ failed, done, total }) => [failed, done, total])).toEqual([
      [2, 0, 2],
      [1, 3, 4],
    ]);
    const hours = countsIn(items, ['failed', 'done'], periodAt('today', 90, now));
    expect(hours).toHaveLength(24);
    expect(hours.filter((h) => h.total).map((h) => [h.at.getHours(), h.total])).toEqual([[9, 4]]);
  });

  it('is named in the language of the page', () => {
    const t = (key, { n }) => `Last ${n} days`;
    const names = (locale) => PERIODS.map((key) => periodLabel(key, 90, { t, locale }));
    expect(names('en')).toEqual(['Today', 'This week', 'Last week', 'This month', 'Last month', 'Last 90 days']);
    expect(names('es').slice(0, 3)).toEqual(['Hoy', 'Esta semana', 'La semana pasada']);
  });

  it('titles a chart with the period, or the day and the hour picked', () => {
    const i18n = {
      t: (key, more) => (key === 'insights.chart' ? `${more.what}: ${more.period}` : `Last ${more.n} days`),
      locale: 'en',
    };
    const title = (picked, what = 'Runs') => chartTitle(what, { key: 'week', kept: 90, ...picked }, i18n, now);
    expect(title({})).toBe('Runs: this week');
    expect(title({ key: 'kept' })).toBe('Runs: last 90 days');
    expect(title({ day: at(12, 28) })).toBe('Runs: Dec 28, 2026');
    expect(title({ day: at(now.getMonth() + 1, now.getDate()) })).toBe('Runs: today');
    expect(title({ key: 'today', hour: at(now.getMonth() + 1, now.getDate(), 14) })).toBe('Runs: today, 14:00 – 15:00');
    expect(title({ hour: at(12, 28, 23) })).toBe('Runs: Dec 28, 2026, 23:00 – 00:00');
    // the period alone, as a heading of its own
    expect(title({}, '')).toBe('This week');
  });

  it('says the days it is compared with', () => {
    expect(rangeText({ from: at(12, 28), to: at(12, 28, 15, 30) }, 'en')).toBe('Dec 28, 2026 (00:00 – 15:30)');
    expect(rangeText({ from: at(12, 28), to: at(12, 29) }, 'en')).toBe('Dec 28, 2026');
    expect(rangeText({ from: at(12, 14), to: at(12, 21) }, 'en')).toMatch(/^Dec 14\s–\s20, 2026$/);
  });

  it('says what it is compared with in a word, a day by its date', () => {
    const i18n = { t: (key, more) => (more ? `${key} ${more.date}` : key), locale: 'en' };
    expect(versusText('today', at(12, 28), i18n, now)).toBe('insights.versus.today');
    expect(versusText('last-week', at(12, 14), i18n, now)).toBe('insights.versus.last-week');
    // the app was off yesterday, or a day clicked in the chart
    expect(versusText('today', at(12, 26), i18n, now)).toBe('insights.versus.day Dec 26');
    expect(versusText(null, at(12, 28), i18n, now)).toBe('insights.versus.day Dec 28');
  });

  it('a day by its name is the instants of its midnights', () => {
    expect(dayInstants('2026-12-31')).toEqual({
      from: at(12, 31).toISOString(),
      to: new Date(2027, 0, 1).toISOString(),
    });
  });
});

describe('the days kept', () => {
  beforeEach(() => setActivePinia(createPinia()));
  it('are the retention, a year at most and for what is kept for ever', () => {
    useAppStore().keptDays = { jobs: 30, audit: 0, log: 4000, usage: 90 };
    expect(['jobs', 'audit', 'log', 'usage'].map(keptDaysOf)).toEqual([30, 365, 365, 90]);
  });
});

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

describe('the pages', () => {
  const logs = read('pages/logs.vue');
  const audit = read('pages/admin/audit.vue');

  it('every one with a table has the period, before its search', () => {
    for (const page of [
      'components/AppInsight',
      'components/AppUsageHistory',
      'pages/admin/storage',
      'pages/admin/summary',
      'pages/admin/today-jobs',
    ]) {
      const row = read(`${page}.vue`).split('<template #headerActions>')[1].split('</template>')[0];
      expect(row.trim()).toMatch(/^<AppPeriodSelect v-model="periodKey" :kept="keptDays" \/>/);
    }
  });

  it('the logs have the controls of the Insights pages : the search, Columns and Export CSV', () => {
    for (const page of [logs, audit]) {
      const row = page.slice(page.indexOf('<template #controls>'), page.indexOf('<template #default>'));
      expect(row.match(/<(Bs|App)\w+|<select/g)).toEqual(['<BsSearch', '<BsColumnPicker', '<BsButton']);
      expect(row).toContain("t('dataTable.export')");
      expect(page).toContain('<AppInsight');
    }
  });

  it('the Audit log sorts and filters on the server, its export too', () => {
    for (const key of ['time', 'actor', 'action', 'outcome', 'ip']) expect(audit).toContain(`key: '${key}',`);
    expect(audit).toMatch(/watch\(askedFor, \(\) => authenticated\.value && applyFilters\(\)\)/);
    expect(audit).toMatch(/params\.set\('sort', sortKey\.value\)/);
    expect(audit).toMatch(/\/api\/v2\/audit\/download\?/);
  });
});
