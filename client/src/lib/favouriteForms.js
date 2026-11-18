/******************************************************************/
/*                                                                */
/*  Favourite forms : the stars of the forms page and its         */
/*  Favourites toggle. The stars are the user's, kept on the      */
/*  server (/api/v2/favourite), so they follow them to every      */
/*  browser ; the toggle is remembered per user in this browser.  */
/*                                                                */
/******************************************************************/
import axios from 'axios';

// ─── the stars, on the server ────────────────────────────────────────────────

/**
 * The names of the forms the signed-in user starred (and still sees : a form renamed or deleted
 * is no longer listed).
 *
 * Returns:
 *   Promise<string[]>: the form names.
 */
export async function loadFavourites() {
  const result = await axios.get(`/api/v2/favourite?timestamp=${new Date().getTime()}`);
  return Array.isArray(result.data?.records) ? result.data.records : [];
}

/**
 * Stars or unstars a form for the signed-in user.
 *
 * Args:
 *   name (string): the form's name.
 *   on (boolean): true stars it, false unstars it.
 *
 * Returns:
 *   Promise<void>
 */
export async function setFavourite(name, on) {
  const url = `/api/v2/favourite/${encodeURIComponent(name)}`;
  if (on) await axios.put(url);
  else await axios.delete(url);
}

// ─── the toggle, in this browser ─────────────────────────────────────────────

/**
 * The browser's key of a user's Favourites toggle : one per user and sign-in type, so two
 * people sharing a browser each keep their own.
 *
 * Args:
 *   user (object): the signed-in user, its username and type.
 *
 * Returns:
 *   string: the key ; '' without a user.
 */
export function toggleKey(user) {
  if (!user?.username) return '';
  return `af_forms_favourites:${user.type || 'local'}:${user.username}`;
}

/**
 * Whether a user last left the Favourites toggle on, in this browser.
 *
 * Args:
 *   user (object): the signed-in user, its username and type.
 *
 * Returns:
 *   boolean: true when it was on.
 */
export function favouritesOnFor(user) {
  const key = toggleKey(user);
  if (!key) return false;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    // no storage (a private window) : off
    return false;
  }
}

/**
 * Remembers a user's Favourites toggle in this browser.
 *
 * Args:
 *   user (object): the signed-in user, its username and type.
 *   on (boolean): the toggle.
 */
export function rememberFavouritesOn(user, on) {
  const key = toggleKey(user);
  if (!key) return;
  try {
    if (on) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    // no storage : the toggle lasts for the page only
  }
}

// ─── the forms shown ─────────────────────────────────────────────────────────

/**
 * The forms shown : every one, or with the toggle on only the starred ones.
 *
 * Args:
 *   forms (object[]): the forms, each with its name.
 *   favourites (Set<string>|string[]): the starred form names.
 *   on (boolean): the Favourites toggle.
 *
 * Returns:
 *   object[]: the forms to show, in their order.
 */
export function favouriteFilter(forms, favourites, on) {
  const list = forms || [];
  if (!on) return list;
  const starred = favourites instanceof Set ? favourites : new Set(favourites || []);
  return list.filter((f) => starred.has(f.name));
}
