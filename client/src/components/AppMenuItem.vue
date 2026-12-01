<script setup>
/******************************************************************/
/*                                                                */
/*  App Menu Item for categories                                  */
/*                                                                */
/*  @props:                                                       */
/*      currentPath: String                                       */
/*      parent: String                                            */
/*      menu: Object                                              */
/*      forms: Array                                              */
/*      roles: Array                                              */
/*      marked: Array - more categories highlighted, as paths     */
/*                                                                */
/******************************************************************/

import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { formsPath } from '@/lib/formsPath';

// INIT

const emit = defineEmits(['click']);
const router = useRouter();

// PROPS

const props = defineProps({
  currentPath: { type: String, default: '' },
  parent: { type: String, default: '' },
  menu: { type: Object },
  forms: { type: Array },
  roles: { type: Array },
  // the designer's preview : a click on a sub category is handed up (it highlights it there),
  // never a navigation to the Forms page
  preview: { type: Boolean, default: false },
  // a form's page : the form's categories, each highlighted and opened to, next to currentPath
  marked: { type: Array, default: () => [] },
});

// COMPUTED

const path = computed(() => {
  return props.parent ? props.parent + '/' + props.menu.name : props.menu.name;
});

// whether the category of path parts `y` is `current` or one of its parents
function leadsTo(current, y) {
  var x = current.split('/');
  for (let i = 0; i < x.length; i++) {
    if (i < y.length) {
      if (x[i] != y[i]) return false;
    } else {
      return true;
    }
  }
  return true;
}

const isActive = computed(() => {
  var y = path.value.split('/');
  return leadsTo(props.currentPath, y) || props.marked.some((m) => leadsTo(m, y));
});

const isSelected = computed(() => {
  return props.currentPath == path.value;
});

const isHighLighted = computed(() => {
  return isSelected.value || props.marked.includes(path.value);
});

// METHODS

function goto(path) {
  router.replace(formsPath(path)).catch((_e) => {});
}

function filterAllowedForms(category) {
  return filterForms(category);
}

function filterForms(category) {
  if (!category) {
    return props.forms;
  } else {
    return props.forms.filter((item) => {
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

function countFormsByCategory(category) {
  return filterAllowedForms(category).length;
}

// a category is listed when it holds a form the user may see ; in the designer's preview, every
// category, an empty one with 0 on its badge, so a new one shows while it is designed
const isListed = (category) => props.preview || countFormsByCategory(category) > 0;
// a category opens to show its sub categories : only the listed ones count when deciding
// whether to show the open/close chevron
const hasChildren = computed(() => (props.menu?.items || []).some((item) => isListed(path.value + '/' + item.name)));

// a click on the selected category, while it is open, folds its sub categories away (it
// stays selected) ; the next click opens them again. Selecting another category resets it.
const folded = ref(false);
const isOpen = computed(() => isActive.value && !folded.value);
function onClick() {
  if (hasChildren.value && isSelected.value) {
    folded.value = !folded.value;
    return;
  }
  folded.value = false;
  emit('click', path.value);
}
</script>
<template>
  <li role="button" v-if="isListed(path)">
    <div
      class="d-flex justify-content-between align-items-center menu-item p-2 my-1"
      :class="{ active: isHighLighted }"
      @click="onClick()"
    >
      <span class="me-3">
        <span class="me-2">
          <FaIcon :icon="menu.icon" :fixedwidth="true"></FaIcon>
        </span>
        {{ menu.name }}
        <FaIcon v-if="hasChildren" :icon="isOpen ? 'chevron-up' : 'chevron-down'" class="ms-2 af-chevron"></FaIcon
      ></span>
      <AppMenuBadge :count="countFormsByCategory(path)" :active="isHighLighted" />
    </div>
    <Transition name="slidedown">
      <ul
        class="list-unstyled border-start border-1 border-secondary"
        v-if="isOpen && menu && menu.items && menu.items.length > 0"
      >
        <AppMenuItem
          @click="(sub) => (preview ? emit('click', sub) : goto(path + '/' + item.name))"
          :preview="preview"
          v-for="item in menu.items"
          :key="path + '/' + item.name"
          :currentPath="currentPath"
          :parent="path"
          :menu="item"
          :forms="forms"
          :roles="roles"
          :marked="marked"
        />
      </ul>
    </Transition>
  </li>
</template>
<style scoped lang="scss">
ul {
  padding-left: 1rem;
  margin-left: 1rem;
  li {
    div.active {
      background-color: var(--af-bg-active) !important;
      color: var(--af-text-active) !important;
    }
  }
}

.af-chevron {
  font-size: 0.7em;
  opacity: 0.6;
}

.slidedown-enter-active,
.slidedown-leave-active {
  transition: max-height 0.5s ease-in-out;
}

.slidedown-enter-to,
.slidedown-leave-from {
  overflow: hidden;
  max-height: 1000px;
}

.slidedown-enter-from,
.slidedown-leave-to {
  overflow: hidden;
  max-height: 0;
}
</style>
