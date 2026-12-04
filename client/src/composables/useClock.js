/******************************************************************/
/*                                                                */
/*  A clock for what is still running : the time now, ticking     */
/*  every second while something runs, so a duration counts up    */
/*  (a running job in the jobs list and in its facts, a running   */
/*  workflow node). It stands still while nothing runs, and stops */
/*  for good when its component goes.                             */
/*                                                                */
/******************************************************************/
import { ref, watch, onBeforeUnmount } from 'vue';

/**
 * The time now, ticking while something runs.
 *
 * Args:
 *   running (function): a getter (watched), true while something runs.
 *   every (number): how often it ticks, in milliseconds ; a second by default.
 *
 * Returns:
 *   Ref<number>: the time now (epoch ms), set again at every tick and as soon as something
 *     runs again ; read in a render, the render follows it.
 */
export function useClock(running, every = 1000) {
  const now = ref(Date.now());
  let clock = null;

  // ─── the ticks : only while something runs ───
  const stop = () => {
    clearInterval(clock);
    clock = null;
  };
  watch(
    running,
    (on) => {
      stop();
      if (!on) return;
      // from now on : a duration that starts does not count from when the clock last stood still
      now.value = Date.now();
      clock = setInterval(() => (now.value = Date.now()), every);
    },
    { immediate: true },
  );

  // ─── its component gone : no tick left behind ───
  onBeforeUnmount(stop);
  return now;
}
