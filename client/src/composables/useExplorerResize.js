/******************************************************************/
/*                                                                */
/*  useExplorerResize : the width of a designer section's file    */
/*  explorer, dragged by the line between it and the editor       */
/*  (AppExplorerHandle). Every section opens it at the same width */
/*  (config/fileExplorer.js EXPLORER_WIDTH), the drag keeps it    */
/*  between its smallest and its largest.                         */
/*                                                                */
/******************************************************************/
import { ref } from 'vue';
import { EXPLORER_WIDTH, explorerWidthAfterDrag } from '@/config/fileExplorer';

/**
 * The explorer's width, and its drag.
 *
 * Args:
 *   layout (string): the selector of the grid the editor and the explorer are laid in (its width
 *     is what the drag measures against).
 *
 * Returns:
 *   object: {
 *     treeWidthPct (Ref<number>): the explorer's width, in percent of the grid's,
 *     startResize (MouseEvent) => starts the drag : the width follows the mouse until released,
 *   }.
 */
export function useExplorerResize(layout) {
  const treeWidthPct = ref(EXPLORER_WIDTH.start);

  /**
   * Drags the line between the editor and the explorer.
   *
   * Args:
   *   e (MouseEvent): the press on the line.
   */
  function startResize(e) {
    e.preventDefault();
    const grid = e.target.closest(layout);
    if (!grid) return;
    const startX = e.clientX;
    const width = grid.getBoundingClientRect().width;
    const startPct = treeWidthPct.value;
    // step 1 : the width follows the mouse
    const onMove = (ev) => {
      treeWidthPct.value = explorerWidthAfterDrag(startPct, ev.clientX - startX, width);
    };
    // step 2 : released, the page as it was
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  return { treeWidthPct, startResize };
}

export default useExplorerResize;
