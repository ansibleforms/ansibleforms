/******************************************************************/
/*                                                                */
/*  useFullscreen : a panel shown over the whole window and back, */
/*  the workflow graph's and a job's data panels' (extravars,     */
/*  artifacts, hosts and tasks) : Esc or the panel's button       */
/*  closes it, and the page under it does not scroll meanwhile.   */
/*                                                                */
/******************************************************************/
import { ref, watch, onBeforeUnmount } from 'vue';

/**
 * A full screen switch for a panel.
 *
 * Args:
 *   options (object): onOpen (function), called each time the panel goes full screen.
 *
 * Returns:
 *   object: fullscreen (ref of boolean), toggle (function).
 */
export function useFullscreen({ onOpen } = {}) {
  const fullscreen = ref(false);

  /**
   * Closes the full screen on Esc.
   *
   * Args:
   *   e (KeyboardEvent): the key pressed.
   */
  function onKey(e) {
    // a dialog over the full screen (a node's output) closes first
    if (e.key === 'Escape' && !e.defaultPrevented) fullscreen.value = false;
  }

  // ─── the page under it : still, and Esc listened to while it is open ─────────
  watch(fullscreen, (on) => {
    document.body.style.overflow = on ? 'hidden' : '';
    if (on) {
      document.addEventListener('keydown', onKey);
      onOpen?.();
    } else {
      document.removeEventListener('keydown', onKey);
    }
  });
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKey);
    if (fullscreen.value) document.body.style.overflow = '';
  });

  /**
   * Goes full screen, or back.
   */
  function toggle() {
    fullscreen.value = !fullscreen.value;
  }

  return { fullscreen, toggle };
}
