/******************************************************************/
/*                                                                */
/*  useProfileMenu : the profile's left menu, its views sorted by */
/*  their labels (config/profileViews.js), as the profile page    */
/*  and the user's own record page (Profile > Account > its       */
/*  name) draw it : the open view marked, a click opens a view.   */
/*                                                                */
/******************************************************************/
import { computed, unref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useAppStore } from '@/stores/app';
import { profileViews, profileMenuViews } from '@/config/profileViews';

/**
 * The profile's views and its left menu.
 *
 * Args:
 *   active (Ref|Function|string): the view marked as open ; a function or ref is followed.
 *
 * Returns:
 *   object: { views (every view, config/profileViews.js), menuViews (computed : those the user
 *     may open, sorted), sidebarSections (computed : BsSidebar's sections), openView (name) =>
 *     opens a view }.
 */
export function useProfileMenu(active) {
  const router = useRouter();
  const store = useAppStore();
  const { t, locale } = useI18n();
  // the views of the left menu ; the api token's view follows the role options of the profile
  const views = profileViews(t, () => store.profile?.options);
  const menuViews = computed(() => profileMenuViews(views, locale.value));
  const activeName = () => (typeof active === 'function' ? active() : unref(active));

  /**
   * Opens a view of the profile, at its own address.
   *
   * Args:
   *   name (string): the view.
   */
  function openView(name) {
    router.replace(`/profile/${name}`).catch(() => {});
  }

  const sidebarSections = computed(() => [
    {
      title: '',
      items: menuViews.value.map((v) => ({
        title: v.label(),
        icon: v.icon,
        active: activeName() === v.name,
        action: () => openView(v.name),
      })),
    },
  ]);
  return { views, menuViews, sidebarSections, openView };
}

export default useProfileMenu;
