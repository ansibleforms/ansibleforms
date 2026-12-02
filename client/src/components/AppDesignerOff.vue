<script setup>
/******************************************************************/
/*                                                                */
/*  AppDesignerOff : the designer's card while it is off - its    */
/*  open lock, "Designer is not active" and how to start it. The  */
/*  designer page shows it, and the app's start-up screen too     */
/*  (AppPageSkeleton), from the first frame : the designer is off */
/*  most of the time, so its message is there at once and only   */
/*  gives way when the designer turns out started or in use.      */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
  <!-- as tall as the card's body, its message in the middle, wherever it is shown : the designer
       page makes the body a column (designer-page), the start-up screen does not -->
  <div class="af-designer-off d-flex flex-column align-items-center justify-content-center py-5 text-muted">
    <FaIcon icon="unlock" style="font-size: 2.5rem; opacity: 0.3" class="mb-3" />
    <p class="mb-3 fw-semibold" style="font-size: 1.2rem">{{ t('designer.notLocked') }}</p>
    <p class="fs-6 mb-0">{{ t('designer.notLockedHint') }}</p>
  </div>
</template>

<style scoped>
.af-designer-off {
  flex: 1 1 auto;
  height: 100%;
}
</style>
