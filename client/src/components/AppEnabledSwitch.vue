<script setup>
/******************************************************************/
/*                                                                */
/*  A record's Enabled, at the end of its page's Details : its    */
/*  title above, the switch with On or Off beside it, its help    */
/*  under it (what turning it off does), as a runner's page and   */
/*  the toggles of AppAdminSingle (togglesLast). Written by Save, */
/*  as the other fields of the page, never at once.               */
/*                                                                */
/*  @model: Boolean - on or off                                   */
/*                                                                */
/*  @props:                                                       */
/*      id: String - the switch's id, its title points at it      */
/*      help: String - what turning it off does, one line         */
/*      disabled: Boolean - shown, not changed (a seeded record,  */
/*          a user who may not change it)                         */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

// ------------------------------------------------------------------
// MODEL & PROPS
// ------------------------------------------------------------------

const model = defineModel({ type: Boolean, default: true });

defineProps({
  id: { type: String, default: 'af-record-enabled' },
  help: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});

const { t } = useI18n();
</script>

<template>
  <div class="mb-3">
    <label class="form-label fw-bold d-block" :for="id">{{ t('settings.common.enabled') }}</label>
    <BsSwitch :id="id" v-model="model" :disabled="disabled" class="mb-0" />
    <div v-if="help" class="form-text">{{ help }}</div>
  </div>
</template>
