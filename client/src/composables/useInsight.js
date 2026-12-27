/******************************************************************/
/*                                                                */
/*  What an Insights page shows (Statistics, Host changes,        */
/*  Deliveries) : read for the period picked, which the address   */
/*  keeps (?days=7), and read again when it changes. A day picked */
/*  in its chart narrows its figures and its table, a row picked  */
/*  in its table its figures and its chart.                       */
/*                                                                */
/******************************************************************/
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import { DEFAULT_PERIOD, periodBefore, periodFrom, periodStart } from '@/lib/insights';

/**
 * Reads an Insights page's data.
 *
 * Args:
 *   url (string): where it is read.
 *   failedText (Function): () => what is said when it cannot be.
 *   readsDay (boolean): a day picked is read by itself : what is read for the period cannot tell it
 *     (a form's users, the statistics').
 *   period (number): a period of its own, not the address's (the Summary's) ; null, the address's.
 *
 * Returns:
 *   object: authenticated, data (null until read), days (the period, to be set), shownDays (the
 *     period of the data shown), loading, failed, load (reads it again) ; day (the day
 *     picked, its midnight, or null), row (the key of the row picked, or null), dayData (the day's
 *     own data, with readsDay), inDay ((at) => whether a moment is of the day picked, any when none),
 *     clearPicks (all shown again) ; previous (the period before's data, null until read or when not
 *     all of it is kept), compared (whether that is known).
 */
export function useInsight(url, failedText, { readsDay = false, period: own = null } = {}) {
  const route = useRoute();
  const router = useRouter();
  const authenticated = ref(false);
  const data = ref(null);
  const loading = ref(false);
  const failed = ref(false);
  // back to the first page of the table : the rows are others
  const days = computed({
    get: () => own ?? periodFrom(route.query.days),
    set: (value) =>
      router.replace({
        path: route.path,
        query: { ...route.query, page: undefined, days: value === DEFAULT_PERIOD ? undefined : value },
      }),
  });
  const shownDays = ref(days.value);

  // ─── the day and the row picked ───
  const day = ref(null);
  const row = ref(null);
  const dayData = ref(null);
  const inDay = (at) => !day.value || new Date(at).toDateString() === day.value.toDateString();
  function clearPicks() {
    day.value = null;
    row.value = null;
  }
  let dayAsked = 0;
  /** Reads the day picked by itself ; none, the period's data shows. */
  async function loadDay() {
    const mine = ++dayAsked;
    const from = day.value;
    if (!from) {
      dayData.value = null;
      return;
    }
    try {
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
      const res = await axios.get(url, { params: { from: from.toISOString(), to: to.toISOString() } });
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
  const compared = ref(false);
  /**
   * Reads the period before the one shown ; not all of it kept, or more than a list gives : none.
   *
   * Args:
   *   period (number): the days shown.
   *   mine (number): the reading it goes with.
   */
  async function loadPrevious(period, mine) {
    let found = null;
    const { from, to } = periodBefore(period);
    const { since, more } = data.value;
    if (since && new Date(since) <= from && !more) {
      try {
        const res = await axios.get(url, { params: { from: from.toISOString(), to: to.toISOString() } });
        const before = res.data.result ?? res.data;
        if (!before.more) found = before;
      } catch {
        // the page has its own data : without the comparison, no more
      }
    }
    if (mine !== asked) return;
    previous.value = found;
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
    const period = days.value;
    loading.value = true;
    if (readsDay && day.value) loadDay();
    try {
      const res = await axios.get(url, { params: { from: periodStart(period).toISOString() } });
      if (mine !== asked) return;
      data.value = res.data.result ?? res.data;
      // (another period's, no longer)
      if (shownDays.value !== period) {
        previous.value = null;
        compared.value = false;
      }
      shownDays.value = period;
      loadPrevious(period, mine);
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
  watch(days, () => {
    clearPicks();
    if (authenticated.value) load();
  });

  return {
    authenticated,
    data,
    days,
    shownDays,
    loading,
    failed,
    load,
    day,
    row,
    dayData,
    inDay,
    clearPicks,
    previous,
    compared,
  };
}
