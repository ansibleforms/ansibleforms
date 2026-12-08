/******************************************************************/
/*                                                                */
/*  The left menus' width : the Designer's, the settings', the    */
/*  jobs', the profile's (BsSidebar) and the forms page's         */
/*  category list (AppFormsMenu). One width for all of them,      */
/*  dragged by the line on a menu's right edge                    */
/*  (AppSidebarHandle), remembered in the browser and set as the  */
/*  CSS variable --af-sidebar-width every menu reads.             */
/*                                                                */
/******************************************************************/
import { ref, watch } from 'vue';

// in rem, so the menu grows with the browser's font size as its text does
export const SIDEBAR_WIDTH = { start: 21, min: 16, max: 32 };

const WIDTH_KEY = 'af.sidebarWidth';

/**
 * A width kept between the menu's smallest and its largest, rounded to a hundredth of a rem.
 *
 * Args:
 *   rem (number): the width asked for, in rem.
 *
 * Returns:
 *   number: the width to use, in rem ; the default one for anything that is not a number.
 */
export function clampSidebarWidth(rem) {
  if (typeof rem !== 'number' || !Number.isFinite(rem)) return SIDEBAR_WIDTH.start;
  const kept = Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, rem));
  return Math.round(kept * 100) / 100;
}

/**
 * The menu's width once its line moved : the width it started at, plus what the line moved
 * (dragged right, wider), kept between min and max.
 *
 * Args:
 *   startRem (number): the width when the drag started, in rem.
 *   movedPx (number): how far the line moved, in pixels (to the right is positive).
 *   remPx (number): the size of a rem, in pixels (the root font size).
 *
 * Returns:
 *   number: the new width, in rem.
 */
export function sidebarWidthAfterDrag(startRem, movedPx, remPx) {
  return clampSidebarWidth(startRem + movedPx / (remPx || 16));
}

/**
 * The width last left, from the browser.
 *
 * Returns:
 *   number: the width in rem ; the default one when nothing (or nothing valid) is kept.
 */
function readWidth() {
  try {
    const kept = localStorage.getItem(WIDTH_KEY);
    return kept === null ? SIDEBAR_WIDTH.start : clampSidebarWidth(Number(kept));
  } catch {
    return SIDEBAR_WIDTH.start;
  }
}

/** The left menus' width, in rem. */
export const sidebarWidth = ref(readWidth());

// step 1 : every menu reads the variable ; step 2 : the width is kept for the next visit
watch(
  sidebarWidth,
  (rem) => {
    if (typeof document !== 'undefined') document.documentElement.style.setProperty('--af-sidebar-width', `${rem}rem`);
    try {
      if (rem === SIDEBAR_WIDTH.start) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(rem));
    } catch {
      // a browser that keeps nothing : the width holds until the page reloads
    }
  },
  { immediate: true },
);
