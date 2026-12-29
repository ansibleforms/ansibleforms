<script setup>
/******************************************************************/
/*                                                                */
/*  AppHostTasks : a page of what the jobs of the last days did   */
/*  to the hosts (Host changes, Host failures). A row per job and */
/*  host : when, how many tasks and which, the form and who ran   */
/*  it ; its caret shows the tasks, one a row ; its job's number  */
/*  opens the job.                                                */
/*                                                                */
/*  @props:                                                       */
/*      name: String - the page's address, its api's and its list */
/*      icon: String                                              */
/*      words: String - its texts (AppInsight's, and empty), a    */
/*             key of the locales                                 */
/*      countLabel: String - the tasks' count, as a header and a  */
/*             figure                                             */
/*      parts: Array - the chart's (AppDayChart)                  */
/*      partOf: Function - (task) => the part it counts in        */
/*      list: String - the rows' field in what the api answers    */
/*      better: String - 'down' when fewer of them is good        */
/*      afterTasks, afterUser: Array - columns of its own, after  */
/*             the tasks and after who ran it ; a row's tasks,    */
/*             those it shows, in its tasks                       */
/*                                                                */
/******************************************************************/
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';
import { launchedByText } from '@/lib/jobTypes';
import { useInsight } from '@/composables/useInsight';

const props = defineProps({
  name: { type: String, required: true },
  icon: { type: String, required: true },
  words: { type: String, required: true },
  countLabel: { type: String, required: true },
  parts: { type: Array, required: true },
  partOf: { type: Function, required: true },
  list: { type: String, required: true },
  better: { type: String, default: '' },
  afterTasks: { type: Array, default: () => [] },
  afterUser: { type: Array, default: () => [] },
});
const { t, locale } = useI18n();
const insight = useInsight(`/api/v2/system/${props.name}`, () => t(`${props.words}.failedLoad`));
const number = (n) => new Intl.NumberFormat(locale.value).format(n);

/**
 * A task as it is named : its name and its module.
 *
 * Args:
 *   task (object): { task, module }.
 *
 * Returns:
 *   string: Install nginx (apt).
 */
const taskText = (task) =>
  task.task && task.module ? `${task.task} (${task.module})` : task.task || task.module || '';
/**
 * A row of the table : a job and host, with some of its tasks.
 *
 * Args:
 *   c (object): the job and host.
 *   key (string): the row's.
 *   tasks (Array): its tasks.
 *   at (string): when the last one was.
 *
 * Returns:
 *   object: the row.
 */
const rowOf = (c, key, tasks, at) => ({
  ...c,
  key,
  at,
  tasks,
  count: tasks.length,
  text: tasks.map(taskText).join(', '),
});
const all = computed(() =>
  (insight.data.value?.[props.list] || []).map((c) =>
    rowOf(
      c,
      `${c.job_id}/${c.host}`,
      // (each its number : its row's key, the same whatever the day picked)
      c.tasks.map((task, i) => ({ ...task, i })),
      c.at,
    ),
  ),
);
// of the day picked : each row its tasks of that day
const rows = computed(() =>
  insight.day.value
    ? all.value
        .map((r) => {
          const tasks = r.tasks.filter((task) => insight.inDay(task.at));
          return rowOf(r, r.key, tasks, tasks.at(-1)?.at);
        })
        .filter((r) => r.count)
    : all.value,
);
/**
 * The tasks under a row, each a row of its own ; none for a single one, the row names it.
 *
 * Args:
 *   row (object): the job and host.
 *
 * Returns:
 *   Array|null: the rows.
 */
const tasksOf = (row) =>
  row.tasks?.length > 1 ? row.tasks.map((task) => rowOf(row, `${row.key}/${task.i}`, [task], task.at)) : null;

const columns = computed(() => [
  {
    key: 'at',
    label: t('audit.time'),
    keep: true,
    value: (c) => c.at && Time.format(c.at),
    sortValue: (c) => Date.parse(c.at) || 0,
  },
  { key: 'host', label: t('hostChangesPage.host') },
  { key: 'count', label: props.countLabel, keep: true, class: 'text-end' },
  { key: 'text', label: t('hostChangesPage.tasks') },
  ...props.afterTasks,
  { key: 'form', label: t('summaryPage.form') },
  { key: 'user', label: t('jobs.launchedBy'), value: launchedByText },
  ...props.afterUser,
  { key: 'job_id', label: t('hostChangesPage.job'), keep: true, class: 'text-end' },
]);
// ─── the figures and the chart ────────────────────────────────────────────────

// the row picked, or the task under one ; gone (another day's), none
const picked = computed(() => {
  const key = insight.row.value;
  return key === null ? null : rows.value.flatMap((r) => [r, ...(tasksOf(r) || [])]).find((r) => r.key === key) || null;
});
const counts = computed(() =>
  (picked.value ? [picked.value] : all.value).flatMap((r) =>
    r.tasks.map((task) => ({ at: task.at, [props.partOf(task)]: 1 })),
  ),
);
const figures = computed(() => {
  const now = picked.value ? [picked.value] : rows.value;
  // (the whole of a period only : a day or a row has none before it)
  const before = (!insight.day.value && !picked.value && insight.previous.value?.[props.list]) || null;
  const figure = (label, of) => ({
    label,
    value: number(of(now)),
    now: of(now),
    before: before && of(before),
    beforeText: before ? number(of(before)) : '',
    better: props.better,
  });
  const different = (key) => (list) => new Set(list.map((r) => r[key])).size;
  return [
    figure(props.countLabel, (list) => list.reduce((sum, r) => sum + r.tasks.length, 0)),
    figure(t('insights.hosts'), different('host')),
    figure(t('insights.jobs'), different('job_id')),
    figure(t('insights.forms'), different('form')),
  ];
});
</script>

<template>
  <AppInsight
    :insight="insight"
    :name="name"
    :icon="icon"
    :words="words"
    :figures="figures"
    :parts="parts"
    :counts="counts"
    :rows="all.length"
  >
    <AppLinkedTable
      :columns="columns"
      :rows="rows"
      rowKey="key"
      pickable
      :picked="picked?.key ?? null"
      :children="tasksOf"
      childrenBefore="host"
      :exportName="name"
      :empty="t(`${words}.empty`)"
      @pick="(key) => (insight.row.value = key)"
    >
      <template #cell-job_id="{ row }">
        <RouterLink :to="`/jobs/${row.job_id}`" @click.stop>{{ row.job_id }}</RouterLink>
      </template>
    </AppLinkedTable>
  </AppInsight>
</template>
