/******************************************************************/
/*                                                                */
/*  What an Insights page or a log shows : read for the period    */
/*  picked (usePeriod), and again when it changes. A day picked   */
/*  in its chart narrows its figures and its table, a row picked  */
/*  in its table its figures and its chart.                       */
/*                                                                */
/******************************************************************/
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { chartTitle, periodBefore, versusText } from '@/lib/period';
import { usePeriod } from '@/composables/usePeriod';

/**
 * Reads an Insights page's data.
 *
 * Args:
 *   url (string): where it is read.
 *   failedText (Function): () => what is said when it cannot be.
 *   readsDay (boolean): a day picked is read by itself : what is read for the period cannot tell it
 *     (a form's users, the statistics').
 *   counted (boolean): the server counts its figures apart from its list : they are compared with the
 *     period before even when there is more than the list gives.
 *   written (Function): (Date) => how a wall clock of the zone is asked for, when the server's own times
 *     are of that zone too ; none, both are moments (ISO).
 *   kept (string): what it shows, for the days it is kept (lib/period.js keptDaysOf).
 *   zone (Function): () => the time zone its days are of ; none, the one the times are shown in.
 *
 * Returns:
 *   object: authenticated, data (null until read), periodKey (the period, to be set), period (periodAt),
 *     keptDays, clock (usePeriod), shownPeriod (the period of the data shown), loading, failed, load (reads it again) ; day (the day
 *     picked, its midnight, or the hour of a single one ; or null), dayRange (it as { from, to }), row (the key of the row picked, or null), dayData (the day's
 *     own data, with readsDay), asAsked ((wall) => a time of its days as the server takes it), wallOf ((at) => a time of
 *     the data on the clock of the zone, as the days are), inDay ((at) => whether a moment is of the day picked, any when none),
 *     titleOf ((what) => the title of its chart, for the period or the day picked), clearPicks (all shown again) ; previous (the period before's data, null until read or when not
 *     all of it is kept), compared (whether that is known), before (the days
 *     it is of, { from, to }), versusWords (the same in words), counted (as given).
 */
export function useInsight(
  url,
  failedText,
  { readsDay = false, counted = false, kept = 'jobs', zone = () => Time.zone(), written = null } = {},
) {
  const { t, locale } = useI18n();
  const { periodKey, period, keptDays, clock } = usePeriod(kept, zone);
  // the days are wall clocks of the zone, what the server says and is asked are moments
  const asAsked = written || ((at) => Time.fromWallClock(at, zone()));
  const wallOf = (at) => (written ? new Date(at) : Time.toWallClock(at, zone()));
  const authenticated = ref(false);
  const data = ref(null);
  const loading = ref(false);
  const failed = ref(false);
  const shownPeriod = shallowRef(period.value);

  // ─── the day and the row picked ───
  const day = ref(null);
  const row = ref(null);
  const dayData = ref(null);
  // the day picked, or the hour when the chart has those of a single day
  const dayRange = computed(() => {
    if (!day.value) return null;
    const from = day.value;
    const date = [from.getFullYear(), from.getMonth()];
    const to =
      shownPeriod.value.days === 1
        ? new Date(...date, from.getDate(), from.getHours() + 1)
        : new Date(...date, from.getDate() + 1);
    return { from, to };
  });
  const inDay = (at) => {
    const range = dayRange.value;
    if (!range) return true;
    const wall = wallOf(at);
    return wall >= range.from && wall < range.to;
  };
  const titleOf = (what) => {
    const { key, days } = shownPeriod.value;
    const picked = days === 1 ? { hour: day.value } : { day: day.value };
    return chartTitle(what, { key, kept: keptDays.value, ...picked }, { t, locale: locale.value }, clock());
  };
  function clearPicks() {
    day.value = null;
    row.value = null;
  }
  let dayAsked = 0;
  /** Reads the day picked by itself ; none, the period's data shows. */
  async function loadDay() {
    const mine = ++dayAsked;
    const range = dayRange.value;
    if (!range) {
      dayData.value = null;
      return;
    }
    try {
      const res = await axios.get(url, { params: { from: asAsked(range.from), to: asAsked(range.to) } });
      if (mine === dayAsked) dayData.value = res.data.result ?? res.data;
    } catch (err) {
      if (mine !== dayAsked) return;
      clearPicks();
      toast.error(Helpers.parseAxiosResponseError(err, failedText()));
    }
  }
  if (readsDay) watch(day, loadDay);

  // ─── the period before, for the figures to be compared with ───
  const previous = ref(null);
  const before = shallowRef(null);
  const versusWords = computed(() =>
    before.value ? versusText(shownPeriod.value.key, before.value.from, { t, locale: locale.value }, clock()) : '',
  );
  const compared = ref(false);
  /**
   * Reads the period before the one shown ; not all of it kept, or more than a list gives : none.
   *
   * Args:
   *   shown (object): the period shown (periodAt).
   *   mine (number): the reading it goes with.
   */
  async function loadPrevious(shown, mine) {
    let found = null;
    const range = periodBefore(shown, clock());
    const { since, more } = data.value;
    if (range && since && wallOf(since) <= range.from && (counted || !more)) {
      try {
        const res = await axios.get(url, { params: { from: asAsked(range.from), to: asAsked(range.to) } });
        const read = res.data.result ?? res.data;
        if (counted || !read.more) found = read;
      } catch {
        // the page has its own data : without the comparison, no more
      }
    }
    if (mine !== asked) return;
    previous.value = found;
    before.value = range;
    compared.value = true;
  }

  // each reading its number : only the last one asked for is shown
  let asked = 0;
  /**
   * Reads the data of the period picked ; what is shown stays until it comes.
   *
   * Args:
   *   quiet (boolean): read again by itself : a failure is not said a second time.
   */
  async function load(quiet = false) {
    const mine = ++asked;
    const wanted = period.value;
    loading.value = true;
    if (readsDay && day.value) loadDay();
    try {
      // (one not over yet : up to now)
      const to = wanted.current ? undefined : asAsked(wanted.until);
      const res = await axios.get(url, { params: { from: asAsked(wanted.from), to } });
      if (mine !== asked) return;
      data.value = res.data.result ?? res.data;
      // (another period's, no longer)
      if (shownPeriod.value !== wanted) {
        previous.value = null;
        compared.value = false;
      }
      shownPeriod.value = wanted;
      loadPrevious(wanted, mine);
      failed.value = false;
    } catch (err) {
      if (mine !== asked) return;
      if (quiet !== true || !failed.value) toast.error(Helpers.parseAxiosResponseError(err, failedText()));
      failed.value = true;
    }
    loading.value = false;
  }
  onMounted(async () => {
    authenticated.value = !!(await Profile.load());
    if (authenticated.value) await load();
  });
  // (the same days on another clock are other moments)
  watch([period, () => asAsked(period.value.from)], () => {
    clearPicks();
    if (authenticated.value) load();
  });

  return {
    authenticated,
    data,
    periodKey,
    period,
    keptDays,
    clock,
    shownPeriod,
    loading,
    failed,
    load,
    day,
    row,
    dayRange,
    dayData,
    asAsked,
    wallOf,
    inDay,
    titleOf,
    clearPicks,
    previous,
    compared,
    before,
    versusWords,
    counted,
  };
}
