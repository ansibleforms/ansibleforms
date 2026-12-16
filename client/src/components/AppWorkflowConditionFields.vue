<script setup>
/******************************************************************/
/*                                                                */
/*  A conditional link's condition (Ascender's condition_nodes),  */
/*  as the workflow editor asks it wherever a link is made or     */
/*  changed : the new node wizard, a link to an existing node,    */
/*  the link's own dialog. The parent's outcome it waits for (its */
/*  trigger), the artifact the parent passed on with set_stats,   */
/*  equal or not, and the value it is compared with.              */
/*                                                                */
/*  @props:                                                       */
/*      condition: Object - { trigger, artifact_key, operator,    */
/*         expected_value }                                       */
/*      readOnly: Boolean - shown, not editable                   */
/*      live: Boolean - a text says each change as it is typed (a */
/*         draft, whose button waits for its key) ; else once it  */
/*         is left, as the editor's other fields                  */
/*  @emits:                                                       */
/*      set: (key, value) - a field changed                       */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { LINK_KINDS, CONDITION_OPERATORS } from '@/config/workflowFile';

const props = defineProps({
  condition: { type: Object, required: true },
  readOnly: { type: Boolean, default: false },
  live: { type: Boolean, default: false },
});
const emit = defineEmits(['set']);
const { t } = useI18n();

/**
 * A text field changed : said as it is typed (live), or once it is left.
 *
 * Args:
 *   key (string): 'artifact_key' or 'expected_value'.
 *   value (string): its value.
 *   typing (boolean): true on an input event, false on a change one.
 */
function setText(key, value, typing) {
  if (typing === props.live) emit('set', key, value);
}
</script>
<template>
  <div class="row g-3">
    <!-- the parent's outcome it waits for, and how the artifact is compared -->
    <div class="col-6">
      <label class="form-label fw-bold">{{ t('workflowEditor.trigger') }}</label>
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="bolt" /></span>
        <select
          class="form-select"
          :value="condition.trigger"
          :disabled="readOnly"
          @change="emit('set', 'trigger', $event.target.value)"
        >
          <option v-for="kind in LINK_KINDS" :key="kind" :value="kind">{{ t(`workflowEditor.kinds.${kind}`) }}</option>
        </select>
      </div>
    </div>
    <div class="col-6">
      <label class="form-label fw-bold">{{ t('workflowEditor.operator') }}</label>
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="equals" /></span>
        <select
          class="form-select"
          :value="condition.operator"
          :disabled="readOnly"
          @change="emit('set', 'operator', $event.target.value)"
        >
          <option v-for="op in CONDITION_OPERATORS" :key="op" :value="op">
            {{ t(`workflowEditor.operators.${op}`) }}
          </option>
        </select>
      </div>
    </div>
    <!-- the artifact the parent passed on, and the value it must (not) be -->
    <div class="col-12">
      <label class="form-label fw-bold">{{ t('workflowEditor.artifactKey') }}</label>
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="key" /></span>
        <input
          class="form-control"
          :class="{ 'is-invalid': !condition.artifact_key }"
          :value="condition.artifact_key"
          :disabled="readOnly"
          spellcheck="false"
          @input="setText('artifact_key', $event.target.value.trim(), true)"
          @change="setText('artifact_key', $event.target.value.trim(), false)"
        />
      </div>
      <div class="form-text">{{ t('workflowEditor.artifactKeyHint') }}</div>
    </div>
    <div class="col-12">
      <label class="form-label fw-bold">{{ t('workflowEditor.expectedValue') }}</label>
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="font" /></span>
        <input
          class="form-control"
          :value="condition.expected_value"
          :disabled="readOnly"
          spellcheck="false"
          @input="setText('expected_value', $event.target.value, true)"
          @change="setText('expected_value', $event.target.value, false)"
        />
      </div>
      <div class="form-text">{{ t('workflowEditor.expectedValueHint') }}</div>
    </div>
  </div>
</template>
