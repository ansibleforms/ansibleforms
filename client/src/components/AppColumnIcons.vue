<script setup>
/******************************************************************/
/*                                                                */
/*  The icons of a table's header, after its name : the caret of  */
/*  its menu, or the arrow of the order it has ; and a funnel     */
/*  while it filters the rows.                                    */
/*                                                                */
/*  @props:                                                       */
/*      dir: Number - 1 sorted up, -1 down, 0 not sorted by it    */
/*      filtered: Boolean - its filter leaves rows out            */
/*                                                                */
/******************************************************************/
defineProps({
  dir: { type: Number, default: 0 },
  filtered: { type: Boolean, default: false },
});
</script>
<template>
  <span class="ms-1 af-col-icons"
    ><FaIcon v-if="dir" :icon="dir === 1 ? 'arrow-up' : 'arrow-down'" /><FaIcon
      v-else
      icon="angle-down"
      class="opacity-50" /><FaIcon v-if="filtered" icon="filter" class="ms-1 text-primary"
  /></span>
</template>
