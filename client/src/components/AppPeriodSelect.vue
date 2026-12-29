<script setup>
/******************************************************************/
/*                                                                */
/*  The period an Observability page shows (lib/period.js) :      */
/*  today, this week, the last one, this month, the last one, or  */
/*  the days kept. Before the search on the title line            */
/*                                                                */
/*  v-model: String - the period's key                            */
/*  @props:                                                       */
/*      kept: Number - the days kept (usePeriod keptDays)         */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { PERIODS, periodLabel } from '@/lib/period';

const period = defineModel({ type: String, required: true });
defineProps({ kept: { type: Number, required: true } });
const { t, locale } = useI18n();
</script>

<template>
  <select v-model="period" class="form-select af-period" style="width: auto" :aria-label="t('insights.period')">
    <option v-for="key in PERIODS" :key="key" :value="key">{{ periodLabel(key, kept, { t, locale }) }}</option>
  </select>
</template>
