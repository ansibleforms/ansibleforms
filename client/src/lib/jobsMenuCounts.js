/******************************************************************/
/*                                                                */
/*  The Jobs menu's counts (components/AppJobsSidebar.vue) : the  */
/*  jobs per status and the future ones (schedules, stored jobs,  */
/*  system tasks). Read once as the user enters the site (the     */
/*  header, components/AppNav.vue), so the menu has them when     */
/*  the jobs pages open ; kept with the menus' memory             */
/*  (lib/menuMemory.js), across a reload too (read again then),   */
/*  forgotten at logout.                                          */
/*                                                                */
/******************************************************************/
import axios from 'axios';
import { mayOpen } from '@/lib/routePermission';
import { remembered, fromReload } from '@/lib/menuMemory';

// the preload being read, shared while it is in flight
let preloading = null;

/**
 * The jobs' count by status, for the menu's past and present badges : null until read.
 *
 * Returns:
 *   Ref: { success, failed, running ... }, those that have some.
 */
export function jobCounts() {
  return remembered('jobCounts', null);
}

// the read of the jobs' counts on its way, whether something changed since it was asked, and when
// it was : a running playbook changes many times a second, the counts are read once a second at most
let counting = null;
let countAgain = false;
const COUNT_EVERY_MS = 1000;

/**
 * Reads the jobs' count by status again (GET /api/v2/job/counts), every page's menu showing it.
 * Asked while a read is on its way : read once more after it, so the last change is never lost.
 *
 * Returns:
 *   Promise<void>: settles once read ; a failure keeps the counts shown (they are a hint).
 */
export function loadJobCounts() {
  if (counting) {
    countAgain = true;
    return counting;
  }
  const asked = Date.now();
  counting = axios
    .get('/api/v2/job/counts')
    .then((result) => {
      jobCounts().value = result.data || {};
    })
    .catch(() => {
      // without the counts the menu still works
    })
    .finally(() => {
      setTimeout(
        () => {
          counting = null;
          if (!countAgain) return;
          countAgain = false;
          loadJobCounts();
        },
        Math.max(0, COUNT_EVERY_MS - (Date.now() - asked)),
      );
    });
  return counting;
}

/**
 * The future badges' counts : undefined until read (a grey pill), null when they could not be
 * read or the user may not open their page.
 *
 * Returns:
 *   Ref: { schedules, stored, system }.
 */
export function futureCounts() {
  return remembered('jobsFuture', { schedules: undefined, stored: undefined, system: undefined });
}

/**
 * Reads how many schedules and stored jobs the user has, and how many maintenance tasks the app
 * runs, for the Future badges : only those the user may open (the same role options as their
 * pages). Each count is kept as soon as its own answer comes.
 *
 * Args:
 *   options (object): the user's role options.
 *
 * Returns:
 *   Promise<void>: settles once all three are read.
 */
export async function loadFutureCounts(options) {
  // the user's profile not read yet : what they may see is not known, nothing read
  if (!options) return;
  const counts = futureCounts();
  const read = async (link, url) => {
    if (!mayOpen(link, options)) return null;
    try {
      const result = await axios.get(url);
      return result.data?.count ?? result.data?.records?.length ?? null;
    } catch (err) {
      // a hint : without it the menu still works. The session over (401) : left unread, so the
      // next sign-in reads it again (preloadJobsMenu reads the ones never read)
      return err?.response?.status === 401 ? undefined : null;
    }
  };
  const show = (key, link, url) =>
    read(link, url).then((count) => {
      counts.value = { ...counts.value, [key]: count };
    });
  await Promise.all([
    show('schedules', '/jobs/scheduled', '/api/v2/schedule/'),
    show('stored', '/jobs/stored', '/api/v2/stored-jobs/'),
    show('system', '/jobs/system', '/api/v2/system/tasks'),
  ]);
}

/**
 * Reads the menu's counts as the user enters the site, when nothing was read yet for them : the
 * jobs (with showJobs) and the future counts. Once read, the menu keeps them fresh itself.
 *
 * Args:
 *   options (object): the user's role options ; nothing is read without them (not signed in).
 *
 * Returns:
 *   Promise<void>: settles once read.
 */
export function preloadJobsMenu(options) {
  if (!options) return Promise.resolve();
  if (preloading) return preloading;
  // never read, or only the copy a reload drew the menu with : read (again)
  const needJobs = !!options.showJobs && (jobCounts().value == null || fromReload('jobCounts'));
  const needFuture = Object.values(futureCounts().value).some((v) => v === undefined) || fromReload('jobsFuture');
  if (!needJobs && !needFuture) return Promise.resolve();
  preloading = Promise.all([needJobs && loadJobCounts(), needFuture && loadFutureCounts(options)]).finally(() => {
    preloading = null;
  });
  return preloading;
}
