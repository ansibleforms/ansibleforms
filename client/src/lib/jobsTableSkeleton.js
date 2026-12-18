/******************************************************************/
/*                                                                */
/*  The jobs list while it loads, as its page draws it            */
/*  (pages/jobs.vue) : its title line's controls and its table's  */
/*  columns, as wide as they usually are (measured on the page),  */
/*  and as many rows as its pager will show. The start-up screen  */
/*  (lib/pageSkeleton.js) and the page use the same, so the grey  */
/*  list does not change between the two, and the real one takes  */
/*  its place without anything moving.                            */
/*                                                                */
/******************************************************************/
import Helpers from '@/lib/Helpers';
import { mayDeleteJobs } from '@/lib/jobActions';
import { FIT_MIN, fitRowCount, fitSize, nearestSize } from '@/lib/tableFit';

/**
 * The jobs list's title line : the search, Select all (only for a user who may delete jobs, as the
 * page shows it), Columns and Refresh.
 *
 * Args:
 *   options (object|null): the user's role options.
 *
 * Returns:
 *   Array: the controls by their names (lib/titleButtons.js) ; Select all with the count the list
 *   had.
 */
export function jobsListControls(options) {
  return ['search', ...(mayDeleteJobs({ options }) ? ['selectAll:jobs'] : []), 'columns', 'refreshJobs'];
}

// ------------------------------------------------------------------
// the table's columns (AppSkeleton 'table' tableColumns), as the page lays them out on a full
// page of jobs (measured on a wide screen, the forms' names long enough to fill their column) :
// each its width in px, its label's and its value's widths, where its value sits (end : a number)
// and what it shows (a tick box, a text, a status pill, the row's menu ; empty : the steps' caret,
// shown on a multistep job only). The spacer takes what the columns leave, before the menu, as
// the page's (directives/fitColumns.js) ; a narrower window cuts the last ones, as the page's
// table then scrolls
// ------------------------------------------------------------------
export const JOBS_COLUMNS = [
  { width: 40, kind: 'check' },
  { width: 67, head: 18, align: 'end', cell: 26 },
  { width: 29, kind: 'empty' },
  { width: 240, head: 38, cell: 180 },
  { width: 109, head: 62, cell: 64 },
  { width: 207, head: 80, cell: 172 },
  { width: 207, head: 70, cell: 172 },
  { width: 129, head: 68, align: 'end', cell: 40 },
  { width: 163, head: 50, kind: 'pill' },
  { width: 224, head: 90, cell: 120 },
  { kind: 'spacer' },
  { width: 57, kind: 'menu' },
];

// the pager's sizes (components/BsPagination.vue) and its name on the jobs list
const SIZES = [10, 20, 50, 100];
const PAGER = 'jobs';
// a row's height and where the rows start on a usual window (measured : the header, the title
// line, the table's head), and the room under them (the range and the pager)
const ROW_HEIGHT = 37;
const ROWS_TOP = 367;
const PAGER_ROOM = 70;

/**
 * How many rows the jobs list's pager will show : the size the user picked (a cookie), else the
 * one that fits the window (lib/tableFit.js), as BsPagination decides it.
 *
 * Args:
 *   height (number): the window's height, in px.
 *
 * Returns:
 *   number: the rows.
 */
export function jobsSkeletonRows(height = typeof window !== 'undefined' ? window.innerHeight : 800) {
  let saved;
  try {
    saved = parseInt(Helpers.getCookie(`pagination_${PAGER}_perPage`), 10);
  } catch {
    saved = NaN;
  }
  if (saved > 0) return nearestSize(saved, SIZES);
  const fits = fitRowCount(height - ROWS_TOP - PAGER_ROOM, ROW_HEIGHT) ?? FIT_MIN;
  return fitSize(fits, SIZES);
}

export default { jobsListControls, JOBS_COLUMNS, jobsSkeletonRows };
