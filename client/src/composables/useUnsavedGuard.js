import { onMounted, onBeforeUnmount } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { askToLeave } from '@/lib/unsavedPrompt';

/**
 * Warn before unsaved changes are thrown away.
 *
 * The designer implements both halves of this itself (a beforeunload listener and an
 * onBeforeRouteLeave that reuses its dirty modal). The three visual config editors -
 * Categories, Roles and Constants - were built from the same buffers and got neither, so
 * expanding eight roles, flipping thirty switches and then clicking Users in the sidebar
 * discarded everything silently. That is the same amount of work as a designer session.
 *
 * Leaving for another page asks in the app's Unsaved changes dialog (AppUnsavedDialog, one
 * for the whole app) : Save and leave (when the page says how it saves), Leave without
 * saving, or Cancel to stay. Closing or reloading the tab
 * can only ask in the browser's own words. The router guard and the reload guard have to be
 * registered separately - neither covers the other.
 *
 * @param {import('vue').Ref<boolean>} isDirty
 * @param {() => Promise<boolean|void>} [save] The page's own save (its Save button) : offered
 *   as Save and leave. It returns false (or throws) when the save was refused.
 * @param {object} [options]
 * @param {() => boolean} [options.canSave] Whether the page can save right now (the designer : its
 *   lock ours, not a ytt template) : asked each time, Save and leave offered only then.
 * @param {() => void} [options.discard] Drops the changes once the answer is Leave without saving
 *   (a designer section : the next step, another section or file, then finds it clean).
 * @param {(to: object, from: object) => boolean} [options.asksOnUpdate] Whether a change of address
 *   that keeps the page (the designer's sections and tabs share one page) leaves the changes too :
 *   asked then as for a page left. None : only leaving the page asks. The question is the guard's
 *   answer, so the router itself goes on or stays : Back and Forward keep the history as it was
 *   (a navigation cancelled and pushed again added an entry and lost the forward ones).
 * @returns {{ ask: () => Promise<boolean> }} the question itself, for a step of the page's own
 *   that leaves its changes (the designer turned off) : true to go on, false to stay.
 */
export function useUnsavedGuard(isDirty, save = null, { canSave = null, discard = null, asksOnUpdate = null } = {}) {
  function onBeforeUnload(e) {
    if (!isDirty.value) return;
    // the browser shows its own wording ; assigning returnValue is what triggers it
    e.preventDefault();
    e.returnValue = '';
  }

  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload));
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload));

  /**
   * Asks whether to leave the unsaved changes, in the app's dialog : Save and leave while the page
   * can save.
   *
   * Returns:
   *   Promise<boolean>: true to leave (saved, or dropped), false to stay.
   */
  async function ask() {
    const leave = await askToLeave(save && (!canSave || canSave()) ? save : null, () => isDirty.value);
    // left without saving : the changes dropped where the page says how
    if (leave && discard && isDirty.value) discard();
    return leave;
  }

  onBeforeRouteLeave(() => {
    if (!isDirty.value) return true;
    return ask();
  });

  // another address of the same page (a designer section or tab) : asked when it leaves the changes
  if (asksOnUpdate) {
    onBeforeRouteUpdate((to, from) => {
      if (!isDirty.value || !asksOnUpdate(to, from)) return true;
      return ask();
    });
  }

  return { ask };
}

export default useUnsavedGuard;
