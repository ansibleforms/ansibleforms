<script setup>
/******************************************************************/
/*                                                                */
/*  An orange notice above a page's content : what waits for      */
/*  someone. The runners and the builders waiting for approval    */
/*  (admin/runners.vue, admin/builders.vue), what needs attention */
/*  (admin/summary.vue). Its styles : styles/facts.scss,          */
/*  .af-notice.                                                   */
/*                                                                */
/*  @props:                                                       */
/*      title: String - what waits ; icon: String - before it     */
/*      hint: String - what a click does, beside the title        */
/*      items: Array - its lines, each { key }                    */
/*      clickable: Boolean - the whole notice opens something     */
/*  @emits:                                                       */
/*      open: the notice clicked (clickable), with the line under */
/*             the pointer, null beside them                      */
/*  @slots:                                                       */
/*      item({ item }): a line, its link                          */
/*      detail({ item }): what is said after it, smaller          */
/*                                                                */
/******************************************************************/
const props = defineProps({
  title: { type: String, required: true },
  icon: { type: String, default: 'hourglass-half' },
  hint: { type: String, default: '' },
  items: { type: Array, required: true },
  clickable: { type: Boolean, default: false },
});
const emit = defineEmits(['open']);

/**
 * The notice clicked : opens what it is about, when it does.
 *
 * Args:
 *   item (object|null): the line clicked, null beside them.
 */
function open(item = null) {
  if (props.clickable) emit('open', item);
}
</script>

<template>
  <div
    class="af-notice"
    :role="clickable ? 'button' : null"
    :tabindex="clickable ? 0 : null"
    @click="open()"
    @keydown.enter="open()"
  >
    <div class="af-notice-head">
      <span class="fw-bold af-notice-title"><FaIcon :icon="icon" class="me-2" />{{ title }}</span>
      <span v-if="hint" class="text-body-tertiary small">{{ hint }}</span>
    </div>
    <ul class="af-notice-list">
      <li v-for="item in items" :key="item.key" @click.stop="open(item)">
        <!-- one line, cut when it is too long -->
        <div class="text-truncate">
          <slot name="item" :item="item" />
          <span class="small ms-2"><slot name="detail" :item="item" /></span>
        </div>
      </li>
    </ul>
  </div>
</template>
