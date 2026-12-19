<script setup>
import { useId } from 'vue';
/******************************************************************/
/*                                                                */
/*  The check toggle of a form's toolbar, beside verbose : the    */
/*  run is a dry run. Disabled, with why as its tooltip, where    */
/*  the form's product or template has no check mode ; one ticked */
/*  before that was known stays ticked, to be unticked by hand.   */
/*                                                                */
/*  @props:                                                       */
/*      reason: String - why there is no check mode ('' : there   */
/*              is)                                               */
/*      cssClass: String                                          */
/*  @model:                                                       */
/*      Boolean - ticked                                          */
/*                                                                */
/******************************************************************/
defineProps({
  reason: { type: String, default: '' },
  cssClass: { type: String, default: '' },
});
const model = defineModel({ type: Boolean, default: false });
// ties the label to the switch, so a click on the text ticks it too
const uid = useId();
</script>

<template>
  <span class="d-inline-block" :class="cssClass" :title="reason || undefined">
    <BsInputCheckboxRaw
      :uid="uid"
      v-model="model"
      label="check mode"
      :readonly="!!reason && !model"
      cssClass="d-inline-block mb-0"
    />
  </span>
</template>
