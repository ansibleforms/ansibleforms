<script setup>
/******************************************************/
/*                                                    */
/*  Bootstrap Dropdown Split Button Component         */
/*                                                    */
/*  @props:                                           */
/*      colorClass: String - Color class              */
/*      icon: String - Main button icon               */
/*      label: String - Main button label             */
/*      actions: Array - Dropdown actions             */
/*          [{                                        */
/*            key: String - Unique key                */
/*            label: String - Action label            */
/*            icon: String - Action icon              */
/*            roleOption: String - Required role opt  */
/*            divider: Boolean - Show divider after   */
/*            hint: String - Optional muted line      */
/*                  under the label (one line)        */
/*            active: Boolean - in use, ticked        */
/*          }]                                        */
/*      labelOnly: Boolean - the main part a label :  */
/*          only the caret is clicked                 */
/*                                                    */
/*  @emit:                                            */
/*      click: Event - Main button click              */
/*      action: String - Action key clicked           */
/*                                                    */
/******************************************************/

import { computed, useTemplateRef, watch } from 'vue';
import { Dropdown } from 'bootstrap';
import { useAppStore } from '@/stores/app';
import { useI18n } from 'vue-i18n';

// INIT

const emit = defineEmits(['click', 'action']);
const store = useAppStore();
const { t } = useI18n();

// PROPS

const props = defineProps({
  colorClass: {
    type: String,
    default: 'primary',
  },
  icon: {
    type: String,
    default: '',
  },
  label: {
    type: String,
    default: 'Submit',
  },
  actions: {
    type: Array,
    default: () => [],
  },
  cssClass: {
    type: String,
    default: '',
  },
  disabled: {
    type: Boolean,
    default: false,
  },
  menuEnd: {
    type: Boolean,
    default: false,
  },
  fullWidth: {
    type: Boolean,
    default: true,
  },
  // the main part only says what is in use (a view shown) : not a button, only its caret is
  labelOnly: {
    type: Boolean,
    default: false,
  },
});

// COMPUTED

// disabled, it is grey with an outline, whatever its colour : the look of every disabled button
// (BsButton.vue), a faded blue still read as clickable
const classes = computed(() => {
  return `btn-${props.disabled ? 'outline-secondary' : props.colorClass} ${props.cssClass}`;
});

// Filter actions based on role options
const visibleActions = computed(() => {
  return props.actions.filter((action) => {
    // If no roleOption specified, always show
    if (!action.roleOption) return true;
    // Check if user has the required role option
    return store.profile.options?.[action.roleOption] || false;
  });
});

const hasVisibleActions = computed(() => visibleActions.value.length > 0);

// its menu open as it gets disabled : closed, Bootstrap leaves a disabled button's menu open. Run
// before the page is drawn, while the button can still close it
const caret = useTemplateRef('caret');
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled && caret.value) Dropdown.getInstance(caret.value)?.hide();
  },
);

// METHODS

function handleMainClick(event) {
  emit('click', event);
}

function handleActionClick(actionKey) {
  emit('action', actionKey);
}
</script>
<template>
  <div class="btn-group" :class="{ 'w-100': fullWidth }" role="group">
    <!-- Main button ; with labelOnly a label in the button's look, nothing to click -->
    <span v-if="labelOnly" class="btn flex-grow-1 af-dropdown-label" :class="classes">
      <span v-if="icon" class="me-1"><FaIcon :icon="icon" /></span>
      <span>{{ label }}</span>
    </span>
    <button v-else type="button" class="btn flex-grow-1" :class="classes" :disabled="disabled" @click="handleMainClick">
      <span v-if="icon" class="me-1"><FaIcon :icon="icon" /></span>
      <span>{{ label }}</span>
    </button>

    <!-- Dropdown toggle (only show if there are visible actions) -->
    <button
      v-if="hasVisibleActions"
      ref="caret"
      type="button"
      class="btn dropdown-toggle dropdown-toggle-split"
      :class="classes"
      :disabled="disabled"
      data-bs-toggle="dropdown"
      aria-expanded="false"
      style="flex: 0 0 auto"
    >
      <span class="visually-hidden">{{ t('common.toggleDropdown') }}</span>
    </button>

    <!-- Dropdown menu -->
    <ul v-if="hasVisibleActions" class="dropdown-menu" :class="{ 'dropdown-menu-end': menuEnd }">
      <template v-for="(action, index) in visibleActions" :key="action.key">
        <li>
          <a
            class="dropdown-item"
            :class="{ active: action.active, 'af-dropdown-item-ticked': action.active }"
            :aria-current="action.active ? 'true' : undefined"
            href="#"
            @click.prevent="handleActionClick(action.key)"
          >
            <FaIcon v-if="action.icon" :icon="action.icon" class="me-2" />
            {{ action.label }}
            <!-- the entry in use (a view shown) : ticked at its end -->
            <FaIcon v-if="action.active" icon="check" class="af-dropdown-tick" />
            <!-- an optional hint : one muted line under the label, aligned with it (an entry
                 without one renders exactly as before) -->
            <small v-if="action.hint" class="af-dropdown-hint" :class="{ 'af-dropdown-hint-icon': action.icon }">{{
              action.hint
            }}</small>
          </a>
        </li>
        <li v-if="action.divider && index < visibleActions.length - 1">
          <hr class="dropdown-divider" />
        </li>
      </template>
    </ul>
  </div>
</template>
<style scoped>
/* disabled : filled light grey, a bit lighter than a disabled field, so a wide button (a form's
   Submit) does not look like an empty box */
.btn:disabled {
  background-color: color-mix(in srgb, var(--bs-secondary-bg) 75%, var(--bs-body-bg));
}
/* the caret while its menu is open : filled with the button's colour (Bootstrap's .show), its
   caret white on it. The theme writes an outline button's colour with !important
   (textColors.scss), which left a blue caret on blue */
.dropdown-toggle-split.show {
  color: #fff !important;
}
/* the label of a labelOnly button : the button's look, no hover, nothing to click (the theme
   colours an outline button's hover with !important, textColors.scss) */
.af-dropdown-label,
.af-dropdown-label:hover {
  cursor: default;
  pointer-events: none;
  background-color: transparent !important;
  color: var(--bs-btn-color) !important;
}
/* an entry being clicked : Bootstrap fills it blue while pressed (:active), as the entry in use
   (.active) ; with a menu that ticks one (a view shown), both were blue for the moment the page
   took to change. Pressed, it keeps the hover's grey : only the one in use is blue */
.dropdown-item:active:not(.active) {
  color: var(--bs-dropdown-link-hover-color);
  background-color: var(--bs-dropdown-link-hover-bg);
}
/* the entry in use : its tick at the end of the line */
.af-dropdown-item-ticked {
  display: flex;
  align-items: center;
}
.af-dropdown-tick {
  margin-left: auto;
  padding-left: 1rem;
}
/* an action's hint : under its label, muted, on one line */
.af-dropdown-hint {
  display: block;
  color: var(--bs-secondary-color);
  white-space: nowrap;
}
/* under the label, past the icon (its fixed width and the me-2 after it) */
.af-dropdown-hint-icon {
  padding-left: 1.75em;
}
</style>
