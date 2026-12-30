/******************************************************************/
/*                                                                */
/*  The jobs of a period, today's first, as the Summary and the   */
/*  Jobs page of the Observability show them : how many are       */
/*  scheduled for the rest of today, run, are paused or wait for  */
/*  approval now, and ended well or not. Read as the page opens, again when a job,  */
/*  a runner or a repository changes, and every half a minute     */
/*  while the page is seen.                                       */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { tabsOfPeriod } from '@/config/settingsTabs';
import { rememberListTotal } from '@/lib/listSkeleton';
import { mayOpen } from '@/lib/routePermission';
import { useLiveEvent } from '@/composables/useLiveEvent';
import { useAppStore } from '@/stores/app';

// read again after this long ; sooner while a runner's first answer is awaited
const READ_MS = 30000;
const CHECKING_MS = 2000;
// the live connection opens with the page : what was read this recently missed nothing
const JUST_READ_MS = 5000;

/**
 * Reads the jobs of a period and the summary they come with.
 *
 * Args:
 *   options (object): { failedText, () => what is said when it cannot be read ; onRead, (refresh) =>
 *     what else the page reads at each reading, not waited for ; period, a ref : the one shown (usePeriod) }.
 *
 * Returns:
 *   object: authenticated ; summary (GET /api/v2/system/summary, null until read) ; now (when that
 *     was) ; scheduled (the runs ahead, one each) ; tiles (a card each : { key, label, icon, total, disabled }, those
 *     disabled without a total) ;
 *     ready (all of it read) ; shownPeriod (the one what is shown is of) ; load (refresh => reads it again now).
 */
export function useToday({ failedText, onRead = () => {}, period }) {
  const { t } = useI18n();
  const store = useAppStore();
  const authenticated = ref(false);
  const summary = ref(null);
  // another one picked, the last one's stay until it is read
  const shownPeriod = shallowRef(period.value);
  // when it was last read : the runs ahead are those after it
  const now = ref(new Date());

  let timer = null;
  let gone = false;
  // a failure is said once, not at each reading until the server answers again ; Refresh always says it
  let failed = false;
  // each reading its number : only the last one asked for is shown
  let asked = 0;
  // when the last one was asked for
  let readAt = 0;
  // one was due while the page was in a hidden tab : read as soon as it is seen
  let missed = false;
  // (the period's days are on the clock the times are shown in)
  const momentOf = (wall) => Time.fromWallClock(wall, Time.zone());
  /**
   * Reads the summary, and again after a while. Nothing is read again while the page is in a hidden tab ;
   * one opened in a hidden tab does read, so it is there when it is seen.
   *
   * Args:
   *   refresh (boolean): asked with the Refresh button : a failure is said again.
   *   other (boolean): another period is, which the page's own reads follow by themselves.
   */
  async function load(refresh = false, other = false) {
    clearTimeout(timer);
    const mine = ++asked;
    missed = document.hidden && !!summary.value;
    if (!missed) {
      readAt = Date.now();
      // the schedules and the page's own beside it : not waited for
      const wanted = period.value;
      const schedules = wanted.current ? loadSchedules(refresh) : null;
      if (!other) onRead(refresh);
      try {
        // the days as the user's clock has them ; one that is over has an end
        const until = wanted.current ? undefined : momentOf(wanted.until);
        const res = await axios.get('/api/v2/system/summary', { params: { since: momentOf(wanted.from), until } });
        // (back from one that is over : its cards all at once)
        if (wanted.current && !shownPeriod.value.current) await schedules;
        if (mine !== asked || gone) return;
        summary.value = res.data.result ?? res.data;
        shownPeriod.value = wanted;
        now.value = new Date();
        failed = false;
      } catch (err) {
        if (mine !== asked || gone) return;
        if (refresh || !failed) toast.error(Helpers.parseAxiosResponseError(err, failedText()));
        failed = true;
      }
    }
    if (gone || mine !== asked) return;
    // (one that is over : read once)
    if (!period.value.current) return;
    timer = setTimeout(() => load(), summary.value?.runners?.checking ? CHECKING_MS : READ_MS);
  }

  // ─── the runs scheduled for the rest of today : one line each, an hourly schedule's every hour ────
  // null : not read yet, or the schedules are not theirs to see (no card then)
  const runsAhead = ref(null);
  const seesSchedules = computed(() => mayOpen('/jobs/scheduled', store.profile?.options));
  let runsAheadAt = 0;
  /**
   * Reads the runs ahead, at most every half a minute : they change less than the jobs do.
   *
   * Args:
   *   refresh (boolean): now, however recent the last reading.
   */
  async function loadSchedules(refresh = false) {
    if (!seesSchedules.value) return;
    if (!refresh && Date.now() - runsAheadAt < READ_MS - 1000) return;
    runsAheadAt = Date.now();
    try {
      const until = momentOf(new Date(Time.toWallClock(new Date(), Time.zone()).setHours(24, 0, 0, 0)));
      const res = await axios.get('/api/v2/schedule/upcoming', { params: { until } });
      // the same schedule on several lines
      if (!gone)
        runsAhead.value = (res.data?.records || []).map((run) => ({ ...run, key: `${run.id}/${run.next_run}` }));
    } catch {
      // the summary says it when the server does not answer
      if (!gone) runsAhead.value ||= [];
    }
  }
  // one started since the last reading is no longer ahead
  const scheduled = computed(() => (runsAhead.value || []).filter((run) => Date.parse(run.next_run) > now.value));

  // ─── told of a change : read again, once for those told together ; while the first reading is awaited,
  // that one will do ────
  let soon = null;
  function changed() {
    if (!summary.value || soon || !period.value.current) return;
    soon = setTimeout(() => {
      soon = null;
      load();
    }, 200);
  }
  // the live connection (re)opened : a change may have been missed, unless it was read just now
  const reopened = () => Date.now() - readAt > JUST_READ_MS && changed();
  useLiveEvent('jobs', changed, reopened);
  useLiveEvent('runners', changed, reopened);
  useLiveEvent('repositories', changed, reopened);
  onMounted(async () => {
    authenticated.value = !!(await Profile.load());
    if (authenticated.value && !gone) await load();
  });
  // (the same days on another clock are other moments)
  watch([period, () => Time.zone()], () => authenticated.value && load(true, true));
  const seen = () => !document.hidden && missed && load();
  document.addEventListener('visibilitychange', seen);
  onBeforeUnmount(() => {
    gone = true;
    document.removeEventListener('visibilitychange', seen);
    clearTimeout(timer);
    clearTimeout(soon);
  });

  // ─── the cards ────
  // (the schedules only for who may see them)
  const tiles = computed(() =>
    summary.value
      ? tabsOfPeriod(shownPeriod.value)
          .filter((x) => x.key !== 'scheduled' || seesSchedules.value)
          .map((x) => ({
            ...x,
            label: t(x.label),
            total: x.disabled ? null : x.key === 'scheduled' ? scheduled.value.length : summary.value.today[x.key],
          }))
      : [],
  );
  // drawn once the schedules are read too, so no card moves
  const ready = computed(
    () => !!summary.value && (!shownPeriod.value.current || !seesSchedules.value || !!runsAhead.value),
  );
  // their grey copy the next time (AppSkeleton) : those shown, each with its count
  watch(
    () => ready.value && shownPeriod.value.key === 'today' && tiles.value.map((x) => [x.key, x.total]),
    (counts) => counts && counts.forEach(([key, total]) => rememberListTotal(`today/${key}`, total)),
  );

  return { authenticated, summary, now, scheduled, tiles, ready, shownPeriod, load };
}
