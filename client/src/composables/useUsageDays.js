/******************************************************************/
/*                                                                */
/*  The history of a page that keeps one (AppUsageHistory) : the  */
/*  hours of the period picked (usePeriod), read again every      */
/*  minute, and the day picked in its chart.                      */
/*                                                                */
/******************************************************************/
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { chartTitle, hourText, periodBefore, periodLabel, rangeText, versusText } from '@/lib/period';
import { dayBefore, daysOf, hoursOf, hoursUntil } from '@/lib/usageDays';
import { useClickAway } from '@/composables/useClickAway';
import { useLiveRead } from '@/composables/useLiveRead';
import { usePeriod } from '@/composables/usePeriod';

// the server adds to its history as often
export const HISTORY_READ_MS = 60000;
// a single day compares with the last one that has something : as far back as this
const LOOK_BACK_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Reads a history, and follows the period and the day picked.
 *
 * Args:
 *   url (string): where it is read, by the hour.
 *   failedText (Function): what is said when it cannot be read.
 *   only (Function): (hour) => whether it is the page's (the runners', or the builders') ; none : all are.
 *
 * Returns:
 *   object: data (null until read), failed, load ; periodKey (the period, to be set), keptDays ; waiting
 *     (another period is being read) ; chartDays (the days of the period, daysOf) ; day (the one picked,
 *     its midnight on the clock of the user's time zone, or null), hour (the one picked in the hours of
 *     a single day, or null), pickDay (a day or an hour), clearDay (neither) ; whole (the day picked, else
 *     the period : { at, end, hours }), titleOf ((what) => the title of its chart) ; shown (the hour picked, else that), byHour
 *     (whether the chart has the hours of a single day),
 *     past (whether it is over) ; hours (its own), before (the hours to compare them with, null with
 *     none) ; shownText (what is shown in words), beforeTitle ((text) => what the value before
 *     is said with), versusWords (what is compared with, in words).
 */
export function useUsageDays(url, failedText, { only = () => true } = {}) {
  const { t, locale } = useI18n();
  const zone = () => Time.zone();
  const { periodKey, period, keptDays, clock } = usePeriod('usage', zone);

  // ─── reading : the period, and what it is compared with ───
  const startOf = (p) => {
    const from = new Date(periodBefore(p, clock())?.from ?? p.from);
    if (p.days === 1) from.setDate(from.getDate() - LOOK_BACK_DAYS);
    return from;
  };
  // the period last asked for, and the one of the data shown
  let asked = period.value;
  const shownPeriod = shallowRef(period.value);
  const { data, failed, load } = useLiveRead(
    () => {
      asked = period.value;
      return `${url}?from=${Time.fromWallClock(startOf(asked), zone())}`;
    },
    { failedText, everyMs: () => HISTORY_READ_MS },
  );
  watch(data, () => (shownPeriod.value = asked), { flush: 'sync' });
  const waiting = computed(() => shownPeriod.value !== period.value);

  // (the present is when it was read : the figures are of the same moment)
  const now = computed(() => data.value && clock());
  const days = computed(() =>
    data.value
      ? daysOf(
          data.value.hours.filter(only).map((hour) => ({ ...hour, wall: Time.toWallClock(hour.at, zone()) })),
          { from: startOf(shownPeriod.value), until: shownPeriod.value.until },
        )
      : [],
  );
  const chartDays = computed(() => days.value.filter((d) => d.at >= shownPeriod.value.from));

  // ─── the day picked ───
  const day = ref(null);
  // the hour picked in it, or in a period of a single day
  const hour = ref(null);
  function pickDay(at) {
    if (byHour.value) hour.value = +at === +(hour.value || 0) ? null : at;
    else day.value = at;
  }
  function clearDay() {
    day.value = null;
    hour.value = null;
  }
  useClickAway(() => day.value || hour.value, clearDay);
  watch(period, () => {
    clearDay();
    load();
  });
  const byHour = computed(() => !!day.value || shownPeriod.value.days === 1);
  // the day or the period, all of its hours ; then the hour picked alone
  const whole = computed(() => {
    if (byHour.value) return chartDays.value.find((d) => +d.at === +(day.value || d.at)) || null;
    const { from, until } = shownPeriod.value;
    return { at: from, end: until, hours: chartDays.value.flatMap((d) => d.hours) };
  });
  const shown = computed(() => {
    if (!hour.value || !whole.value) return whole.value;
    const { hours: inIt } = hoursOf(whole.value).find((h) => +h.at === +hour.value) || { hours: [] };
    return { at: hour.value, end: new Date(+hour.value + HOUR_MS), hours: inIt };
  });
  const hours = computed(() => shown.value?.hours || []);
  const past = computed(() => !!shown.value && shown.value.end <= now.value);

  // ─── what it is compared with : for a day, the last one that has something ; else the period before ───
  const last = computed(() => {
    // (nothing read yet ; an hour by itself has none)
    if (!data.value || !shown.value || hour.value) return null;
    if (byHour.value) {
      const found = dayBefore(days.value, shown.value);
      if (!found) return null;
      if (past.value) return { of: found, elapsed: Infinity, range: { from: found.at, to: found.end } };
      const elapsed = now.value - shown.value.at;
      return { of: found, elapsed, range: { from: found.at, to: new Date(+found.at + elapsed) } };
    }
    const range = periodBefore(shownPeriod.value, now.value);
    // (kept from its first day on : a part of it is not held against a whole one)
    if (!range || !days.value.find((d) => +d.at === +range.from)?.hours.length) return null;
    const inIt = days.value.filter((d) => d.at >= range.from && d.at < range.to).flatMap((d) => d.hours);
    return { of: { at: range.from, hours: inIt }, elapsed: range.to - range.from, range };
  });
  const before = computed(() => {
    const until = last.value ? hoursUntil(last.value.of, last.value.elapsed) : [];
    return until.length ? until : null;
  });
  // (a wall clock already : as the browser's own time)
  const dayText = computed(() =>
    day.value && whole.value && whole.value.end <= now.value
      ? new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(day.value)
      : periodLabel(day.value ? 'today' : shownPeriod.value.key, keptDays.value, { t, locale: locale.value }),
  );
  const shownText = computed(() => (hour.value ? hourText(hour.value, locale.value) : dayText.value));
  const titleOf = (what) =>
    chartTitle(
      what,
      { key: shownPeriod.value.key, kept: keptDays.value, day: day.value, hour: hour.value },
      { t, locale: locale.value },
      clock(),
    );
  const versusWords = computed(() => {
    if (!last.value) return '';
    const key = !day.value ? shownPeriod.value.key : past.value ? null : 'today';
    return versusText(key, last.value.range.from, { t, locale: locale.value }, now.value);
  });
  const beforeTitle = (text) => (last.value ? `${rangeText(last.value.range, locale.value)}: ${text}` : null);

  return {
    ...{ data, failed, load, periodKey, keptDays, waiting, chartDays, day, hour, pickDay, clearDay },
    ...{ whole, titleOf, shown, byHour, past, hours, before, shownText, beforeTitle, versusWords },
  };
}
