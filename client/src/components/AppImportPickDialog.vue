<script setup>
/******************************************************************/
/*                                                                */
/*  Import, its choice : the one dialog the Designer's sections   */
/*  open once a YAML file is read (the forms, the categories, the */
/*  constants, the execution environments). A checkbox for each     */
/*  entry the file gives, a mark beside one that is renamed or    */
/*  skipped, an optional dropdown of where they go, and Import.   */
/*                                                                */
/*  @props:                                                       */
/*      title: String - the dialog's title                        */
/*      help: String - the line above the entries (where they     */
/*         go, what happens to a name taken)                      */
/*      entries: Array - { label, include, disabled, badge } :    */
/*         include is their checkbox (changed in place)           */
/*      targets: Array - { value, label } : where they go ; none  */
/*         : no dropdown                                          */
/*      target: String - the one chosen (v-model:target)          */
/*      targetLabel: String - the dropdown's label                */
/*      targetIcon: String - its icon                             */
/*      skipped: String - what the file had that is not offered   */
/*         ('' : nothing)                                         */
/*      busy: Boolean - the import is under way                   */
/*                                                                */
/*  @emits:                                                       */
/*      update:target: String - another place chosen              */
/*      import: the entries checked are to be imported            */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps({
  title: { type: String, default: '' },
  help: { type: String, default: '' },
  entries: { type: Array, default: () => [] },
  targets: { type: Array, default: () => [] },
  target: { type: String, default: '' },
  targetLabel: { type: String, default: '' },
  targetIcon: { type: String, default: 'file' },
  skipped: { type: String, default: '' },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['update:target', 'import', 'close']);
const { t } = useI18n();

// ─── the choice ───────────────────────────────────────────────────────────────
// the place chosen, through v-model:target
const picked = computed({
  get: () => props.target,
  set: (v) => emit('update:target', v),
});
// at least one entry checked : Import is on
/**
 * Checks or unchecks an entry : its include, which the section reads on Import.
 *
 * Args:
 *   entry (object): the entry.
 *   on (boolean): checked.
 */
function check(entry, on) {
  entry.include = on;
}
const anyChecked = computed(() => props.entries.some((e) => e.include && !e.disabled));
</script>
<template>
  <BsModal size="lg" icon="file-import" @close="emit('close')">
    <template #title>{{ title }}</template>
    <template #default>
      <p v-if="help" class="text-muted small mb-3">{{ help }}</p>
      <!-- where the entries go : a file, a repository -->
      <BsInput
        v-if="targets.length"
        :isFloating="false"
        type="select"
        :icon="targetIcon"
        v-model="picked"
        :values="targets"
        name="importTarget"
        :label="targetLabel"
        class="mb-3"
      />
      <div class="d-flex flex-column gap-2">
        <div v-for="(entry, i) in entries" :key="'imp-' + i" class="form-check">
          <input
            class="form-check-input"
            type="checkbox"
            :checked="entry.include"
            :disabled="entry.disabled"
            :id="'imp-chk-' + i"
            @change="check(entry, $event.target.checked)"
          />
          <label
            class="form-check-label d-flex align-items-center gap-2"
            :for="'imp-chk-' + i"
            :role="entry.disabled ? undefined : 'button'"
          >
            <span>{{ entry.label }}</span>
            <!-- a name renamed or skipped : said beside it, the entry that holds it never touched -->
            <span v-if="entry.badge" class="badge bg-warning-subtle text-warning-emphasis">{{ entry.badge }}</span>
          </label>
        </div>
      </div>
      <p v-if="skipped" class="text-muted small mt-3 mb-0">{{ skipped }}</p>
    </template>
    <template #footer>
      <BsButton icon="file-import" :disabled="busy || !anyChecked" @click="emit('import')">{{
        t('designer.import')
      }}</BsButton>
    </template>
  </BsModal>
</template>
