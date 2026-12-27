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
const parts = ({ cpu, process }) => [
  {
    key: 'cpu',
    icon: 'server',
    title: t('usagePage.server'),
    detail: t('resourcesPage.cores', { n: number(cpu.cores) }),
    fact: { label: t('usagePage.load'), value: cpu.load.map((n) => number(n, 2)).join(' / ') },
  },
  {
    key: 'appCpu',
    icon: 'cube',
    title: t('usagePage.app'),
    detail: t('resourcesPage.cores', { n: number(cpu.cores) }),
    fact: { label: t('usagePage.since'), value: Time.format(process.startedAt) },
  },
  {
    key: 'thread',
    icon: 'microchip',
    title: t('usagePage.thread'),
    detail: t('resourcesPage.cores', { n: number(1) }),
    fact: { label: 'Node.js', value: process.node },
  },
];
</script>

<template>
  <AppUsageBoard
    name="compute"
    measure="cpu"
    words="computePage"
    icon="microchip"
    :title="t('computePage.title')"
    :description="t('computePage.description')"
    :parts="parts"
  />
</template>
