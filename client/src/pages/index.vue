<script setup>
import Profile from '@/lib/Profile';
import Form from '@/lib/Form';
import Helpers from '@/lib/Helpers';
import { useRoute, useRouter } from 'vue-router';
import { formsPath, categoryFromPath, formPath } from '@/lib/formsPath';
import { useAppStore } from '@/stores/app';
import { formsToolbar, useTileCount } from '@/lib/formTiles';
import {
  loadFavourites,
  setFavourite,
  favouritesOnFor,
  rememberFavouritesOn,
  favouriteFilter,
} from '@/lib/favouriteForms';
import { toast } from 'vue-sonner';
import AppLinkedText from '@/components/AppLinkedText.vue';
// the grey tiles while the forms load : as many as fill the grid at this width (lib/formTiles.js)
const tileCount = useTileCount();

const { t } = useI18n();

const authenticated = ref(false);
const formConfig = ref({});
// true while the forms are loading : the page shows its loading indicator meanwhile
const loading = ref(true);
// why the forms list could not be loaded (the server's own words when it sent some) : shown
// in place of the forms, rather than the empty page a failed load used to leave
const loadError = ref('');
const search = ref('');
const viewMode = ref('tiles'); // 'tiles' or 'list'
// the view picked in the caret's menu : the menu and the button say it at once, the forms then
// drawn in it (pickView) ; null once they are
const pickedView = ref(null);
const shownView = computed(() => pickedView.value || viewMode.value);
// the views the view button's caret offers, in its order, the one picked ticked
const viewActions = computed(() => [
  { key: 'tiles', icon: 'th', label: t('forms.tiles'), active: shownView.value === 'tiles' },
  { key: 'list', icon: 'th-list', label: t('forms.list'), active: shownView.value === 'list' },
]);
// the signed-in user (Profile.load) : whose stars and toggle these are
const user = ref(null);
// the names of the forms the user starred (lib/favouriteForms.js), kept on the server
const favourites = ref(new Set());
// true once the stars are read : the empty text waits for them, not to flash while they load
const favouritesLoaded = ref(false);
// the Favourites toggle : only the starred forms ; remembered per user in this browser
const favouritesOn = ref(false);
// the forms whose star is being saved : a second click waits for the first
const starring = ref(new Set());
// the stars just clicked, the mouse still on them : they show their new state (gold, or the
// outline), not the hover's preview of a click, until the mouse leaves
const settled = ref(new Set());
function settleStar(name, on) {
  const next = new Set(settled.value);
  if (on) next.add(name);
  else next.delete(name);
  settled.value = next;
}
const store = useAppStore();
// the view for whoever has not chosen one (Settings > Appearance > Defaults), once it is known
watch(
  () => store.formsView,
  (v) => {
    const chosen = Helpers.getCookie('forms_view_mode');
    if (!chosen && (v === 'tiles' || v === 'list')) viewMode.value = v;
  },
);

const route = useRoute();
const router = useRouter();
const showWarnings = ref(false);

const forms = computed(() => {
  // sort a copy : sorting formConfig.value.forms in place would mutate the
  // loaded config from inside a computed
  return formConfig.value?.forms?.slice().sort((a, b) => {
    // First, sort by "order" (undefined orders go last)
    const orderA = a.order !== undefined ? a.order : Number.MAX_SAFE_INTEGER;
    const orderB = b.order !== undefined ? b.order : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    // Then, sort by name (case-insensitive)
    const nameA = (a.name || '').toLowerCase();
    const nameB = (b.name || '').toLowerCase();
    if (nameA > nameB) return 1;
    if (nameA < nameB) return -1;
    return 0;
  });
});

// the category browsed : its address read back against the config's categories ('' every
// form, until the config is loaded too ; null for an address no category has)
const categoryInPath = computed(() => categoryFromPath(route.params.category, formConfig.value?.categories));
const currentCategory = computed(() => categoryInPath.value || '');
// an address no category has (renamed, removed) : every form, at its own address - checked
// again once the config is loaded, since until then no address names a category
watch([categoryInPath, () => formConfig.value?.categories], ([category, categories]) => {
  if (category === null && categories) router.replace(formsPath('')).catch((_e) => {});
  // a category named another way (/forms/Expressions) : at its own address, /forms/expressions
  else if (category && route.path !== formsPath(category)) router.replace(formsPath(category)).catch((_e) => {});
});

const filteredFormsBySearch = computed(() => {
  // the Favourites toggle first : only the starred forms (lib/favouriteForms.js)
  var f = favouriteFilter(forms.value, favourites.value, favouritesOn.value);
  if (search.value) {
    return f.filter((x) => x.name.toLowerCase().includes(search.value.toLowerCase()));
  } else {
    return f;
  }
});

// none of the user's forms is starred : with the toggle on, the page says how to star one
const noFavourites = computed(
  () => favouritesLoaded.value && !(forms.value || []).some((f) => favourites.value.has(f.name)),
);

function isFavourite(form) {
  return favourites.value.has(form.name);
}

// the toggle switched : remembered for this user in this browser
function toggleFavourites() {
  favouritesOn.value = !favouritesOn.value;
  rememberFavouritesOn(user.value, favouritesOn.value);
}

// a star clicked : the form starred or unstarred at once, put back when the server refuses it
async function toggleStar(form) {
  const name = form.name;
  if (starring.value.has(name)) return;
  settleStar(name, true);
  const on = !favourites.value.has(name);
  const apply = (value) => {
    const next = new Set(favourites.value);
    if (value) next.add(name);
    else next.delete(name);
    favourites.value = next;
  };
  starring.value = new Set(starring.value).add(name);
  apply(on);
  try {
    await setFavourite(name, on);
  } catch (err) {
    apply(!on);
    toast.error(Helpers.parseAxiosResponseError(err, t('forms.favouriteFailed')));
  } finally {
    const left = new Set(starring.value);
    left.delete(name);
    starring.value = left;
  }
}

function setView(m) {
  if (m !== 'tiles' && m !== 'list') return;
  viewMode.value = m;
  Helpers.setCookie('forms_view_mode', m, 365);
}

/**
 * A view picked in the caret's menu : the menu and the button show it first, painted, then the
 * forms are drawn in it (many forms take a moment, and the old view stayed ticked meanwhile).
 *
 * Args:
 *   m (string): tiles or list.
 */
function pickView(m) {
  if ((m !== 'tiles' && m !== 'list') || m === viewMode.value) return;
  pickedView.value = m;
  // two frames : the first paints the menu and the button, the second draws the forms
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      setView(m);
      pickedView.value = null;
    }),
  );
}

// the category browsed, remembered for the session : a form opened from here shows it
// highlighted in its own forms menu
watch(
  currentCategory,
  (category) => {
    try {
      sessionStorage.setItem('af_forms_category', category);
    } catch (e) {
      // no storage (a private window) : the form highlights its own category
    }
  },
  { immediate: true },
);

function select(path) {
  router.replace(formsPath(path)).catch((_e) => {});
}

const getForms = computed(() => {
  return filterForms(currentCategory.value);
}); // the page title : the open category's name and icon (a sub category with its path, e.g.
// Expressions › Test1), "All forms" when none is open
function findCategory(items, names) {
  const item = (items || []).find((c) => c.name === names[0]);
  if (!item || names.length === 1) return item;
  return findCategory(item.items, names.slice(1));
}
const categoryTitle = computed(() => {
  if (!currentCategory.value) return { title: t('forms.allForms'), icon: 'list', crumbs: [] };
  const names = currentCategory.value.split('/');
  // every step with its own icon : the category, then each sub category below it
  const crumbs = names.map((name, i) => ({
    title: name,
    icon: findCategory(formConfig.value?.categories, names.slice(0, i + 1))?.icon || 'folder',
    // each step a link to its category
    to: formsPath(names.slice(0, i + 1).join('/')),
  }));
  return { title: names.join(' › '), icon: crumbs[crumbs.length - 1].icon, crumbs: crumbs.length > 1 ? crumbs : [] };
});

// the list view shows an icon column only when one of the listed forms has an icon or image
const listHasIcons = computed(() => (getForms.value || []).some((f) => f.icon || f.image));

function filterForms(category) {
  var f = filteredFormsBySearch.value || [];
  if (!category) {
    return f;
  } else {
    return f.filter((item) => {
      if (item.categories != undefined) {
        for (let j = 0; j < item.categories.length; j++) {
          if (inCategory(item.categories[j], category)) return true;
        }
        return false;
      } else {
        return category == 'Default';
      }
    });
  }
}

function inCategory(c, category) {
  var x = category.split('/');
  var y = c.split('/');
  for (let i = 0; i < x.length; i++) {
    if (i < y.length) {
      if (x[i] != y[i]) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function getFormClass(form) {
  return form.tileClass ?? 'bg-primary-subtle';
}

onMounted(async () => {
  user.value = (await Profile.load()) || null;
  authenticated.value = !!user.value;
  if (!authenticated.value) {
    loading.value = false;
    return;
  }
  favouritesOn.value = favouritesOnFor(user.value);
  // the stars beside the forms : a failure leaves them all off, the forms still show
  loadFavourites()
    .then((names) => (favourites.value = new Set(names)))
    .catch((_e) => {})
    .finally(() => (favouritesLoaded.value = true));
  try {
    formConfig.value = await Form.list();
  } catch (err) {
    // Form.list wraps the axios error (its cause) : the server's reason is read from that,
    // with a translated fallback when it gave none
    loadError.value = Helpers.parseAxiosResponseError(err?.cause || err, t('forms.listLoadFailedReason'));
  } finally {
    loading.value = false;
  }
  // restore view mode from cookie if present
  const vm = Helpers.getCookie('forms_view_mode');
  if (vm && (vm === 'tiles' || vm === 'list')) viewMode.value = vm;
  // none chosen : the view Settings > Appearance > Defaults sets for everyone
  else if (store.formsView === 'tiles' || store.formsView === 'list') viewMode.value = store.formsView;
});
</script>
<template>
  <AppNav />
  <BsOffCanvas
    :show="showWarnings && (formConfig?.warnings?.length > 0 || formConfig?.errors?.length > 0)"
    icon="triangle-exclamation"
    :title="t('forms.formWarnings')"
    @close="showWarnings = false"
  >
    <template #default>
      <!--
              TEXT, not v-html. These strings are built by Form.load and embed the FORM
              NAME and the yaml/validator error verbatim - and a form is a file in a forms
              repository, which is a different trust domain from AnsibleForms itself
              (whoever may push to that git repo, not only an AnsibleForms admin). A form
              named `<img src=x onerror=...>` therefore executed in the browser of every
              user who opened this page, and the tokens live in localStorage. None of
              these messages contains deliberate HTML, so nothing is lost; pre-line keeps
              the \r\n in "Failed to validate form 'x'.<newline><reason>" readable.
            -->
      <p v-for="(w, i) in formConfig.warnings" :key="'warning' + i" class="mb-3 text-prewrap">{{ w }}</p>
      <p v-for="(e, i) in formConfig.errors" :key="'error' + i" class="mb-3 has-text-danger text-prewrap">{{ e }}</p>
    </template>
  </BsOffCanvas>
  <div class="flex-shrink-0">
    <main class="d-flex flex-nowrap af-settings-layout">
      <!-- the menu draws at once (its last categories) ; the forms come in beside it -->
      <div class="w-100 d-flex flex-column">
        <div class="row g-0 flex-grow-1 flex-md-nowrap af-forms-row">
          <!-- the categories : the shared forms menu (a form's page shows it too) -->
          <AppFormsMenu :formConfig="formConfig" :currentCategory="currentCategory" @select="select" />
          <!-- the forms loading : the page's title at once, the tiles as grey placeholders -->
          <div v-if="loading && !forms" class="col h-100 bg-body">
            <AppSettings
              bare
              :title="categoryTitle.title"
              :icon="categoryTitle.icon"
              :crumbs="categoryTitle.crumbs"
              :description="t('forms.pageDescription')"
            >
              <!-- the search, Favourites and the view switch, grey in their place -->
              <template #headerActions>
                <AppSkeleton shape="buttons" :widths="formsToolbar(viewMode)" />
              </template>
              <AppSkeleton shape="tiles" :count="tileCount" />
            </AppSettings>
          </div>
          <!-- the forms list failed to load : why, instead of a blank page -->
          <div v-else-if="authenticated && loadError" class="col h-100 bg-body">
            <AppSettings
              bare
              :title="categoryTitle.title"
              :icon="categoryTitle.icon"
              :crumbs="categoryTitle.crumbs"
              :description="t('forms.pageDescription')"
            >
              <div class="alert alert-danger" role="alert">
                <div class="fw-bold mb-1">{{ t('forms.listLoadFailed') }}</div>
                <!-- text, not v-html : the server's message -->
                <div style="white-space: pre-line">{{ loadError }}</div>
              </div>
            </AppSettings>
          </div>
          <div v-else-if="authenticated && forms" class="col h-100 bg-body">
            <!-- the same page layout as the other pages : the open category as the title, with the
                 search and the view switch on the right, and the divider under it -->
            <AppSettings
              v-if="forms"
              bare
              :title="categoryTitle.title"
              :icon="categoryTitle.icon"
              :crumbs="categoryTitle.crumbs"
              :description="t('forms.pageDescription')"
            >
              <template #headerActions>
                <div class="d-flex align-items-center gap-2 af-forms-toolbar">
                  <BsSearch v-model="search" style="width: 320px" />
                  <button
                    v-if="formConfig?.warnings?.length > 0 || formConfig?.errors?.length > 0"
                    @click="showWarnings = !showWarnings"
                    class="btn btn-warning text-nowrap"
                    type="button"
                  >
                    <span class="me-1">
                      <FaIcon icon="exclamation-triangle" />
                    </span>
                    {{ showWarnings ? t('forms.hideWarnings') : t('forms.hasWarnings') }}
                    {{ t('forms.warningsOrErrors') }}
                  </button>
                  <!-- the Favourites toggle : only the starred forms -->
                  <button
                    class="btn btn-outline-primary text-nowrap"
                    :class="{ 'af-favourites-on': favouritesOn }"
                    type="button"
                    :aria-pressed="favouritesOn ? 'true' : 'false'"
                    @click="toggleFavourites"
                  >
                    <span class="me-1 af-favourites-star"><FaIcon :icon="favouritesOn ? 'star' : 'far,star'" /></span>
                    {{ t('forms.favourites') }}
                  </button>
                  <!-- the view : the one shown, a label ; its separate caret opening both, the one shown
                       ticked (as a job's Relaunch) -->
                  <BsDropdownButton
                    colorClass="outline-primary"
                    cssClass="text-nowrap"
                    :icon="shownView === 'tiles' ? 'th' : 'th-list'"
                    :label="shownView === 'tiles' ? t('forms.tiles') : t('forms.list')"
                    :actions="viewActions"
                    :fullWidth="false"
                    :menuEnd="true"
                    :labelOnly="true"
                    @action="pickView"
                  />
                </div>
              </template>
              <!-- the toggle on, nothing starred : how to star a form -->
              <p v-if="favouritesOn && noFavourites" class="text-body-secondary af-no-favourites">
                {{ t('forms.noFavourites') }}
              </p>
              <div v-else-if="viewMode === 'tiles'" class="row align-content-stretch g-4">
                <div class="col-md-6 col-lg-4 col-xxl-3 position-relative" v-for="form in getForms" :key="form.name">
                  <!-- the star, top right : beside the tile's link, not in it ; a click never opens the form -->
                  <button
                    type="button"
                    class="btn af-star af-star-tile"
                    :class="{ 'af-star-on': isFavourite(form), 'af-star-settled': settled.has(form.name) }"
                    :title="isFavourite(form) ? t('forms.removeFavourite') : t('forms.addFavourite')"
                    :aria-label="isFavourite(form) ? t('forms.removeFavourite') : t('forms.addFavourite')"
                    :aria-pressed="isFavourite(form) ? 'true' : 'false'"
                    @click.stop.prevent="toggleStar(form)"
                    @mouseenter="settleStar(form.name, false)"
                    @mouseleave="settleStar(form.name, false)"
                  >
                    <!-- starred : filled gold, outlined in black while hovered (what a click does) -->
                    <template v-if="isFavourite(form)">
                      <FaIcon icon="star" class="af-star-idle" />
                      <FaIcon icon="far,star" class="af-star-hover" />
                    </template>
                    <!-- not starred : outlined, filled while hovered (what a click does) -->
                    <template v-else>
                      <FaIcon icon="far,star" class="af-star-idle" />
                      <FaIcon icon="star" class="af-star-hover" />
                    </template>
                  </button>
                  <router-link
                    :to="formPath(form.name)"
                    class="card h-100 p-4 text-reset text-decoration-none"
                    :class="getFormClass(form)"
                  >
                    <div class="row">
                      <div v-if="form.image || form.icon" class="col-3 text-center">
                        <img v-if="form.image" :src="form.image" alt="Image" class="img-fluid" />
                        <span v-if="form.icon" class="icon is-large text-body">
                          <FaIcon
                            :icon="form.icon"
                            :size="form.iconSize"
                            :color="form.iconColor"
                            :overlayIcon="form.overlayIcon"
                            :overlayIconCircle="form.overlayIconCircle"
                            :overlayIconTransform="form.overlayIconTransform"
                            :overlayIconColor="form.overlayIconColor"
                            :overlayIconText="form.overlayIconText"
                            :overlayIconTextPosition="form.overlayIconTextPosition"
                            :overlayIconTextColor="form.overlayIconTextColor"
                          />
                        </span>
                      </div>
                      <div class="col text-body">
                        <p class="fw-bold af-tile-name" :class="getFormClass(form)">
                          {{ form.name }}
                        </p>
                        <p><AppLinkedText :text="form.description" inline /></p>
                      </div>
                    </div>
                  </router-link>
                </div>
              </div>
              <div v-else class="table-responsive af-list-frame">
                <table v-fit-columns class="table table-bordered table-hover mb-0">
                  <thead>
                    <tr>
                      <!-- the star column : first -->
                      <th class="af-star-cell" data-fit-keep="3rem"></th>
                      <!-- the icon column : only when a listed form has an icon or image ; no
                           separator between it and the name, the icon belongs with the name -->
                      <th v-if="listHasIcons" class="af-icon-cell" data-fit-keep="4rem"></th>
                      <th class="af-name-cell" :class="{ 'af-after-icon': listHasIcons }">{{ t('forms.name') }}</th>
                      <th class="af-desc-cell">{{ t('forms.description') }}</th>
                      <th class="af-fit-spacer"></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="form in getForms"
                      :key="form.name"
                      style="cursor: pointer"
                      @click="$router.push(formPath(form.name))"
                    >
                      <td class="af-star-cell text-center" :class="getFormClass(form)">
                        <!-- a click stars or unstars, never opens the form (the row's own click) -->
                        <button
                          type="button"
                          class="btn af-star"
                          :class="{ 'af-star-on': isFavourite(form), 'af-star-settled': settled.has(form.name) }"
                          :title="isFavourite(form) ? t('forms.removeFavourite') : t('forms.addFavourite')"
                          :aria-label="isFavourite(form) ? t('forms.removeFavourite') : t('forms.addFavourite')"
                          :aria-pressed="isFavourite(form) ? 'true' : 'false'"
                          @click.stop="toggleStar(form)"
                          @mouseenter="settleStar(form.name, false)"
                          @mouseleave="settleStar(form.name, false)"
                        >
                          <!-- starred : filled gold, outlined in black while hovered (what a click does) -->
                          <template v-if="isFavourite(form)">
                            <FaIcon icon="star" :fixedwidth="true" class="af-star-idle" />
                            <FaIcon icon="far,star" :fixedwidth="true" class="af-star-hover" />
                          </template>
                          <!-- not starred : outlined, filled while hovered (what a click does) -->
                          <template v-else>
                            <FaIcon icon="far,star" :fixedwidth="true" class="af-star-idle" />
                            <FaIcon icon="star" :fixedwidth="true" class="af-star-hover" />
                          </template>
                        </button>
                      </td>
                      <td v-if="listHasIcons" class="af-icon-cell text-center" :class="getFormClass(form)">
                        <img v-if="form.image" :src="form.image" alt="" class="af-list-image" />
                        <FaIcon
                          v-else-if="form.icon"
                          :icon="form.icon"
                          :color="form.iconColor"
                          :fixedwidth="true"
                          :overlayIcon="form.overlayIcon"
                          :overlayIconCircle="form.overlayIconCircle"
                          :overlayIconTransform="form.overlayIconTransform"
                          :overlayIconColor="form.overlayIconColor"
                          :overlayIconText="form.overlayIconText"
                          :overlayIconTextPosition="form.overlayIconTextPosition"
                          :overlayIconTextColor="form.overlayIconTextColor"
                        />
                      </td>
                      <td class="af-name-cell" :class="[getFormClass(form), { 'af-after-icon': listHasIcons }]">
                        {{ form.name }}
                      </td>
                      <td class="af-desc-cell" :class="getFormClass(form)" :title="form.description">
                        {{ form.description }}
                      </td>
                      <td class="af-fit-spacer"></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </AppSettings>
          </div>
        </div>
      </div>
    </main>
  </div>
</template>
<style scoped lang="scss">
// the list view's frame : the outer border is drawn by the wrapper, so its bottom corners
// can be rounded (a collapsed table border cannot) ; the cells keep only their inner lines
/* the page's column beside the categories : as wide as the row leaves it, never wider. A flex
   column will not shrink under its content's least width, and the list's fitted columns add up to
   a fraction of a pixel more : the column then sticks out half a pixel, the list's right border
   drawn across two pixels, as if double */
.col.h-100.bg-body {
  min-width: 0;
}
.af-list-frame {
  border: 1px solid var(--bs-border-color);
  /* rounded at its four corners, as the tiles' cards ; the table clipped to them, a list wider
     than the window still scrolling sideways (as tables.scss .af-table-frame) */
  border-radius: var(--bs-border-radius-lg);
  overflow-x: auto;
  overflow-y: hidden;
}
.af-list-frame > .table > :not(caption) > tr > :first-child {
  border-left-width: 0;
}
.af-list-frame > .table > :not(caption) > tr > :last-child {
  border-right-width: 0;
}
.af-list-frame > .table > thead > tr > * {
  border-top-width: 0;
}
/* Bootstrap's bordered table also draws a line above and below each row : the first row's
   top and the last row's bottom would double the frame's own border, so those two go */
.af-list-frame > .table > :not(caption) {
  border-top-width: 0;
  border-bottom-width: 0;
}
.af-list-frame > .table > thead > tr:first-child {
  border-top-width: 0;
}
/* the header row : a light grey, the same panel color as the left menu (Bootstrap's tertiary
   background, which the dark theme turns into a dark grey) */
.af-list-frame > .table > thead > tr > th {
  --bs-table-bg: var(--bs-tertiary-bg);
}
/* in the light theme that grey is all but white next to the rows : a step darker */
[data-bs-theme='light'] .af-list-frame > .table > thead > tr > th {
  --bs-table-bg: #f1f3f5;
}
/* and in the dark theme a clear step above the rows (below), like the menu panel */
[data-bs-theme='dark'] .af-list-frame > .table > thead > tr > th {
  --bs-table-bg: #2c3136;
}
/* the rows a shade lighter than the page (#212529), so the list stands apart from it */
[data-bs-theme='dark'] .af-list-frame > .table > tbody > tr > td {
  --bs-table-bg: #24282d;
}
.af-list-frame > .table > tbody > tr:last-child {
  border-bottom-width: 0;
}
.af-list-frame > .table > tbody > tr:last-child > * {
  border-bottom-width: 0;
}
// the list view's rows : more room above and below, every cell centred vertically
.table > :not(caption) > tr > td,
.table > :not(caption) > tr > th {
  padding-top: 0.85rem;
  padding-bottom: 0.85rem;
  vertical-align: middle;
}
// its icon column : a fixed width (wide images and icons fit, the names line up), and
// joined to the name column (no border between)
.af-icon-cell {
  width: 4rem;
  min-width: 4rem;
  white-space: nowrap;
  border-right-width: 0 !important;
  padding-left: 1rem !important;
  padding-right: 0.25rem !important;
}
// the star : a small button of its own, its own hover (the tile or the row under it is the
// form's link) ; gold when the form is starred
.af-star {
  --bs-btn-padding-x: 0.4rem;
  --bs-btn-padding-y: 0.15rem;
  --bs-btn-border-width: 0;
  color: var(--bs-secondary-color);
  line-height: 1;
}
.af-star {
  --bs-btn-hover-color: var(--bs-emphasis-color);
  --bs-btn-hover-bg: transparent;
  --bs-btn-active-color: var(--bs-emphasis-color);
  --bs-btn-active-bg: transparent;
}
// hovered : the star in the text's own colour (black), no background
.af-star:hover,
.af-star:focus-visible {
  color: var(--bs-emphasis-color);
  background-color: transparent;
}
.af-star-on {
  color: #f5b301;
}
// while hovered, the star as a click would make it, in the text's colour (black) : not starred,
// filled ; starred, outlined
.af-star-hover {
  display: none;
}
.af-star:hover,
.af-star:focus-visible {
  .af-star-idle {
    display: none;
  }
  .af-star-hover {
    display: inline-block;
  }
}
// just clicked, the mouse still on it : its new state, the hover's preview held back until the
// mouse leaves (settled) - gold when starred, the grey outline when not
.af-star.af-star-settled:hover {
  color: var(--bs-secondary-color);
  .af-star-idle {
    display: inline-block;
  }
  .af-star-hover {
    display: none;
  }
}
.af-star-on.af-star-settled:hover {
  color: #f5b301;
}
// on a tile : its top right corner, over the card (0.75rem of it the column's padding, half
// the g-4 gutter), the star itself 0.9rem from the card's top and 0.7rem from its right edge
// (its button's padding counted : 0.15rem above it, 0.4rem beside it) ; the tile's name keeps clear
.af-star-tile {
  position: absolute;
  top: 0.75rem;
  right: 1.05rem;
  z-index: 1;
}
.af-tile-name {
  padding-right: 1rem;
}
// the star column of the list : first, narrow
.af-star-cell {
  width: 3rem;
  min-width: 3rem;
  white-space: nowrap;
  padding-left: 0.5rem !important;
  padding-right: 0.25rem !important;
}
// the Favourites toggle while on : the outline button as it is, filled with its own border's colour,
// its words in white and its star in the stars' yellow
.af-favourites-on {
  --bs-btn-bg: var(--bs-btn-border-color);
  --bs-btn-color: #fff;
  --bs-btn-hover-bg: var(--bs-btn-border-color);
  --bs-btn-hover-border-color: var(--bs-btn-border-color);
  --bs-btn-hover-color: #fff;
  --bs-btn-active-bg: var(--bs-btn-border-color);
  --bs-btn-active-border-color: var(--bs-btn-border-color);
  --bs-btn-active-color: #fff;
  background-color: var(--bs-btn-border-color);
  /* the theme writes an outline button's words in its colour with !important (textColors.scss) */
  color: #fff !important;
}
.af-favourites-on .af-favourites-star {
  color: #f5b301;
}
.af-no-favourites {
  margin-top: 0.5rem;
}
// the description stays on one line : cut off with "..." (the full text is its tooltip) ; the
// widths are v-fit-columns' (directives/fitColumns.js), a spacer after the description
.af-desc-cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-left: 1rem !important;
  padding-right: 1.5rem !important; // the same room after the "..." as after the longest name
}
// the name column is as wide as the longest name (names never wrap)
.af-name-cell {
  white-space: nowrap;
  padding-right: 1.5rem !important; // room between the longest name and the description
}
.af-after-icon {
  border-left-width: 0 !important;
  padding-left: 0.5rem !important;
}
.af-list-image {
  height: 1.25em;
  width: auto;
  max-width: 3rem;
  vertical-align: -0.25em;
}

// the warning/error list renders as TEXT rather than v-html (see the template) ; these
// messages carry \r\n between the summary and the reason, which text nodes collapse
.text-prewrap {
  white-space: pre-line;
}
</style>
