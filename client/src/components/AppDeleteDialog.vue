<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's question before it deletes something : a form, */
/*  a file, a folder. Its sentence names what goes, in bold.      */
/*                                                                */
/*  @props:                                                       */
/*      title: String - the dialog's title                        */
/*      keypath: String - the question's text (its {name} the     */
/*         thing deleted)                                         */
/*      name: String - the thing deleted                          */
/*      busy: Boolean - Delete greyed out (a delete under way)    */
/*                                                                */
/*  @emit:                                                        */
/*      confirm: Delete                                           */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

defineProps({
  title: { type: String, default: '' },
  keypath: { type: String, required: true },
  name: { type: String, default: '' },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['confirm', 'close']);
const { t } = useI18n();
</script>
<template>
  <BsModal size="md" icon="trash" @close="emit('close')">
    <template #title>{{ title }}</template>
    <template #default>
      <p class="mb-0 fs-6 user-select-none">
        <i18n-t :keypath="keypath" scope="global">
          <template #name
            ><strong>{{ name }}</strong></template
          >
        </i18n-t>
      </p>
    </template>
    <template #footer>
      <BsButton icon="trash" :disabled="busy" @click="emit('confirm')">{{ t('common.delete') }}</BsButton>
    </template>
  </BsModal>
</template>
