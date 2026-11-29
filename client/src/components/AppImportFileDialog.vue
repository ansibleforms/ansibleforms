<script setup>
/******************************************************************/
/*                                                                */
/*  Import, a file from the computer as a new one : the one       */
/*  dialog the Designer's file sections open (Playbooks, Vars     */
/*  files, Workflows, Inventories). The file chosen, then what it */
/*  becomes : its path in the section (a playbook, a vars file,   */
/*  a workflow file) or the name of the inventory it makes,       */
/*  prefilled from the file's name and checked as it is typed.    */
/*                                                                */
/*  @props:                                                       */
/*      title: String - the dialog's title                        */
/*      icon: String - its icon, and the name field's             */
/*      accept: String - the file picker's accept (a hint)        */
/*      extensions: Array - the extensions taken (none : any)     */
/*      label: String - the name field's label                    */
/*      help: String - its help line                              */
/*      placeholder: String - its placeholder                     */
/*      suggest: Function - (fileName) the name it starts with    */
/*      problem: Function - (value) why it is refused ('' : fine) */
/*      busy: Boolean - the file is being created                 */
/*                                                                */
/*  @emits:                                                       */
/*      import: { fileName, text, value } - the file and its new  */
/*         path or name                                           */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { ref, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { fileAccepted } from '@/lib/importEntries';

const props = defineProps({
  title: { type: String, default: '' },
  icon: { type: String, default: 'file' },
  accept: { type: String, default: '' },
  extensions: { type: Array, default: () => [] },
  label: { type: String, default: '' },
  help: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  suggest: { type: Function, default: (name) => name },
  problem: { type: Function, default: () => '' },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['import', 'close']);
const { t } = useI18n();

// ─── the file chosen ──────────────────────────────────────────────────────────
// its name and its text, once read ; why it is refused ('' : fine)
const fileName = ref('');
const text = ref(null);
const fileError = ref('');
// what it becomes : its path, or the inventory's name
const value = ref('');

/**
 * Reads the file chosen : refused when the section does not take its kind or it does not read,
 * and its name starts the path (or the name) field.
 *
 * Args:
 *   event (Event): the file input's change.
 */
async function onFile(event) {
  const file = event.target.files?.[0];
  fileName.value = '';
  text.value = null;
  fileError.value = '';
  if (!file) return;
  // Step 1 : a kind the section takes
  if (!fileAccepted(file.name, props.extensions)) {
    fileError.value = t('designer.imports.notAccepted', {
      extensions: props.extensions.map((e) => `.${e}`).join(', '),
    });
    return;
  }
  // Step 2 : its text, read
  try {
    text.value = await file.text();
  } catch {
    fileError.value = t('designer.importReadFailed');
    return;
  }
  fileName.value = file.name;
  // Step 3 : the name it starts with, unless one was typed already
  if (!value.value.trim()) value.value = props.suggest(file.name) || '';
}

// ─── what it becomes ──────────────────────────────────────────────────────────
const valueProblem = computed(() => props.problem(value.value.trim()));
// a file read and a name that is fine : Import is on
const ready = computed(() => text.value !== null && !!value.value.trim() && !valueProblem.value);

/** Hands the file and its new path (or name) to the section. */
function submit() {
  if (!ready.value || props.busy) return;
  emit('import', { fileName: fileName.value, text: text.value, value: value.value.trim() });
}
</script>
<template>
  <BsModal size="md" :icon="icon" @close="emit('close')">
    <template #title>{{ title }}</template>
    <template #default>
      <!-- the file from the computer -->
      <label class="form-label fw-bold" for="af-import-file">{{ t('designer.imports.file') }}</label>
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="file-arrow-up" /></span>
        <input
          id="af-import-file"
          class="form-control"
          :class="{ 'is-invalid': fileError }"
          type="file"
          :accept="accept || undefined"
          @change="onFile"
        />
      </div>
      <div v-if="fileError" class="invalid-feedback d-block">{{ fileError }}</div>
      <div v-else class="form-text">{{ t('designer.imports.fileHelp') }}</div>
      <!-- what it becomes : its path, or the inventory's name -->
      <BsInput
        class="mt-3"
        :isFloating="false"
        v-model="value"
        :label="label"
        :placeholder="placeholder"
        :icon="icon"
        :help="help"
        :hasError="!!valueProblem"
        :errors="valueProblem ? [valueProblem] : []"
        @keyup_enter="submit()"
      />
    </template>
    <template #footer>
      <BsButton icon="file-import" :disabled="!ready || busy" @click="submit()">{{
        t('designer.imports.button')
      }}</BsButton>
    </template>
  </BsModal>
</template>
