/******************************************************************/
/*                                                                */
/*  The history of a page that keeps one (AppUsageHistory) : its  */
/*  days kept by the hour, read again every minute, and the day   */
/*  picked in its chart.                                          */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { DEFAULT_PERIOD, periodStart } from '@/lib/insights';
import { DAY_MS, dayBefore, daysOf, hoursUntil } from '@/lib/usageDays';
import { useClickAway } from '@/composables/useClickAway';
import { useLiveRead } from '@/composables/useLiveRead';

// the server adds to its history as often
export const HISTORY_READ_MS = 60000;

/**
 * Reads a history, and follows the day picked.
 *
 * Args:
 *   url (string): where it is read, by the hour.
 *   failedText (Function): what is said when it cannot be read.
 *   only (Function): (hour) => whether it is the page's (the runners', or the builders') ; none : all are.
 *
 * Returns:
 *   object: data (null until read), failed, load ; days (daysOf), chartDays (those of the chart) ; day
 *     (the one picked, its midnight on the clock of the user's time zone, or null), pickDay, clearDay ; shown (the day picked, else today, one of days) ;
 *     hours (its own), before (the hours of the day before to compare them with, null with none) ;
 *     dayText (the day in words), beforeTitle ((text) => what the day before's value is said with).
 */
export function useUsageDays(url, failedText, { only = () => true } = {}) {
  const { locale } = useI18n();
  // (a day more : the first one's midnight is not the browser's in another time zone)
  const from = new Date(periodStart(DEFAULT_PERIOD + 1) - DAY_MS).toISOString();
  const { data, failed, load } = useLiveRead(`${url}?from=${from}`, { failedText, everyMs: () => HISTORY_READ_MS });
  // (the present is when it was read : the figures are of the same moment)
  const wallOf = (at) => Time.toWallClock(at, Time.zone());
  const now = computed(() => data.value && wallOf(new Date()));
  const days = computed(() =>
    data.value
      ? daysOf(
          data.value.hours.filter(only).map((hour) => ({ ...hour, wall: wallOf(hour.at) })),
          now.value,
        )
      : [],
  );
  const chartDays = computed(() => days.value.slice(1));

  // ─── the day picked ───
  const day = ref(null);
  const pickDay = (at) => (day.value = at);
  const clearDay = () => (day.value = null);
  useClickAway(() => day.value, clearDay);
  const shown = computed(() => days.value.find((d) => +d.at === +(day.value || 0)) || days.value.at(-1));
  const hours = computed(() => shown.value?.hours || []);

  // ─── the day before ───
  const isToday = computed(() => shown.value === days.value.at(-1));
  const last = computed(() => (shown.value ? dayBefore(days.value, shown.value) : null));
  const before = computed(() => {
    if (!last.value) return null;
    const until = hoursUntil(last.value, isToday.value ? now.value - shown.value.at : Infinity);
    return until.length ? until : null;
  });
  // (a wall clock already : as the browser's own time)
  const inWords = (options, at) => new Intl.DateTimeFormat(locale.value, options).format(at);
  const dayText = computed(() => {
    if (isToday.value || !shown.value) {
      const today = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' }).format(0, 'day');
      return today.charAt(0).toLocaleUpperCase(locale.value) + today.slice(1);
    }
    return inWords({ dateStyle: 'medium' }, shown.value.at);
  });
  const beforeTitle = (text) => {
    if (!last.value) return null;
    const until = isToday.value
      ? ` (00:00 – ${inWords({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, now.value)})`
      : '';
    return `${inWords({ dateStyle: 'medium' }, last.value.at)}${until}: ${text}`;
  };

  return { data, failed, load, days, chartDays, day, pickDay, clearDay, shown, hours, before, dayText, beforeTitle };
}
