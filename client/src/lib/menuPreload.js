/******************************************************************/
/*                                                                */
/*  The left menus' data loaded in the background once a user is  */
/*  known : the forms' categories and the jobs to count. Even the */
/*  first visit to a section then draws its menu whole, at once,  */
/*  instead of filling it in. Only what the                       */
/*  user may see, and only what is not remembered yet             */
/*  (lib/menuMemory.js) or only as the copy a reload drew.        */
/*                                                                */
/******************************************************************/
import axios from 'axios';
import Form from '@/lib/Form';
import TokenStorage from '@/lib/TokenStorage';
import { remembered, fromReload } from '@/lib/menuMemory';

// as many jobs as the jobs list loads (pages/jobs.vue), so the counts it then shows are the same
const JOBS_COUNTED = 1000;

/**
 * Loads what the menus show, quietly : a failure only leaves that menu to load on its page.
 *
 * Args:
 *   store (object): the app store (the user's profile and options).
 *
 * Returns:
 *   Promise<void>
 */
export async function preloadMenus(store) {
  const can = (option) => !!store?.profile?.options?.[option];
  const auth = TokenStorage.getAuthentication();
  const tasks = [];
  // ------------------------------------------------------------------
  // the forms' categories (every user has the Forms page)
  // ------------------------------------------------------------------
  const forms = remembered('forms', null);
  // the copy a reload drew the menu with is read again : what changed changes in place
  if (!forms.value || fromReload('forms')) tasks.push(Form.list().then((config) => (forms.value = config)));
  // ------------------------------------------------------------------
  // the jobs, for the jobs menu's counts
  // ------------------------------------------------------------------
  const jobs = remembered('jobs', null);
  if (can('showJobs') && (!jobs.value || fromReload('jobs'))) {
    tasks.push(
      axios.get(`/api/v2/job?records=${JOBS_COUNTED}`, auth).then((r) => (jobs.value = r.data?.records || [])),
    );
  }
  await Promise.allSettled(tasks);
}
