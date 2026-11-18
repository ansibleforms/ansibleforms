// Whether a bar held at the window's bottom (position: sticky ; bottom: 0) is stuck there, over
// the content that scrolls under it, or sits in its own place at the content's end. A sentinel
// put right after the bar is out of view below while the bar is stuck. The bar then draws the
// line that closes what passes under it (the output's bottom border), which its own place has.
import { ref, watch, onBeforeUnmount } from 'vue';

/**
 * Follows whether a sticky bottom bar is stuck.
 *
 * Args:
 *   sentinel (Ref<HTMLElement>): an empty element right after the bar.
 *
 * Returns:
 *   Ref<boolean>: true while the bar is stuck over the content.
 */
export function useStuckBar(sentinel) {
  const stuck = ref(false);
  if (typeof IntersectionObserver !== 'function') return stuck;
  const observer = new IntersectionObserver(([entry]) => {
    // below the view : the bar is held over the content ; in view (or above) : in its place
    stuck.value =
      !entry.isIntersecting && entry.boundingClientRect.top > (entry.rootBounds?.bottom ?? window.innerHeight);
  });
  watch(
    sentinel,
    (el, before) => {
      if (before) observer.unobserve(before);
      if (el) observer.observe(el);
      else stuck.value = false;
    },
    { immediate: true },
  );
  onBeforeUnmount(() => observer.disconnect());
  return stuck;
}

export default useStuckBar;
