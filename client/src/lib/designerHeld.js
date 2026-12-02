/******************************************************************/
/*                                                                */
/*  designerHeld : whether the designer was the user's (its lock */
/*  theirs) the last time this browser read it. Before the lock   */
/*  is read again - a reload, the start-up screen - the page      */
/*  draws what it most likely is : the sections' placeholders     */
/*  when it was the user's, its message while off otherwise.      */
/*  Kept in the browser only, a guess the next read corrects.     */
/*                                                                */
/******************************************************************/

const KEY = 'af_designer_held';

/**
 * Whether the designer was the user's the last time its lock was read here.
 *
 * Returns:
 *   boolean: true when it was ; false when not, or never read, or the storage is unavailable.
 */
export function wasHeld() {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    // no storage (a private window, blocked site data) : the usual case, off
    return false;
  }
}

/**
 * Remembers whether the designer is the user's, as its lock was just read.
 *
 * Args:
 *   held (boolean): the lock is the user's.
 */
export function rememberHeld(held) {
  try {
    if (held) window.localStorage.setItem(KEY, '1');
    else window.localStorage.removeItem(KEY);
  } catch {
    // no storage : the next reload guesses off, and the read corrects it
  }
}

export default { wasHeld, rememberHeld };
