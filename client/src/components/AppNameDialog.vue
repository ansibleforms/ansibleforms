<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's dialog that asks a name (or a path) before it  */
/*  makes something : a file, a folder, an inventory. Its label   */
/*  above the field, its help under it ; a problem with what is   */
/*  typed shown as it is typed, in the help's place.              */
/*                                                                */
/*  @props:                                                       */
/*      modelValue: String - the name typed (v-model)             */
/*      title: String - the dialog's title                        */
/*      icon: String - the dialog's icon                          */
/*      inputIcon: String - the field's icon (the dialog's when   */
/*         none)                                                  */
/*      label: String - the field's label                         */
/*      placeholder: String - the field's placeholder             */
/*      help: String - the line under the field                   */
/*      problem: String - what is wrong with the name typed ('' : */
/*         nothing)                                               */
/*      buttonIcon: String - the Create button's icon             */
/*      buttonText: String - the Create button's text             */
/*      disabled: Boolean - the Create button greyed out          */
/*                                                                */
/*  @emit:                                                        */
/*      create: Create, or Enter in the field                     */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
defineProps({
  title: { type: String, default: '' },
  icon: { type: String, default: 'plus' },
  inputIcon: { type: String, default: '' },
  label: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  help: { type: String, default: '' },
  problem: { type: String, default: '' },
  buttonIcon: { type: String, default: 'plus' },
  buttonText: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});
const name = defineModel({ type: String, default: '' });
const emit = defineEmits(['create', 'close']);
</script>
<template>
  <BsModal size="md" :icon="icon" @close="emit('close')">
    <template #title>{{ title }}</template>
    <template #default>
      <!-- the label above a field of the usual height, as the designer's other dialogs -->
      <BsInput
        :isFloating="false"
        v-model="name"
        :label="label"
        :placeholder="placeholder"
        :icon="inputIcon || icon"
        :help="help"
        :hasError="!!problem"
        :errors="problem ? [problem] : []"
        @keyup_enter="emit('create')"
      />
      <!-- a field more, under the name (the repository of a new forms file) -->
      <slot />
    </template>
    <template #footer>
      <BsButton :icon="buttonIcon" :disabled="disabled" @click="emit('create')">{{ buttonText }}</BsButton>
    </template>
  </BsModal>
</template>
