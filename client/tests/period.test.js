// The period an Observability page shows (lib/period.js) : when each starts and ends, what it is compared
// with, what was counted in it, its name ; and the tabs of a period of jobs.
import { beforeEach, describe, it, expect } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import Time from '@/lib/Time';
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

// (the zone of the times shown, UTC but in the tests of it, whatever the machine's)
const moment = (wall) => Time.fromWallClock(wall, Time.zone());

// a Tuesday
const now = new Date(2026, 11, 29, 15, 30);
const at = (month, day, ...time) => new Date(2026, month - 1, day, ...time);
const read = (path) => readFileSync(resolve(__dirname, '../src', path), 'utf8');

beforeEach(() => setActivePinia(createPinia()));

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
      { at: moment(at(12, 28, 9)), failed: 2 },
      { at: moment(at(12, 29, 9, 10)), failed: 1, done: 3 },
      { at: moment(at(12, 27, 23)), done: 9 },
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

  it('counts by the clock the times are shown on, or the one given', () => {
    // 23:30 UTC of the 28th is the 29th in Madrid
    const items = [{ at: '2026-12-28T23:30:00.000Z', done: 1 }];
    const counts = (...clock) => countsIn(items, ['done'], periodAt('week', 90, now), ...clock).map((d) => d.done);
    expect(counts()).toEqual([1, 0]);
    useAppStore().timezone = 'Europe/Madrid';
    expect(counts()).toEqual([0, 1]);
    expect(counts((when) => Time.toWallClock(when, 'America/New_York'))).toEqual([1, 0]);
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
      from: '2026-12-31T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z',
    });
    useAppStore().timezone = 'Europe/Madrid';
    expect(dayInstants('2026-12-31')).toEqual({ from: '2026-12-30T23:00:00.000Z', to: '2026-12-31T23:00:00.000Z' });
    // the day the clocks go forward has 23 hours
    expect(dayInstants('2026-03-29')).toEqual({ from: '2026-03-28T23:00:00.000Z', to: '2026-03-29T22:00:00.000Z' });
  });
});

describe('the days kept', () => {
  it('are the retention, a year at most and for what is kept for ever', () => {
    useAppStore().keptDays = { jobs: 30, audit: 0, log: 4000, usage: 90 };
    expect(['jobs', 'audit', 'log', 'usage'].map(keptDaysOf)).toEqual([30, 365, 365, 90]);
  });
});

describe('the pages', () => {
  it('every one with the period has it first on its title line', () => {
    const pages = readdirSync(resolve(__dirname, '../src'), { recursive: true })
      .filter((path) => path.endsWith('.vue'))
      .map(read)
      .filter((page) => page.includes('<AppPeriodSelect'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      const row = page.split('<template #headerActions>')[1].split('</template>')[0];
      expect(row.trim()).toMatch(/^<AppPeriodSelect v-model="periodKey" :kept="keptDays" \/>/);
    }
  });
});
