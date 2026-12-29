/******************************************************************/
/*                                                                */
/*  The left menus' data loaded in the background once a user is  */
/*  known : the forms' categories. Even the first visit to a      */
/*  section then draws its menu whole, at once, instead of        */
/*  filling it in. Only what is not remembered yet                */
/*  (lib/menuMemory.js) or only as the copy a reload drew. The    */
/*  jobs' counts are the header's (lib/jobsMenuCounts.js).        */
/*                                                                */
/******************************************************************/
import Form from '@/lib/Form';
import { remembered, fromReload } from '@/lib/menuMemory';

/**
 * Loads what the menus show, quietly : a failure only leaves that menu to load on its page.
 *
 * Returns:
 *   Promise<void>
 */
export async function preloadMenus() {
  const tasks = [];
  // ------------------------------------------------------------------
  // the forms' categories (every user has the Forms page)
  // ------------------------------------------------------------------
  const forms = remembered('forms', null);
  // the copy a reload drew the menu with is read again : what changed changes in place
  if (!forms.value || fromReload('forms')) tasks.push(Form.list().then((config) => (forms.value = config)));
  await Promise.allSettled(tasks);
}
