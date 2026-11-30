<script setup>
/******************************************************************/
/*                                                                */
/*  AppOutputSection : a section of a job's output panel - its    */
/*  extravars, its artifacts, its hosts and tasks - with the      */
/*  title row (icon, title, a count when it has one), its         */
/*  own buttons, Full screen and a close. Full screen, it sits    */
/*  over the whole window as the workflow graph does.             */
/*                                                                */
/*  @props:                                                       */
/*      title: String - what it is                                */
/*      icon: String - its icon                                   */
/*      count: String - its count beside the title (optional)     */
/*  @slots:                                                       */
/*      tools: its own buttons, before Full screen                */
/*      default: its body, an .af-data-body of the caller's       */
/*  @emits:                                                       */
/*      close                                                     */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { useFullscreen } from '@/composables/useFullscreen';

defineOptions({ inheritAttrs: false });
defineProps({
  title: { type: String, default: '' },
  icon: { type: String, default: 'eye' },
  count: { type: String, default: '' },
});
const emit = defineEmits(['close']);
const { t } = useI18n();
const { fullscreen, toggle } = useFullscreen();
</script>

<template>
  <Teleport to="body" :disabled="!fullscreen">
    <div v-if="fullscreen" class="af-section-backdrop" @click="fullscreen = false" />
    <div
      v-bind="$attrs"
      class="af-output-data"
      :class="{ 'af-section-fullscreen': fullscreen }"
      :role="fullscreen ? 'dialog' : null"
      @click.stop
    >
      <div class="af-data-head">
        <span class="af-data-title">
          <FaIcon :icon="icon" />{{ title }}
          <span v-if="count" class="af-output-count">{{ count }}</span>
        </span>
        <div class="af-data-tools">
          <slot name="tools" />
          <button type="button" class="af-tool-btn" @click="toggle">
            <FaIcon :icon="fullscreen ? 'compress' : 'expand'" />{{
              fullscreen ? t('workflow.exitFullscreen') : t('workflow.fullscreen')
            }}
          </button>
          <button type="button" class="af-tool-btn af-tool-icon" :aria-label="t('common.close')" @click="emit('close')">
            <FaIcon icon="xmark" />
          </button>
        </div>
      </div>
      <slot />
    </div>
  </Teleport>
</template>
