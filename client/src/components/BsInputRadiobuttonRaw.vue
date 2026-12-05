<script setup>
/******************************************************************/
/*                                                                */
/*  Bootstrap Input Radiobutton component                          */
/*                                                                */
/*  @props:                                                       */
/*      name: String                                              */
/*      disabled: Boolean                                         */
/*      style: String                                             */
/*      cssClass: String                                          */
/*      uid: String                                               */
/*      hasError: Boolean                                         */
/*      values: Array                                             */
/*      disabledColumn: String                                    */
/*                                                                */
/******************************************************************/

import Helpers from '@/lib/Helpers';

// MODEL

const model = defineModel();

// EMITS

const emit = defineEmits(['change']);

// PROPS

defineProps({
  name: {
    type: String,
    required: true,
  },
  disabled: {
    type: Boolean,
    default: false,
  },
  style: {
    type: String,
    default: '',
  },
  cssClass: {
    type: String,
    default: '',
  },
  uid: {
    type: String,
    default: '',
  },
  hasError: {
    type: Boolean,
    default: false,
  },
  values: {
    type: Array,
    required: true,
  },
  // a column of the values : a value where it is true shows, but cannot be picked
  disabledColumn: {
    type: String,
    default: '',
  },
});

// METHODS

const handleChange = (event) => {
  emit('change', event);
};
</script>
<template>
  <BsRadiobutton
    :name="name"
    v-model="model"
    v-for="radiovalue in values"
    :inline="true"
    :value="typeof radiovalue == 'string' ? radiovalue : radiovalue.value"
    :key="typeof radiovalue == 'string' ? radiovalue : radiovalue.value"
    :label="typeof radiovalue == 'string' ? radiovalue : radiovalue.label"
    :disabled="disabled || Helpers.isOptionDisabled(radiovalue, disabledColumn)"
    :style="style"
    :cssClass="cssClass"
    :hasError="hasError"
    @change="handleChange"
  />
</template>
