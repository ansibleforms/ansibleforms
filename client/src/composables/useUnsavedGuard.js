import { onMounted, onBeforeUnmount } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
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
 * @returns {{ ask: () => Promise<boolean> }} the question itself, for a step of the page's own
 *   that leaves its changes (the designer turned off) : true to go on, false to stay.
 */
export function useUnsavedGuard(isDirty, save = null, { canSave = null } = {}) {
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
  function ask() {
    return askToLeave(save && (!canSave || canSave()) ? save : null, () => isDirty.value);
  }

  onBeforeRouteLeave(() => {
    if (!isDirty.value) return true;
    return ask();
  });

  return { ask };
}

export default useUnsavedGuard;
