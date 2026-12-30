<script setup>
/******************************************************************/
/*                                                                */
/*  A dropdown whose options are ticked, All first : a setting    */
/*  that is a list of names (lib/pickList.js). It says All, None  */
/*  or the names picked ; nothing is written but the value, a     */
/*  text, so it saves as any field. With own, the names are one's */
/*  own : no ticks, each has its X at its right and others can be */
/*  typed and added ; one typed and not added is added when the   */
/*  field is left or its menu closes, Escape drops it.            */
/*                                                                */
/*  @props:                                                       */
/*      options: Array - the names offered                        */
/*      label: String - its bold title                            */
/*      help: String - the line under it                          */
/*      icon: String - the icon on its left                       */
/*      disabled: Boolean - shown, but not to change              */
/*      own: String - what the value of one's own names is :      */
/*           pattern, a regular expression whose alternatives     */
/*           they are (password|secret), the last one staying (an */
/*           empty one is the default again) ; words, as pattern, */
/*           each matching as a word of its own ; list, the names */
/*           with commas between ; paths, paths with colons       */
/*      empty: String - what a list with none is : all, none      */
/*      none: Array - the values that mean none (0), the first    */
/*           the one written                                      */
/*  @model: the value ('' : all, none, or the names with commas)  */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ownList, pickedOf, valueOfPicked } from '@/lib/pickList';
import { usePendingText } from '@/composables/usePendingText';

const props = defineProps({
  options: { type: Array, required: true },
  label: { type: String, default: '' },
  help: { type: String, default: '' },
  icon: { type: String, default: 'list-check' },
  disabled: { type: Boolean, default: false },
  own: { type: String, default: '' },
  empty: { type: String, default: 'none' },
  none: { type: Array, default: () => [] },
});
const model = defineModel({ type: String, default: '' });

const { t } = useI18n();

// a list of one's own : how it is read and written
const list = computed(() => (props.own ? ownList(props.own, props.none) : null));
const picked = computed(() => (list.value ? list.value.read(model.value) : pickedOf(model.value, props.options)));
const all = computed(() => !props.own && props.options.every((o) => picked.value.includes(o)));
// one written by hand is offered too, so it can be unticked
const offered = computed(() => [...new Set([...props.options, ...picked.value])]);
// a name as it is shown, without what its pattern adds
const shown = (name) => (list.value ? list.value.shown(name) : name);
const text = computed(() => {
  if (all.value) return t('settings.settingsPage.pickAll');
  if (props.own && !picked.value.length && props.empty === 'all') return t('settings.settingsPage.pickAll');
  return picked.value.map(shown).join(', ') || t('settings.settingsPage.pickNone');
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

// ─── a name of one's own ──────────────────────────────────────────────────────
const typed = ref('');

/**
 * Adds what was typed, ticked.
 */
function add() {
  const text = typed.value.trim();
  if (!text) return;
  model.value = list.value.write([...new Set([...picked.value, ...list.value.typed(text)])]);
  typed.value = '';
}

// typed and not added : added when the field is left, dropped with Escape
const root = ref(null);
usePendingText(root, typed, add);

/**
 * Removes a name.
 *
 * Args:
 *   name (string): the name.
 */
function remove(name) {
  model.value = list.value.write(picked.value.filter((o) => o !== name));
}
</script>
<template>
  <div ref="root">
    <label class="form-label fw-bold">{{ label }}</label>
    <div class="input-group">
      <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" :icon="icon" /></span>
      <!-- rounded at its right : its menu comes after it in the group, which Bootstrap takes for a field
           after it and squares its corners off. The menu under the whole field, its icon included -->
      <button
        class="form-select text-start text-truncate rounded-end"
        type="button"
        data-bs-toggle="dropdown"
        data-bs-reference="parent"
        data-bs-auto-close="outside"
        aria-expanded="false"
        :aria-label="label"
        :title="text"
        :disabled="disabled"
      >
        {{ text }}
      </button>
      <ul class="dropdown-menu w-100">
        <template v-if="!own">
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
        </template>
        <!-- the names, each with its X, then one's own and its button on its own line under it -->
        <template v-else>
          <li v-for="name in picked" :key="name" class="px-3 py-1 d-flex align-items-center gap-2">
            <span class="flex-grow-1 text-truncate" :title="shown(name)">{{ shown(name) }}</span>
            <button
              type="button"
              class="btn btn-link p-0 text-danger"
              :title="t('common.remove')"
              :aria-label="`${t('common.remove')} ${shown(name)}`"
              :disabled="list.keepsOne && picked.length === 1"
              @click="remove(name)"
            >
              <FaIcon icon="times" />
            </button>
          </li>
          <li v-if="picked.length"><hr class="dropdown-divider my-1" /></li>
          <li class="px-3 py-1">
            <input
              v-model="typed"
              type="text"
              class="form-control"
              :placeholder="t('settings.settingsPage.pickOther')"
              :aria-label="t('settings.settingsPage.pickOther')"
              @keydown.enter.prevent="add"
            />
            <BsButton icon="plus" cssClass="mt-2" :disabled="!typed.trim()" @click="add">
              {{ t('settings.settingsPage.pickAdd') }}
            </BsButton>
          </li>
        </template>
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
