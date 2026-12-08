/******************************************************************/
/*                                                                */
/*  The left menus' width : the Designer's, the settings', the    */
/*  jobs', the profile's (BsSidebar) and the forms page's         */
/*  category list (AppFormsMenu). One width for all of them,      */
/*  dragged by the line on a menu's right edge                    */
/*  (AppSidebarHandle), remembered in the browser and set as the  */
/*  CSS variable --af-sidebar-width every menu reads. Not dragged */
/*  yet : the width for everyone (Settings > Appearance >         */
/*  Defaults).                                                    */
/*                                                                */
/******************************************************************/
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';

// in rem, so the menu grows with the browser's font size as its text does ; start : the app's own
// default, without one for everyone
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
 * The width this browser's user dragged the menus to, from the browser.
 *
 * Returns:
 *   number|null: the width in rem ; null when they never dragged it (or nothing valid is kept).
 */
function readOwnWidth() {
  try {
    const kept = localStorage.getItem(WIDTH_KEY);
    return kept === null ? null : clampSidebarWidth(Number(kept));
  } catch {
    return null;
  }
}

// the width for everyone (Settings > Appearance > Defaults), and the one this user dragged to
const defaultWidth = ref(SIDEBAR_WIDTH.start);
const ownWidth = ref(readOwnWidth());

/**
 * The width for everyone who has not dragged their own (Settings > Appearance > Defaults), as the
 * app's config gives it (lib/State.js applyAppConfig).
 *
 * Args:
 *   rem (number|null): the width in rem ; null for the app's own default.
 */
export function setDefaultSidebarWidth(rem) {
  defaultWidth.value = rem === null || rem === undefined ? SIDEBAR_WIDTH.start : clampSidebarWidth(Number(rem));
}

/**
 * Forgets the width this user dragged to : the menus follow the width for everyone again.
 */
export function resetSidebarWidth() {
  ownWidth.value = null;
}

/** The left menus' width, in rem : the user's own once dragged, else the width for everyone. */
export const sidebarWidth = computed({
  get: () => ownWidth.value ?? defaultWidth.value,
  set: (rem) => {
    ownWidth.value = clampSidebarWidth(rem);
  },
});

// every menu reads the variable
watch(
  sidebarWidth,
  (rem) => {
    if (typeof document !== 'undefined') document.documentElement.style.setProperty('--af-sidebar-width', `${rem}rem`);
  },
  { immediate: true },
);
// the user's own width is kept for the next visit ; none kept, the width for everyone
watch(ownWidth, (rem) => {
  try {
    if (rem === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(rem));
  } catch {
    // a browser that keeps nothing : the width holds until the page reloads
  }
});

// ─── hidden, and present ──────────────────────────────────────────────────────

const HIDDEN_KEY = 'af.sidebarHidden';
function readHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** The left menus hidden (the header's menu button, AppSidebarToggle) : the page takes the width. */
export const sidebarHidden = ref(readHidden());
watch(sidebarHidden, (hidden) => {
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, '1');
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // a browser that keeps nothing : hidden until the page reloads
  }
});

// how many left menus the page shows now : the header's menu button only where there is one
const shownMenus = ref(0);
/** True while the page has a left menu (BsSidebar, AppFormsMenu). */
export const hasSidebar = computed(() => shownMenus.value > 0);

/**
 * Counts a left menu while it is on the page, for the header's menu button. Called in the menu's
 * setup.
 */
export function useSidebarPresence() {
  onMounted(() => {
    shownMenus.value += 1;
  });
  onUnmounted(() => {
    shownMenus.value -= 1;
  });
}
