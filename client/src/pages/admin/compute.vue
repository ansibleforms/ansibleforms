<script setup>
/******************************************************************/
/*                                                                */
/*  Observability > Resources > Compute : the processor. The      */
/*  whole server's, what AnsibleForms itself takes of it, and how */
/*  busy its main thread is : the one that answers every request, */
/*  so at 100 % the app is slow however many cores are free.      */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';

const { t, locale } = useI18n();

const number = (n, digits = 0) =>
  new Intl.NumberFormat(locale.value, { minimumFractionDigits: digits, maximumFractionDigits: digits || 1 }).format(n);
// what the figure of now says more : its cores and what AnsibleForms takes, the rest in its tooltip
const details = ({ cpu, process, history }, percent) => ({
  notes: [
    t('resourcesPage.cores', { n: number(cpu.cores) }),
    `${t('usagePage.app')}: ${percent(history.at(-1)?.appCpu)}`,
  ],
  hint: [
    `${t('usagePage.thread')}: ${percent(history.at(-1)?.thread)}`,
    `${t('usagePage.load')}: ${cpu.load.map((n) => number(n, 2)).join(' / ')}`,
    `${t('usagePage.since')}: ${Time.format(process.startedAt)}`,
  ].join('\n'),
});
</script>

<template>
  <AppUsageBoard
    name="compute"
    measure="cpu"
    words="computePage"
    icon="microchip"
    :title="t('computePage.title')"
    :description="t('computePage.description')"
    :details="details"
  />
</template>
