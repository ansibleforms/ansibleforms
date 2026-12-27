<script setup>
/******************************************************************/
/*                                                                */
/*  The period an Insights page shows : the last 7, 30 or 90      */
/*  days (lib/insights.js). Before the search on the title line  */
/*                                                                */
/*  v-model: Number - the days                                    */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { PERIODS } from '@/lib/insights';

const days = defineModel({ type: Number, required: true });
const { t } = useI18n();
</script>

<template>
  <select v-model="days" class="form-select af-period" style="width: auto" :aria-label="t('insights.period')">
    <option v-for="n in PERIODS" :key="n" :value="n">{{ t('insights.lastDays', { n }) }}</option>
  </select>
</template>
