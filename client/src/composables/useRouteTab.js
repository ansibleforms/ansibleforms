/******************************************************************/
/*                                                                */
/*  useRouteTab : a page's tab kept in its address, its last part */
/*  (/settings/general/git, /settings/users/1/groups), as every   */
/*  place in the app is ; its route ends in /:tab? (the router).  */
/*                                                                */
/*  The tab shown follows the url and the url follows the tab : a */
/*  link or a bookmark opens a tab, the title's steps link to     */
/*  theirs, and Back returns to the tab before. The first tab has */
/*  no part of its own, so a page's plain address still opens it. */
/*                                                                */
/******************************************************************/
import { ref, watch } from 'vue';
import { useRoute, useRouter, isNavigationFailure, NavigationFailureType } from 'vue-router';

/**
 * A tab kept in the url.
 *
 * Args:
 *   firstTab (string|Function): the tab shown without ?tab (a function when it depends on the
 *     page, as the settings pages').
 *   isTab (Function): whether a key is one of the page's tabs (an unknown ?tab opens the first).
 *
 * Returns:
 *   object: { activeTab (a ref : set it to change the tab), tabLink (key) => the route of a tab }.
 */
export function useRouteTab(firstTab, isTab = () => true) {
  const route = useRoute();
  const router = useRouter();
  const first = () => (typeof firstTab === 'function' ? firstTab() : firstTab);
  // ------------------------------------------------------------------
  // the tab the url names, when it is one of the page's ; else the first
  // ------------------------------------------------------------------
  const fromRoute = () => {
    const key = route.params?.tab ? String(route.params.tab) : '';
    return key && isTab(key) ? key : first();
  };
  const activeTab = ref(fromRoute());

  /**
   * The route of a tab : this page, its tab as the last part of the address (none for the first
   * tab).
   *
   * Args:
   *   key (string): the tab.
   *
   * Returns:
   *   object: a route location.
   */
  const tabLink = (key) => {
    const params = { ...route.params };
    if (key && key !== first()) params.tab = key;
    else delete params.tab;
    // another tab than the address's starts on its first page : the page of a tab's table
    // (?page, AppTablePager) is that tab's
    const query = { ...route.query };
    const current = route.params?.tab ? String(route.params.tab) : first();
    if ((key || first()) !== current) delete query.page;
    return { name: route.name, params, query };
  };

  // ------------------------------------------------------------------
  // the url changed (a link, Back) : its tab ; the tab changed : the url
  // ------------------------------------------------------------------
  watch(
    () => route.path,
    () => {
      activeTab.value = fromRoute();
    },
  );
  watch(activeTab, async (key) => {
    const want = key && key !== first() ? key : undefined;
    if ((route.params?.tab || undefined) === want) return;
    // stayed (Cancel on the unsaved changes question) : the tab the url still names
    const failure = await router.replace(tabLink(key));
    if (isNavigationFailure(failure, NavigationFailureType.aborted)) activeTab.value = fromRoute();
  });
  // a tab the page does not have (or the first tab's own name) : the page's plain address
  if (route.params?.tab && fromRoute() === first()) router.replace(tabLink(first()));
  return { activeTab, tabLink };
}
