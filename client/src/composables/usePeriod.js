/******************************************************************/
/*                                                                */
/*  The period picked on an Observability page (AppPeriodSelect), */
/*  which the address keeps (?period=week ; today has no word).   */
/*  It follows the calendar : at midnight today is another day.   */
/*  Its days are of the time zone the times are shown in (the     */
/*  profile's), whatever the browser's is : every Date of it is a */
/*  wall clock of that zone (Time.toWallClock).                   */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Time from '@/lib/Time';
import { DEFAULT_PERIOD, keptDaysOf, periodAt, periodFrom } from '@/lib/period';

const CLOCK_MS = 30000;

/**
 * Follows the period picked.
 *
 * Args:
 *   kept (string): what the page shows, for the days it is kept (lib/period.js keptDaysOf).
 *   zone (Function): () => the time zone its days are of ; none, the one the times are shown in.
 *
 * Returns:
 *   object: periodKey (one of PERIODS, to be set), period (periodAt, the same object as long as it is
 *     the same days), keptDays, clock (() => the present, on the clock of the zone).
 */
export function usePeriod(kept, zone = () => Time.zone()) {
  const route = useRoute();
  const router = useRouter();
  const clock = () => (zone() ? Time.toWallClock(new Date(), zone()) : new Date());
  const keptDays = computed(() => keptDaysOf(kept));
  const periodKey = computed({
    get: () => periodFrom(route.query.period),
    // back to the first page of the table : the rows are others
    set: (value) =>
      router.replace({
        path: route.path,
        query: { ...route.query, page: undefined, period: value === DEFAULT_PERIOD ? undefined : value },
      }),
  });

  // ─── the day it is ───
  const today = ref(clock());
  const follow = () => {
    const now = clock();
    if (now.toDateString() !== today.value.toDateString()) today.value = now;
  };
  watch(zone, follow);
  const timer = setInterval(follow, CLOCK_MS);
  // (a hidden tab's timers may sleep : told at once when it is seen again)
  document.addEventListener('visibilitychange', follow);
  onBeforeUnmount(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', follow);
  });

  const period = computed((was) => {
    const next = periodAt(periodKey.value, keptDays.value, today.value);
    return was && was.key === next.key && +was.from === +next.from && +was.until === +next.until ? was : next;
  });
  return { periodKey, period, keptDays, clock };
}
