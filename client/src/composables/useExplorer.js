/******************************************************************/
/*                                                                */
/*  useExplorer : the state of a Designer file explorer, the one  */
/*  every section used to restate. The rows folded (a Set of      */
/*  their keys, lib/fileTree.js) with the header's Collapse all,  */
/*  and the search behind its magnifying glass : the box shown    */
/*  and focused, emptied when hidden, its X and Escape emptying   */
/*  it. AppFileExplorer draws them.                               */
/*                                                                */
/******************************************************************/
import { ref, computed, nextTick } from 'vue';

/**
 * A file explorer's folding and search.
 *
 * Args:
 *   opts (object, optional): {
 *     searchOf (object): another explorer whose search this one shares (one search box for
 *       sections shown in turn, as the forms' and the categories'), its own folding kept,
 *   }.
 *
 * Returns:
 *   object: {
 *     collapsed (Ref<Set<string>>): the keys of the rows folded,
 *     isCollapsed (key) => whether a row is folded,
 *     toggle (key) => folds or unfolds a row,
 *     allCollapsed (keys) => whether every one of the keys is folded (false for none),
 *     toggleAll (keys) => folds them all, or unfolds every row when they all are,
 *     searching (Ref<boolean>): whether the search box shows,
 *     filter (Ref<string>): what it holds,
 *     query (computed): the search trimmed, in lower case ('' for none),
 *     searchInput (Ref<HTMLInputElement>): the box, once in the dom,
 *     toggleSearch () => shows the box (focused) or hides it (emptied),
 *     clearSearch () => empties it, kept open and focused (its X, Escape),
 *   }.
 */
export function useExplorer({ searchOf = null } = {}) {
  // ─── folding ────────────────────────────────────────────────────────────────
  const collapsed = ref(new Set());

  /**
   * Whether a row is folded.
   *
   * Args:
   *   key (string): the row's key.
   *
   * Returns:
   *   boolean: folded.
   */
  const isCollapsed = (key) => collapsed.value.has(key);

  /**
   * Folds or unfolds a row.
   *
   * Args:
   *   key (string): the row's key.
   */
  function toggle(key) {
    if (collapsed.value.has(key)) collapsed.value.delete(key);
    else collapsed.value.add(key);
  }

  /**
   * Whether every one of the keys is folded : the header's double chevron then unfolds.
   *
   * Args:
   *   keys (string[]): the keys Collapse all folds.
   *
   * Returns:
   *   boolean: all folded ; false when there is none.
   */
  const allCollapsed = (keys) => keys.length > 0 && keys.every((k) => collapsed.value.has(k));

  /**
   * Collapse all : folds exactly the keys given (every other row unfolded), or unfolds every row
   * when they all are folded already.
   *
   * Args:
   *   keys (string[]): the keys it folds.
   */
  function toggleAll(keys) {
    collapsed.value = allCollapsed(keys) ? new Set() : new Set(keys);
  }

  // ─── search ─────────────────────────────────────────────────────────────────
  const search = searchOf ? pickSearch(searchOf) : newSearch();

  return {
    collapsed,
    isCollapsed,
    toggle,
    allCollapsed,
    toggleAll,
    ...search,
  };
}

/**
 * A new search : the box, what it holds, its toggle and its X.
 *
 * Returns:
 *   object: { searching, filter, query, searchInput, toggleSearch, clearSearch }.
 */
function newSearch() {
  const searching = ref(false);
  const filter = ref('');
  const query = computed(() => filter.value.trim().toLowerCase());
  const searchInput = ref(null);

  /**
   * Shows the search box, focused once vue has drawn it (else the toggle only shows a box
   * nobody can type in without clicking it first), or hides it, emptied.
   */
  function toggleSearch() {
    searching.value = !searching.value;
    if (!searching.value) {
      filter.value = '';
      return;
    }
    nextTick(() => searchInput.value?.focus());
  }

  /** Its X (and Escape) : emptied, the box kept open and focused. */
  function clearSearch() {
    filter.value = '';
    searchInput.value?.focus();
  }

  return { searching, filter, query, searchInput, toggleSearch, clearSearch };
}

/**
 * The search of another explorer, shared.
 *
 * Args:
 *   other (object): what useExplorer returned for it.
 *
 * Returns:
 *   object: { searching, filter, query, searchInput, toggleSearch, clearSearch }, its own.
 */
function pickSearch({ searching, filter, query, searchInput, toggleSearch, clearSearch }) {
  return { searching, filter, query, searchInput, toggleSearch, clearSearch };
}
