<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's Add constant dialog : a constant, at the top   */
/*  or under another one, added to the constants' YAML. Opened    */
/*  from the Constants section and from a form's Insert constant. */
/*                                                                */
/*  @emit:                                                        */
/*      close: the dialog is done (added, or closed)              */
/*                                                                */
/******************************************************************/
import { ref, computed, inject } from 'vue';
import YAML from 'yaml';
import { toast } from 'vue-sonner';
import { coerceConstantValue, constantValueError } from '@/config/constants';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
// what the designer gives its sections (pages/designer.vue, useDesignerConfig)
const { constants, parseConstantsYaml } = inject('designer');

const emit = defineEmits(['close']);

const newConstKey = ref('');
const newConstValue = ref('');
const newConstParent = ref('');

// The parent picker must NOT identify a constant by a dotted path : a key can
// itself contain a dot ('app.url'), and splitting that path apart invents a
// nested map instead of finding the parent the user picked. Each option
// therefore holds a direct reference to the map that owns it (the same row
// reference approach the settings constants page uses), and the select only
// carries its index. Both are captured when the modal opens, so the reference
// and the object the apply writes into are the same tree.
const addConstRoot = ref(null);
const addConstParents = ref([]);

function collectConstantParents(obj, prefix, result) {
  for (const [k, v] of Object.entries(obj)) {
    const label = prefix ? `${prefix}.${k}` : k;
    result.push({ label, owner: obj, key: k });
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      collectConstantParents(v, label, result);
    }
  }
  return result;
}

const hasAnyConstants = computed(() => {
  const obj = parseConstantsYaml();
  return obj && Object.keys(obj).length > 0;
});

/**
 * Starts the dialog empty, at the top level, with the constants as they are now : the parents it
 * offers, and the tree the new one is added to.
 */
function startAddConstant() {
  newConstKey.value = '';
  newConstValue.value = '';
  newConstParent.value = '';
  const obj = parseConstantsYaml();
  addConstRoot.value = obj;
  addConstParents.value = obj ? collectConstantParents(obj, '', []) : [];
}

function doAddConstant() {
  const key = newConstKey.value.trim();
  if (!key) {
    toast.warning(t('designer.constantKeyRequired'));
    return;
  }
  const root = addConstRoot.value;
  if (!root) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  // a list or a map that cannot be parsed would be stored as its own yaml source
  // text, so `$(KEY)` would hand a form a string that merely looks like a list
  const valueError = constantValueError(newConstValue.value);
  if (valueError) {
    toast.warning(t('designer.constantValueInvalid', { key, error: valueError }));
    return;
  }

  const value = coerceConstantValue(newConstValue.value);
  const parent = newConstParent.value === '' ? null : addConstParents.value[Number(newConstParent.value)];
  if (newConstParent.value !== '' && !parent) {
    toast.error(t('designer.badYamlUpdate'));
    return;
  }

  let target = root;
  let dropped = '';
  if (parent) {
    const existing = parent.owner[parent.key];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      // a constant holds either a value or subkeys : the parent becomes a map, so
      // tell the user its value goes away instead of dropping it silently
      if (existing !== undefined && existing !== null) dropped = parent.label;
      target = {};
      parent.owner[parent.key] = target;
    } else {
      target = existing;
    }
  }
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    toast.warning(t('designer.constantExists'));
    return;
  }
  target[key] = value;

  constants.value = YAML.stringify(root);
  if (dropped) toast.warning(t('designer.constantParentValueDropped', { key: dropped }));
  emit('close');
}

// the constants read as they are when the dialog opens
startAddConstant();
</script>
<template>
  <!-- Modal - add constant -->
  <BsModal @close="emit('close')" icon="sliders">
    <template #title> {{ t('designer.addConstant') }} </template>
    <template #default>
      <div class="mb-3">
        <label class="form-label fw-bold">{{ t('designer.parentConstant') }}</label>
        <div class="input-group">
          <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="sitemap" /></span>
          <select class="form-select" v-model="newConstParent" :disabled="!hasAnyConstants">
            <option value="">{{ t('designer.topLevel') }}</option>
            <option v-for="(p, idx) in addConstParents" :key="'constparent-' + idx" :value="String(idx)">
              {{ p.label }}
            </option>
          </select>
        </div>
      </div>
      <BsInput
        :isFloating="false"
        v-model="newConstKey"
        :label="t('settings.settingsPage.key')"
        icon="tag"
        placeholder="CONSTANT_NAME"
        class="mb-3"
      />
      <BsInput
        :isFloating="false"
        type="textarea"
        :rows="3"
        v-model="newConstValue"
        :label="t('settings.settingsPage.value')"
        icon="pen"
        :placeholder="t('settings.settingsPage.constantValuePlaceholder')"
      />
    </template>
    <template #footer>
      <BsButton icon="plus" @click="doAddConstant()">{{ t('designer.addConstant') }}</BsButton>
    </template>
  </BsModal>
</template>
