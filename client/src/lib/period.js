/******************************************************************/
/*                                                                */
/*  The period an Observability page shows (AppPeriodSelect) :    */
/*  today, this week or the last one, this month or the last one, */
/*  or all the days kept (the retention). When each one starts    */
/*  and ends, the one it is compared with, what was counted in it */
/*  by day or by hour, and its name in the page's language.       */
/*                                                                */
/*  A period is { key, from, until (Date, midnights : its first   */
/*  day's, and the one after its last day, today at most),        */
/*  days (how many), current (today is one of them) }. Its Dates  */
/*  are wall clocks of the zone the times are shown in, held in   */
/*  their local fields (Time.toWallClock).                        */
/*                                                                */
/******************************************************************/
import Time from '@/lib/Time';
import { useAppStore } from '@/stores/app';

// as the dropdown offers them ; the first one is what a page opens on
export const PERIODS = ['today', 'week', 'last-week', 'month', 'last-month', 'kept'];
export const DEFAULT_PERIOD = PERIODS[0];
// the most days read at once, and what a retention of 0 (kept for ever) offers
export const MOST_DAYS = 365;

/**
 * The period an address asks for (?period=week).
 *
 * Args:
 *   value (any): the address's word.
 *
 * Returns:
 *   string: one of PERIODS, today for any other.
 */
export const periodFrom = (value) => (PERIODS.includes(value) ? value : DEFAULT_PERIOD);

/**
 * How many days something is kept, as the retention settings say.
 *
 * Args:
 *   what (string): jobs, audit, log, or usage (the resources, the connections, the notifications).
 *
 * Returns:
 *   number: the days, MOST_DAYS at most.
 */
export function keptDaysOf(what) {
  return Math.min(useAppStore().keptDays[what] || MOST_DAYS, MOST_DAYS);
}

const midnight = (at, days = 0) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);
// (the days between two midnights : one the clocks change has 23 or 25 hours)
const daysBetween = (from, until) => Math.round((until - from) / 86400000);

/**
 * A period, as it is at a moment. A week starts on Monday.
 *
 * Args:
 *   key (string): one of PERIODS.
 *   kept (number): the days kept (keptDaysOf).
 *   now (Date): the moment.
 *
 * Returns:
 *   object: { key, from, until, days, current }.
 */
export function periodAt(key, kept, now = new Date()) {
  const today = midnight(now);
  const tomorrow = midnight(now, 1);
  const monday = midnight(now, -((now.getDay() + 6) % 7));
  const month = (n) => new Date(now.getFullYear(), now.getMonth() + n, 1);
  const [from, until] = {
    today: [today, tomorrow],
    week: [monday, tomorrow],
    'last-week': [midnight(monday, -7), monday],
    month: [month(0), tomorrow],
    'last-month': [month(-1), month(0)],
    kept: [midnight(now, 1 - kept), tomorrow],
  }[key];
  return { key, from, until, days: daysBetween(from, until), current: until > now };
}

/**
 * The period before one, to compare with : yesterday, the week or the month before. One not over yet
 * compares with as much of it : up to the same time of the same day.
 *
 * Args:
 *   period (object): the period (periodAt).
 *   now (Date): the present.
 *
 * Returns:
 *   object|null: { from, to } (Date) ; null for all the days kept, which have none before them.
 */
export function periodBefore({ key, from, until, current }, now = new Date()) {
  if (key === 'kept') return null;
  if (key === 'month' || key === 'last-month') {
    const start = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    if (!current) return { from: start, to: from };
    // (the 31st of a month of 30 days : its end)
    const same = new Date(now);
    same.setDate(1);
    same.setMonth(same.getMonth() - 1);
    same.setDate(now.getDate());
    return { from: start, to: new Date(Math.min(same, from)) };
  }
  const days = key === 'today' ? 1 : 7;
  const to = new Date(current ? now : until);
  to.setDate(to.getDate() - days);
  return { from: midnight(from, -days), to };
}

/**
 * The days of a period.
 *
 * Args:
 *   period (object): { from, until }.
 *
 * Returns:
 *   Date[]: their midnights, the oldest first.
 */
export function daysIn({ from, until }) {
  return Array.from({ length: daysBetween(from, until) }, (_, i) => midnight(from, i));
}

/**
 * The hours of a day ; the one the clocks skip in spring is none.
 *
 * Args:
 *   day (Date): its midnight.
 *
 * Returns:
 *   Date[]: their starts.
 */
export function hoursIn(day) {
  return Array.from({ length: 24 }, (_, i) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), i)).filter(
    (at, i) => at.getHours() === i,
  );
}

/**
 * What was counted in a period, by day ; in a single one, by hour. Those with nothing at zero.
 *
 * Args:
 *   items (Array): { at (a time), and a count for each key }, an hour's or a single event's.
 *   keys (Array): what is counted.
 *   period (object): the period (periodAt).
 *   wallOf (Function): (at) => an item's time on the clock of the period ; none, on the one the times are
 *     shown in.
 *
 * Returns:
 *   Array: { at (Date, its start), a count for each key, total }, the oldest first.
 */
export function countsIn(items, keys, period, wallOf = (at) => Time.toWallClock(at, Time.zone())) {
  const byHour = period.days === 1;
  const slotOf = (at) => `${at.toDateString()}${byHour ? ` ${at.getHours()}` : ''}`;
  const out = (byHour ? hoursIn(period.from) : daysIn(period)).map((at) => ({
    at,
    ...Object.fromEntries(keys.map((key) => [key, 0])),
    total: 0,
  }));
  // (by the calendar and not by 24 hours : a day the clocks change has 23 or 25)
  const slots = new Map(out.map((slot) => [slotOf(slot.at), slot]));
  for (const item of items) {
    const slot = slots.get(slotOf(wallOf(item.at)));
    if (!slot) continue;
    for (const key of keys) {
      slot[key] += item[key] || 0;
      slot.total += item[key] || 0;
    }
  }
  return out;
}

/**
 * A day by its name, as the log files have it and as the address of a request says it.
 *
 * Args:
 *   at (Date): a moment of it.
 *
 * Returns:
 *   string: YYYY-MM-DD.
 */
export function dayName(at) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * The day of a name, as the instants the server filters on.
 *
 * Args:
 *   name (string): YYYY-MM-DD.
 *
 * Returns:
 *   object: { from, to } (ISO), its midnight and the next one's on the clock the times are shown in.
 */
export function dayInstants(name) {
  const [year, month, day] = name.split('-').map(Number);
  const midnightOf = (n) => Time.fromWallClock(new Date(year, month - 1, n), Time.zone());
  return { from: midnightOf(day), to: midnightOf(day + 1) };
}

// ─── in words ─────────────────────────────────────────────────────────────────

/**
 * A text with its first letter a capital, in the languages that have some.
 *
 * Args:
 *   text (string): the text.
 *   locale (string): the page's language.
 *
 * Returns:
 *   string: the text.
 */
export const capital = (text, locale) => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

// the browser's own words : { unit, how many of them from now }
const RELATIVE = {
  today: ['day', 0],
  week: ['week', 0],
  'last-week': ['week', -1],
  month: ['month', 0],
  'last-month': ['month', -1],
};
/**
 * A period's name : Today, This week, Last month, Last 90 days.
 *
 * Args:
 *   key (string): one of PERIODS.
 *   kept (number): the days kept.
 *   i18n (object): { t, locale (a string) }.
 *
 * Returns:
 *   string: the name.
 */
export function periodLabel(key, kept, { t, locale }) {
  if (key === 'kept') return t('insights.lastDays', { n: new Intl.NumberFormat(locale).format(kept) });
  const [unit, n] = RELATIVE[key];
  return capital(new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(n, unit), locale);
}

/**
 * An hour of a day, from when to when.
 *
 * Args:
 *   at (Date): its start.
 *   locale (string): the page's language.
 *
 * Returns:
 *   string: 14:00 – 15:00.
 */
export function hourText(at, locale) {
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  // (each by itself : a range that ends at midnight would say its two dates)
  return `${time.format(at)} – ${time.format(new Date(+at + 60 * 60 * 1000))}`;
}

/**
 * A chart's title : what it shows, and the period picked, or the day (and the hour) clicked in it.
 *
 * Args:
 *   what (string): what it shows ; '' for the period alone.
 *   picked (object): { key (one of PERIODS), kept (the days kept), day, hour (Date, or null) }.
 *   i18n (object): { t, locale (a string) }.
 *   now (Date): the present.
 *
 * Returns:
 *   string: Requests: this week, Requests: Dec 28, 2026, or Requests: today, 14:00 – 15:00.
 */
export function chartTitle(what, { key, kept, day = null, hour = null }, { t, locale }, now = new Date()) {
  const at = day || hour;
  let period;
  if (at && dayName(at) !== dayName(now)) {
    period = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at);
  } else {
    period = periodLabel(at ? 'today' : key, kept, { t, locale });
    // (after what it shows, in the middle of a line)
    if (what) period = period.charAt(0).toLocaleLowerCase(locale) + period.slice(1);
  }
  if (hour) period = `${period}, ${hourText(hour, locale)}`;
  return what ? t('insights.chart', { what, period }) : period;
}

/**
 * The days a comparison is with : a day (with its hours when it is not a whole one), or the first and
 * the last.
 *
 * Args:
 *   range (object): { from, to } (Date), the end not of it.
 *   locale (string): the page's language.
 *
 * Returns:
 *   string: Dec 28, 2026 (00:00 – 15:30), or Dec 14 – 20, 2026.
 */
export function rangeText({ from, to }, locale) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  // (its last moment : the end is the next day's midnight)
  const last = new Date(Math.max(from, to - 1));
  if (last.toDateString() !== from.toDateString()) return date.formatRange(from, last);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return +to === +midnight(from, 1) ? date.format(from) : `${date.format(from)} (00:00 – ${time.format(to)})`;
}

/**
 * What a figure is compared with, in short : vs yesterday, vs last week, vs the month before ; for a day
 * that is not today, or when the last one measured is not yesterday, the date.
 *
 * Args:
 *   key (string|null): the period shown, one of PERIODS ; null for a day clicked in the chart.
 *   from (Date): the first day compared with.
 *   i18n (object): { t, locale (a string) }.
 *   now (Date): the present, on the same clock.
 *
 * Returns:
 *   string: the words.
 */
export function versusText(key, from, { t, locale }, now = new Date()) {
  const yesterday = from.toDateString() === midnight(now, -1).toDateString();
  if (key && key !== 'kept' && (key !== 'today' || yesterday)) return t(`insights.versus.${key}`);
  return t('insights.versus.day', {
    date: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(from),
  });
}
