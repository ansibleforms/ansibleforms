<script setup>
/******************************************************************/
/*                                                                */
/*  AppJobEvents : a playbook job's structured events (the        */
/*  af_events callback plugin, job_events) in a panel over its    */
/*  output - a chip per host (a click shows its results only), a  */
/*  list of the tasks with a badge per result (a click opens each */
/*  host's message) and a timeline. Read again every few seconds  */
/*  while the job runs. The text output stays as it is.           */
/*                                                                */
/*  @props:                                                       */
/*      events: Array - the job's events (GET /job/:id/events)    */
/*  @emits:                                                       */
/*      close                                                     */
/*                                                                */
/******************************************************************/
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps({
  events: { type: Array, default: () => [] },
});
const emit = defineEmits(['close']);
const { t } = useI18n();

// what is shown : the recap and the grid, or the timeline
const view = ref('grid');

// a host's result, worst first : the one a cell shows when a task ran several times (a loop)
const RANK = { failed: 5, unreachable: 4, changed: 3, ok: 2, skipped: 1 };
const RESULTS = Object.keys(RANK);

// ─── the tasks and the hosts ──────────────────────────────────────────────────

const tasks = computed(() => {
  const list = [];
  let current = null;
  for (const e of props.events) {
    if (e.type === 'task') {
      current = {
        key: e.order,
        play: e.play || '',
        name: e.task || '',
        results: {},
        durations: {},
        ignored: new Set(),
      };
      list.push(current);
    } else if (current && RESULTS.includes(e.type) && e.host) {
      const prev = current.results[e.host];
      if (!prev || RANK[e.type] >= RANK[prev.type]) current.results[e.host] = e;
      current.durations[e.host] = (current.durations[e.host] || 0) + (Number(e.duration) || 0);
    } else if (current && e.type === 'ignored' && e.host) {
      current.ignored.add(e.host);
    }
  }
  return list;
});

const hosts = computed(() => {
  const seen = [];
  for (const task of tasks.value) for (const h of Object.keys(task.results)) if (!seen.includes(h)) seen.push(h);
  return seen;
});

// the plays, each with the tasks under it, in order
const plays = computed(() => {
  const out = [];
  for (const task of tasks.value) {
    const last = out[out.length - 1];
    if (last && last.name === task.play) last.tasks.push(task);
    else out.push({ name: task.play, tasks: [task] });
  }
  return out;
});

// ─── the recap ────────────────────────────────────────────────────────────────

const RECAP = ['ok', 'changed', 'failures', 'unreachable', 'skipped', 'rescued', 'ignored'];
const recap = computed(() => {
  const stats = [...props.events].reverse().find((e) => e.type === 'stats');
  if (stats?.data) return Object.entries(stats.data).map(([host, counts]) => ({ host, ...counts }));
  // still running : counted from the results so far
  return hosts.value.map((host) => {
    const row = { host, ok: 0, changed: 0, failures: 0, unreachable: 0, skipped: 0, rescued: 0, ignored: 0 };
    for (const task of tasks.value) {
      const r = task.results[host];
      if (!r) continue;
      if (r.type === 'failed') row[task.ignored.has(host) ? 'ignored' : 'failures']++;
      else if (r.type === 'changed') {
        row.changed++;
        row.ok++;
      } else row[r.type === 'ok' ? 'ok' : r.type]++;
    }
    return row;
  });
});

// ─── the list : a row per task, its hosts' results as badges ──────────────────

// each result's icon : not by colour alone
const ICON = { ok: 'check', changed: 'pen', failed: 'xmark', unreachable: 'ban', skipped: 'forward' };

// a host picked above the list : its results only ; '' for every host
const host = ref('');
/**
 * Picks a host, or every host again when it is picked already.
 *
 * Args:
 *   h (string): the host.
 */
function pickHost(h) {
  host.value = host.value === h ? '' : h;
}
// the tasks opened to show each host's result and message
const opened = ref(new Set());
/**
 * Opens or closes a task's hosts.
 *
 * Args:
 *   key (number): the task's key.
 */
function toggleTask(key) {
  const next = new Set(opened.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  opened.value = next;
}

/**
 * A task's results, for the picked host or every host.
 *
 * Args:
 *   task (object): the task.
 *
 * Returns:
 *   Array<{host: string, e: object}>
 */
function resultsOf(task) {
  return Object.entries(task.results)
    .filter(([h]) => !host.value || h === host.value)
    .map(([h, e]) => ({ host: h, e }));
}
/**
 * A task's badges : how many hosts had each result, worst first, and which.
 *
 * Args:
 *   task (object): the task.
 *
 * Returns:
 *   Array<{type: string, hosts: string[]}>
 */
function badgesOf(task) {
  const by = {};
  for (const { host: h, e } of resultsOf(task)) (by[e.type] ||= []).push(h);
  return Object.keys(by)
    .sort((a, b) => RANK[b] - RANK[a])
    .map((type) => ({ type, hosts: by[type] }));
}
/**
 * A task's worst result, for the picked host or every host : its row's icon.
 *
 * Args:
 *   task (object): the task.
 *
 * Returns:
 *   string
 */
function worstOf(task) {
  return badgesOf(task)[0]?.type || '';
}
/**
 * A host's message for a task : its msg, stderr or skip reason, cut short.
 *
 * Args:
 *   e (object): the host's result.
 *
 * Returns:
 *   string
 */
function messageOf(e) {
  const msg = e.data?.msg || e.data?.stderr || e.data?.skip_reason;
  return msg ? String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300) : '';
}
/**
 * A host's worst result over the run : its chip's dot.
 *
 * Args:
 *   row (object): the host's recap.
 *
 * Returns:
 *   string
 */
function hostState(row) {
  if (row.unreachable > 0) return 'unreachable';
  if (row.failures > 0) return 'failed';
  if (row.changed > 0) return 'changed';
  if (row.ok > 0) return 'ok';
  return 'skipped';
}
// a recap count's result, for its dot
const RECAP_TYPE = { failures: 'failed', rescued: 'skipped', ignored: 'skipped' };

// ─── the timeline ─────────────────────────────────────────────────────────────

// each task's time : the longest host's (they run side by side)
const longest = (task) => Math.max(0, ...Object.values(task.durations));
const slowest = computed(() => Math.max(0.001, ...tasks.value.map(longest)));
const total = computed(() => tasks.value.reduce((sum, task) => sum + longest(task), 0));
</script>

<template>
  <AppOutputSection
    class="af-job-events"
    :title="t('jobs.events.title')"
    icon="table-cells"
    :count="t('jobs.events.counts', { hosts: hosts.length, tasks: tasks.length })"
    @close="emit('close')"
  >
    <template #tools>
      <div class="af-segmented" role="group">
        <button type="button" class="af-tool-btn" :class="{ active: view === 'grid' }" @click="view = 'grid'">
          <FaIcon icon="list" />{{ t('jobs.events.task') }}
        </button>
        <button type="button" class="af-tool-btn" :class="{ active: view === 'timeline' }" @click="view = 'timeline'">
          <FaIcon icon="chart-gantt" />{{ t('jobs.events.timeline') }}
        </button>
      </div>
    </template>
    <div class="af-data-body af-events-body">
      <template v-if="view === 'grid'">
        <!-- the hosts : a chip each, its worst result's dot and its counts above zero ; a click
             shows its results only, another every host's again -->
        <div class="af-hosts">
          <button
            v-for="row in recap"
            :key="row.host"
            type="button"
            class="af-host-chip"
            :class="{ active: host === row.host }"
            @click="pickHost(row.host)"
          >
            <span class="af-dot" :class="`af-res-${hostState(row)}`"></span>
            <span class="af-host-name">{{ row.host }}</span>
            <span class="af-host-counts">
              <template v-for="k in RECAP" :key="k">
                <span v-if="row[k] > 0"
                  ><span class="af-dot af-dot-sm" :class="`af-res-${RECAP_TYPE[k] || k}`"></span>{{ row[k] }}
                  {{ t(`jobs.events.recap_${k}`) }}</span
                >
              </template>
            </span>
          </button>
        </div>
        <!-- the tasks, by play : each its worst result's icon, its name, a badge per result with
             how many hosts had it, its time ; a click opens each host's result and message -->
        <div class="af-tasks">
          <template v-for="play in plays" :key="play.name + play.tasks[0].key">
            <div class="af-play"><FaIcon icon="play" />{{ play.name }}</div>
            <template v-for="task in play.tasks" :key="task.key">
              <button
                type="button"
                class="af-task"
                :class="[`af-task-${worstOf(task) || 'none'}`, { open: opened.has(task.key) }]"
                @click="toggleTask(task.key)"
              >
                <FaIcon class="af-task-chevron" :icon="opened.has(task.key) ? 'chevron-down' : 'chevron-right'" />
                <span class="af-task-icon" :class="`af-res-${worstOf(task) || 'none'}`"
                  ><FaIcon v-if="worstOf(task)" :icon="ICON[worstOf(task)]"
                /></span>
                <span class="af-task-name">{{ task.name }}</span>
                <span class="af-task-badges">
                  <span
                    v-for="b in badgesOf(task)"
                    :key="b.type"
                    class="af-badge"
                    :class="`af-badge-${b.type}`"
                    :title="b.hosts.join(', ')"
                    >{{ hosts.length > 1 && !host ? b.hosts.length + ' ' : ''
                    }}{{ t(`jobs.events.result_${b.type}`) }}</span
                  >
                  <span v-if="!badgesOf(task).length" class="af-badge af-badge-none">{{
                    t('jobs.events.notRun')
                  }}</span>
                </span>
                <span class="af-task-time">{{
                  longest(task) > 0 ? t('jobs.events.seconds', { n: longest(task).toFixed(1) }) : ''
                }}</span>
              </button>
              <!-- opened : a line per host, its result, its time and its message -->
              <div v-if="opened.has(task.key)" class="af-task-hosts">
                <div v-for="r in resultsOf(task)" :key="r.host" class="af-task-host">
                  <span class="af-badge" :class="`af-badge-${r.e.type}`">{{
                    t(`jobs.events.result_${r.e.type}`)
                  }}</span>
                  <span class="af-host-name">{{ r.host }}</span>
                  <span class="af-task-time">{{
                    task.durations[r.host] ? t('jobs.events.seconds', { n: task.durations[r.host].toFixed(1) }) : ''
                  }}</span>
                  <span class="af-task-msg">{{ messageOf(r.e) }}</span>
                </div>
              </div>
            </template>
          </template>
        </div>
      </template>
      <!-- the timeline : the task list's frame, by play, each task's worst result's icon, its name,
           its time as a bar in that result's colour (the longest host's), and the time -->
      <template v-else>
        <!-- the total : a chip as a host's in the task list, not clickable -->
        <div class="af-hosts">
          <span class="af-host-chip af-total-chip"
            ><FaIcon icon="stopwatch" />{{ t('jobs.events.total', { n: total.toFixed(1) }) }}</span
          >
        </div>
        <div class="af-tasks">
          <template v-for="play in plays" :key="play.name + play.tasks[0].key">
            <div class="af-play"><FaIcon icon="play" />{{ play.name }}</div>
            <div
              v-for="task in play.tasks"
              :key="task.key"
              class="af-task af-timeline-task"
              :class="`af-task-${worstOf(task) || 'none'}`"
            >
              <span class="af-task-icon" :class="`af-res-${worstOf(task) || 'none'}`"
                ><FaIcon v-if="worstOf(task)" :icon="ICON[worstOf(task)]"
              /></span>
              <span class="af-task-name" :title="task.name">{{ task.name }}</span>
              <span class="af-timeline-track">
                <span
                  class="af-timeline-bar"
                  :class="`af-res-${worstOf(task) || 'none'}`"
                  :style="{ width: Math.max(0.5, (longest(task) / slowest) * 100) + '%' }"
                ></span>
              </span>
              <span class="af-task-time">{{ t('jobs.events.seconds', { n: longest(task).toFixed(1) }) }}</span>
            </div>
          </template>
        </div>
      </template>
      <!-- what the colours say, under both views -->
      <div class="af-events-legend">
        <span v-for="r in RESULTS" :key="r"
          ><span class="af-legend-swatch" :class="`af-res-${r}`"></span>{{ t(`jobs.events.result_${r}`) }}</span
        >
        <span><span class="af-legend-swatch af-legend-none"></span>{{ t('jobs.events.notRun') }}</span>
      </div>
    </div>
  </AppOutputSection>
</template>

<style scoped>
.af-events-body {
  max-height: 32rem;
  overflow: auto;
  /* the panel's own text in the app's font ; the hosts stay monospace */
  font-family: var(--bs-body-font-family);
  font-size: 0.8125rem;
}
/* the results' colours : the output's own (public/css/themes.css), so a result reads as its
   line in the output does in every theme (green ok, orange changed, red failed, purple
   unreachable, cyan skipped) */
.af-res-ok {
  --af-res: var(--af-ansible-output-success);
}
.af-res-changed {
  --af-res: var(--af-ansible-output-warning);
}
.af-res-failed {
  --af-res: var(--af-ansible-output-danger);
}
.af-res-unreachable {
  --af-res: var(--af-ansible-output-purple);
}
.af-res-skipped {
  --af-res: var(--af-ansible-output-info);
}
.af-res-none {
  --af-res: var(--bs-border-color);
}

/* ─── the hosts ─────────────────────────────────────────────────────────────── */
.af-hosts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 1rem;
}
.af-host-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.3rem 0.75rem;
  border: 1px solid var(--af-field-border);
  border-radius: 2rem;
  background: var(--bs-body-bg);
  color: var(--bs-body-color);
  &:hover {
    border-color: var(--bs-secondary-color);
  }
  &.active {
    border-color: var(--bs-primary-border-subtle);
    background: var(--bs-primary-bg-subtle);
  }
}
/* the timeline's total : a host chip's look, but nothing to click (no hover) */
.af-total-chip {
  font-weight: 600;
  &:hover {
    border-color: var(--af-field-border);
  }
  svg {
    color: var(--bs-secondary-color);
  }
}
.af-host-name {
  font-family: monospace;
  font-weight: 600;
}
.af-host-counts {
  display: inline-flex;
  gap: 0.625rem;
  color: var(--bs-secondary-color);
  > span {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }
}
.af-dot {
  display: inline-block;
  width: 0.625rem;
  height: 0.625rem;
  border-radius: 50%;
  background: var(--af-res);
}
.af-dot-sm {
  width: 0.4375rem;
  height: 0.4375rem;
}

/* ─── the tasks ─────────────────────────────────────────────────────────────── */
.af-tasks {
  border: 1px solid var(--af-field-border);
  border-radius: 0.5rem;
  overflow: hidden;
  background: var(--bs-body-bg);
}
.af-play {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.75rem;
  background: var(--bs-tertiary-bg);
  font-weight: 600;
  border-bottom: 1px solid var(--af-field-border);
  svg {
    width: 0.625rem;
    color: var(--bs-secondary-color);
  }
  & + .af-task {
    border-top: 0;
  }
}
.af-task + .af-play,
.af-task-hosts + .af-play {
  border-top: 1px solid var(--af-field-border);
}
.af-task {
  display: grid;
  grid-template-columns: 0.75rem 1.25rem minmax(0, 1fr) auto 4rem;
  gap: 0.625rem;
  align-items: center;
  width: 100%;
  padding: 0.375rem 0.75rem;
  border: 0;
  border-top: 1px solid var(--bs-border-color-translucent);
  background: none;
  color: var(--bs-body-color);
  text-align: left;
  &:hover {
    background: var(--bs-secondary-bg);
  }
}
/* a failed task : a soft red, the one to look at */
.af-task-failed,
.af-task-unreachable {
  background: var(--bs-danger-bg-subtle);
}
.af-task-chevron {
  width: 0.625rem;
  color: var(--bs-secondary-color);
}
.af-task-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 50%;
  background: var(--af-res);
  color: #fff;
  font-size: 0.625rem;
}
.af-task-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.af-task-badges {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.25rem;
}
.af-badge {
  padding: 0.05rem 0.5rem;
  border-radius: 1rem;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  color: #fff;
  background: var(--af-res);
}
.af-badge-ok {
  --af-res: var(--af-ansible-output-success);
}
.af-badge-changed {
  --af-res: var(--af-ansible-output-warning);
}
.af-badge-failed {
  --af-res: var(--af-ansible-output-danger);
}
.af-badge-unreachable {
  --af-res: var(--af-ansible-output-purple);
}
.af-badge-skipped {
  --af-res: var(--af-ansible-output-info);
}
.af-badge-none {
  background: none;
  border: 1px dashed var(--bs-border-color);
  color: var(--bs-secondary-color);
}
.af-task-time {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--bs-secondary-color);
}
/* a task opened : its hosts under it, indented to its name */
.af-task-hosts {
  padding: 0.25rem 0.75rem 0.5rem 3.375rem;
  background: var(--af-bg-light-subtle-color);
}
.af-task-host {
  display: grid;
  grid-template-columns: auto minmax(6rem, max-content) 3.5rem minmax(0, 1fr);
  gap: 0.75rem;
  align-items: baseline;
  padding: 0.2rem 0;
}
.af-task-msg {
  font-family: monospace;
  color: var(--bs-secondary-color);
  white-space: pre-wrap;
  word-break: break-word;
}

/* the legend : as it was, a swatch and its word per result */
.af-events-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  margin-top: 0.75rem;
  color: var(--bs-secondary-color);
  > span {
    display: inline-flex;
    align-items: center;
  }
}
.af-legend-swatch {
  display: inline-block;
  width: 0.85rem;
  height: 0.85rem;
  margin-right: 0.35rem;
  border-radius: 3px;
  background: var(--af-res);
}
.af-legend-none {
  background: var(--bs-tertiary-bg);
  border: 1px solid var(--bs-border-color);
}
/* a timeline's row : the task list's, not clickable (no hover), its bar between name and time */
.af-timeline-task {
  grid-template-columns: 1.25rem minmax(10rem, 22rem) minmax(0, 1fr) 4rem;
  &:hover {
    background: none;
  }
  &.af-task-failed,
  &.af-task-unreachable {
    &:hover {
      background: var(--bs-danger-bg-subtle);
    }
  }
}
.af-timeline-track {
  height: 0.75rem;
  border-radius: 3px;
  background: var(--bs-tertiary-bg);
}
.af-timeline-bar {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--af-res);
}
</style>
