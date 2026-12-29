/******************************************************************/
/*                                                                */
/*  A pick undone by a click anywhere else (the Insights' day and */
/*  row, the Storage page's day), or by Escape.                   */
/*                                                                */
/******************************************************************/
import { onBeforeUnmount, onMounted } from 'vue';

// what a click on keeps the pick : the rows (a log's too, whose text is selected), and whatever does
// something of its own
const KEEPS =
  '.af-table tbody tr[role="button"], .af-log-table, .af-col-menu, a, button, input, select, label, th, .dropdown-menu, .dp--menu-wrapper, .pagination';

/**
 * Undoes a pick when the click is on nothing of its own, for as long as the component is mounted.
 *
 * Args:
 *   picked (Function): () => whether something is picked.
 *   clear (Function): undoes it.
 */
export function useClickAway(picked, clear) {
  const clickedAway = (event) => picked() && !event.target.closest?.(KEEPS) && clear();
  const escaped = (event) => event.key === 'Escape' && clear();
  onMounted(() => {
    document.addEventListener('click', clickedAway);
    document.addEventListener('keydown', escaped);
  });
  onBeforeUnmount(() => {
    document.removeEventListener('click', clickedAway);
    document.removeEventListener('keydown', escaped);
  });
}
