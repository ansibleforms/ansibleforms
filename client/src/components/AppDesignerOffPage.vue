<script setup>
import { askStart } from '@/lib/designerHeld';
/******************************************************************/
/*                                                                */
/*  AppDesignerOffPage : the designer's page while it is off,     */
/*  all of it at once - its title, its description, the search    */
/*  (disabled), the switch (off, as the page draws it) and its    */
/*  message (AppDesignerOff) in the card. The app's start-up      */
/*  screen shows it and the designer page too while it reads who  */
/*  the user is, so nothing pops in after : the page reads the    */
/*  lock, and stays as it is when the designer is off (most of    */
/*  the time).                                                    */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
  <AppSettings :title="t('nav.designer')" icon="pen-to-square" :description="t('designer.offDescription')">
    <template #headerActions>
      <BsSearch model-value="" disabled />
      <div class="form-check form-switch d-inline-flex align-items-center ms-3 mb-0">
        <!-- as the page's own switch draws it (not greyed) ; a click is kept, and the page starts the
             designer once it has read the lock (lib/designerHeld.js) -->
        <input class="form-check-input" type="checkbox" :checked="false" role="button" @click.prevent="askStart()" />
        <label class="form-check-label" style="margin-left: 0.75rem" role="button" @click="askStart()">
          <font-awesome-icon icon="unlock" size="sm" class="me-1" />{{ t('designer.startDesigner') }}
        </label>
      </div>
    </template>
    <template #default>
      <AppDesignerOff />
    </template>
  </AppSettings>
</template>
