<script setup>
/******************************************************************/
/*                                                                */
/*  The fields of a custom credential, as its credential type     */
/*  asks them (the Designer's Credential types) : the New         */
/*  credential dialog (config/settings.js), the credential's page */
/*  (pages/admin/credential.vue) and the type's own Preview tab.  */
/*  A stored secret is never shown : left empty it stays, typed   */
/*  it is replaced.                                               */
/*                                                                */
/*  @props:                                                       */
/*    typeName  the credential type, read from the server         */
/*    type      its definition, instead (the Preview tab)         */
/*    inputs    the plain values, by the fields' ids              */
/*    secrets   the secret values typed, by the fields' ids       */
/*    stored    the ids of the secrets the credential has         */
/*    disabled  nothing changes                                   */
/*    shown     which fields a search keeps : (field) => boolean  */
/*                                                                */
/*  @emit:                                                        */
/*    update:inputs, update:secrets   the values                  */
/*    fields    the type's fields, once read                      */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import axios from 'axios';
import { useI18n } from 'vue-i18n';
import { inputTypeOf, inputValueOf } from '@/lib/credentialTypeEdit';

const { t } = useI18n();
const props = defineProps({
  typeName: { type: String, default: '' },
  type: { type: Object, default: null },
  inputs: { type: Object, default: () => ({}) },
  secrets: { type: Object, default: () => ({}) },
  stored: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  shown: { type: Function, default: () => true },
});
const emit = defineEmits(['update:inputs', 'update:secrets', 'fields']);

// the type as the server gives it, and why it could not be read
const read = ref(null);
const error = ref('');
const fields = computed(() => (props.type || read.value)?.inputs?.fields || []);
const required = computed(() => (props.type || read.value)?.inputs?.required || []);

/**
 * Reads the credential type : its fields then show.
 *
 * Args:
 *   name (string): its name ; '' : none.
 */
async function load(name) {
  read.value = null;
  error.value = '';
  if (!name || props.type) return;
  try {
    const res = await axios.get(`/api/v2/credential-types/${encodeURIComponent(name)}`);
    // another one chosen meanwhile : this answer is not its
    if (props.typeName !== name) return;
    if (res.data?.error) error.value = res.data.error;
    else read.value = res.data?.type || null;
  } catch (e) {
    if (props.typeName === name) error.value = e?.response?.data?.message || e?.response?.data?.error || e.message;
  }
}
watch(() => props.typeName, load, { immediate: true });
watch(fields, (list) => emit('fields', list), { immediate: true });

const valueOf = (f) => inputValueOf(f, props.inputs, props.secrets);

/**
 * Sets a field's value, the others kept : a secret with the secrets.
 *
 * Args:
 *   f (object): the field.
 *   value (string|boolean): its value.
 */
function set(f, value) {
  if (f.secret) emit('update:secrets', { ...props.secrets, [f.id]: value });
  else emit('update:inputs', { ...props.inputs, [f.id]: value });
}

// a secret the credential has : left empty, it stays
const isStored = (f) => !!f.secret && props.stored.includes(f.id);

/**
 * What a field's help says : the type's own words, then that a stored secret stays when left empty.
 *
 * Args:
 *   f (object): the field.
 *
 * Returns:
 *   string: the help.
 */
const helpOf = (f) => f.help_text || (isStored(f) ? t('settings.credentials.customSecretKeep') : '');

/**
 * A dropdown's choices : an empty one first for a field that needs none.
 *
 * Args:
 *   f (object): the field.
 *
 * Returns:
 *   object[]: [{ value, label }].
 */
const choicesOf = (f) =>
  [...(required.value.includes(f.id) || f.default ? [] : ['']), ...f.choices].map((c) => ({ value: c, label: c }));
</script>

<template>
  <div>
    <div v-if="error" class="alert alert-warning py-2">{{ error }}</div>
    <template v-for="f in fields" :key="f.id">
      <div v-if="f.type === 'boolean'" v-show="shown(f)" class="mb-3">
        <BsSwitch
          :modelValue="valueOf(f)"
          :label="f.label || f.id"
          :disabled="disabled"
          @update:modelValue="(v) => set(f, v)"
        />
        <div v-if="f.help_text" class="form-text mt-1">{{ f.help_text }}</div>
      </div>
      <BsInput
        v-else
        v-show="shown(f)"
        class="af-credential-field"
        :modelValue="valueOf(f)"
        :type="inputTypeOf(f)"
        :icon="f.secret ? 'lock' : f.choices ? 'list' : 'font'"
        :values="f.choices ? choicesOf(f) : undefined"
        valueKey="value"
        labelKey="label"
        :placeholder="isStored(f) ? '**********' : ''"
        :isFloating="false"
        :disabled="disabled"
        :required="required.includes(f.id) && !isStored(f)"
        :help="helpOf(f)"
        :label="f.label || f.id"
        @update:modelValue="(v) => set(f, v)"
      />
    </template>
  </div>
</template>

<style scoped>
/* the wide fields' width of the settings pages, as the credential's own */
.af-credential-field :deep(.input-group) {
  max-width: 40rem;
}
</style>
