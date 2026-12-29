<script setup>
/******************************************************************/
/*                                                                */
/*  A dropdown whose options are ticked, All first : a setting    */
/*  that is a list of names (lib/pickList.js). It says All, None  */
/*  or the names picked ; nothing is written but the value, a     */
/*  text, so it saves as any field.                               */
/*                                                                */
/*  @props:                                                       */
/*      options: Array - the names offered                        */
/*      label: String - its bold title                            */
/*      help: String - the line under it                          */
/*      icon: String - the icon on its left                       */
/*      disabled: Boolean - shown, but not to change              */
/*  @model: the value ('' : all, none, or the names with commas)  */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { pickedOf, valueOfPicked } from '@/lib/pickList';

const props = defineProps({
  options: { type: Array, required: true },
  label: { type: String, default: '' },
  help: { type: String, default: '' },
  icon: { type: String, default: 'list-check' },
  disabled: { type: Boolean, default: false },
});
const model = defineModel({ type: String, default: '' });

const { t } = useI18n();

const picked = computed(() => pickedOf(model.value, props.options));
const all = computed(() => props.options.every((o) => picked.value.includes(o)));
// one written by hand is offered too, so it can be unticked
const offered = computed(() => [...new Set([...props.options, ...picked.value])]);
const text = computed(() => {
  if (all.value) return t('settings.settingsPage.pickAll');
  return picked.value.join(', ') || t('settings.settingsPage.pickNone');
});

/**
 * Ticks or unticks a name.
 *
 * Args:
 *   name (string): the name.
 *   on (boolean): ticked.
 */
function pick(name, on) {
  const next = offered.value.filter((o) => (o === name ? on : picked.value.includes(o)));
  model.value = valueOfPicked(next, props.options);
}
</script>
<template>
  <div>
    <label class="form-label fw-bold">{{ label }}</label>
    <div class="input-group">
      <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" :icon="icon" /></span>
      <!-- rounded at its right : its menu comes after it in the group, which Bootstrap takes for a field
           after it and squares its corners off -->
      <button
        class="form-select text-start text-truncate rounded-end"
        type="button"
        data-bs-toggle="dropdown"
        data-bs-auto-close="outside"
        aria-expanded="false"
        :aria-label="label"
        :title="text"
        :disabled="disabled"
      >
        {{ text }}
      </button>
      <ul class="dropdown-menu w-100">
        <li>
          <label class="dropdown-item d-flex align-items-center gap-2">
            <input
              type="checkbox"
              class="form-check-input mt-0"
              :checked="all"
              :indeterminate="!all && picked.length > 0"
              @change="model = $event.target.checked ? '' : 'none'"
            />
            {{ t('settings.settingsPage.pickAll') }}
          </label>
        </li>
        <li><hr class="dropdown-divider my-1" /></li>
        <li v-for="name in offered" :key="name">
          <label class="dropdown-item d-flex align-items-center gap-2">
            <input
              type="checkbox"
              class="form-check-input mt-0"
              :checked="picked.includes(name)"
              @change="pick(name, $event.target.checked)"
            />
            {{ name }}
          </label>
        </li>
      </ul>
    </div>
    <div v-if="help" class="form-text">{{ help }}</div>
  </div>
</template>
<style scoped>
/* the button looks like the dropdowns beside it, greyed out as they are */
.form-select:disabled {
  opacity: 1;
}
.dropdown-item {
  cursor: pointer;
}
</style>
