/******************************************************************/
/*                                                                */
/*  The numbers of a pager's boxes (components/BsPagination.vue) : */
/*  some around the page shown, worked out from how many pages    */
/*  there are, never a list of them all.                          */
/*                                                                */
/******************************************************************/

/**
 * The pages whose boxes a pager shows between its first and its last.
 *
 * Args:
 *   page (number): the page shown, from 1.
 *   pages (number): how many there are.
 *   shown (number): how many boxes.
 *
 * Returns:
 *   number[]: their numbers.
 */
export function pageBoxes(page, pages, shown) {
  // fewer pages than boxes : all of them
  let from = 0;
  let count = pages;
  if (shown < pages) {
    // the page shown the second one, but at the end, where the boxes stop before the last page
    from = page >= pages - shown ? pages - shown - 1 : Math.max(page - 1, 1);
    count = shown;
  }
  return Array.from({ length: Math.min(count, pages - from) }, (_, i) => from + i + 1);
}
