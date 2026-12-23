<script setup>
/******************************************************************/
/*                                                                */
/*  The Topology page's graph : the controller nodes at the left, */
/*  the builders at the right and the runners under them, each a  */
/*  card, and a line from the controller to each one in the       */
/*  colour of its state - solid while it is connected, dashed     */
/*  while it is not. A click on a card opens what is known of it  */
/*  (AppTopologyDialog). Dragged and zoomed as a workflow's graph */
/*  (composables/usePanZoom.js), full screen too.                 */
/*                                                                */
/*  @props:                                                       */
/*      topology: Object - { controllers, runners, builders }, as */
/*             GET /api/v2/system/topology gives them             */
/*      query: String - the search : the runners and builders     */
/*             without its text are left out                      */
/*  @emits:                                                       */
/*      changed (id): to be read again, one waiting approved or   */
/*             rejected ; with an id, that one was tested or      */
/*             turned on or off                                   */
/*                                                                */
/******************************************************************/
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { fitViewOf } from '@/lib/workflowView';
import { PAD, lineBetween, openingView } from '@/lib/topologyGraph';
import { usePanZoom } from '@/composables/usePanZoom';
import { useFullscreen } from '@/composables/useFullscreen';

const props = defineProps({
  topology: { type: Object, required: true },
  query: { type: String, default: '' },
});
const emit = defineEmits(['changed']);
const { t } = useI18n();

// ─── what each card says ──────────────────────────────────────────────────────

// a state's colour (AppStatusPill's) and its word
const STATES = {
  connected: { tone: 'green', label: () => t('settings.runners.socketConnected') },
  down: { tone: 'red', label: () => t('settings.runners.socketDisconnected') },
  pending: { tone: 'orange', label: () => t('jobs.menu.approve') },
  off: { tone: 'grey', label: () => t('topologyPage.off') },
  checking: { tone: 'grey', label: () => t('topologyPage.checking') },
};

/**
 * A runner's or a builder's card.
 *
 * Args:
 *   r (object): the runner or builder, as the api gives it.
 *
 * Returns:
 *   object: { key, name, state, tone, stateLabel, pill, about, detail, version, older, node,
 *     running }.
 */
function cardOf(r) {
  const builder = r.kind === 'builder';
  const list = builder ? 'builders' : 'runners';
  const state = STATES[r.state] || STATES.checking;
  const running = r.maxJobs
    ? t('topologyPage.runningOf', { n: r.running, max: r.maxJobs })
    : t('topologyPage.running', { n: r.running });
  const up = r.state === 'connected';
  // what it is (a builder's kind is its column's)
  const about = [
    builder ? '' : t(`settings.runners.kind_${r.kind}`),
    r.mode ? t(`settings.runners.rteMode_${r.mode}`) : '',
    r.isDefault ? t('settings.runners.isDefault') : '',
  ];
  // connected and works, to update when possible : its release beside the controller's
  const old = r.older && r.version;
  const controller = (props.topology.controllers.find((n) => n.self) || props.topology.controllers[0])?.version;
  const version = old && controller ? t('topologyPage.older', { version: r.version, controller }) : r.version;
  return {
    key: `${list}-${r.id}`,
    name: r.name,
    state: r.state,
    tone: state.tone,
    stateLabel: state.label(),
    // its pill : what it runs, while it runs something
    pill: up && r.running ? running : state.label(),
    about: about.filter(Boolean).join(' · '),
    // down : why ; else its release
    detail: (r.state === 'down' && r.reason) || version || '–',
    version,
    older: old ? t('topologyPage.olderHint') : '',
    node: r.node,
    running: up && r.running > 0,
  };
}

/**
 * Whether a card has the text searched for.
 *
 * Args:
 *   card (object): the card.
 *
 * Returns:
 *   boolean
 */
function found(card) {
  const q = props.query.toLowerCase();
  return (
    !q || [card.name, card.about, card.detail, card.stateLabel, card.pill].some((x) => x.toLowerCase().includes(q))
  );
}

const runners = computed(() => props.topology.runners.map(cardOf).filter(found));
const builders = computed(() => props.topology.builders.map(cardOf).filter(found));
// the end of a node's name always shown : a pod's own letters and the port (x2k4p-8000)
const NAME_END = 12;
const controllers = computed(() => {
  const nodes = props.topology.controllers;
  return nodes.map((n) => ({
    key: n.id,
    // named when there are several, to tell them apart
    name: nodes.length > 1 ? n.id : t('topologyPage.controller'),
    about: nodes.length > 1 ? aboutNode(n) : 'AnsibleForms',
    version: n.version || '–',
  }));
});

// the toolbar's count, the search or not : how many of the runners and builders are connected
const all = computed(() => [...props.topology.runners, ...props.topology.builders]);
const total = computed(() => all.value.length);
const connected = computed(() => all.value.filter((r) => r.state === 'connected').length);

/**
 * What a controller node runs.
 *
 * Args:
 *   n (object): the node.
 *
 * Returns:
 *   string: its role.
 */
function aboutNode(n) {
  if (n.role === 'worker') return t(n.isWorker ? 'topologyPage.worker' : 'topologyPage.standby');
  return t('topologyPage.controller');
}

// ─── the card clicked : its dialog ────────────────────────────────────────────
// by its key, so the dialog keeps up with the readings, and closes when it is gone
const openKey = ref(null);
const opened = computed(() => {
  const { controllers: nodes, runners: r, builders: b } = props.topology;
  const node = nodes.find((n) => n.id === openKey.value);
  if (node) {
    const its = [...r, ...b].filter((x) => x.connection === 'connected' && (nodes.length === 1 || x.node === node.id));
    return {
      node,
      card: {
        name: controllers.value.find((c) => c.key === node.id).name,
        tone: STATES.connected.tone,
        stateLabel: STATES.connected.label(),
      },
      type: aboutNode(node),
      count: its.length,
      running: its.reduce((sum, x) => sum + x.running, 0),
    };
  }
  const found = [...r.map((x) => ['runners', x]), ...b.map((x) => ['builders', x])].find(
    ([list, x]) => `${list}-${x.id}` === openKey.value,
  );
  if (!found) return null;
  const [list, runner] = found;
  const type = list === 'builders' ? t('settings.builders.label') : t(`settings.runners.kind_${runner.kind}`);
  return { runner, list, card: cardOf(runner), type };
});

/** One waiting was approved or rejected : its review closes, and the topology is read again. */
function decided() {
  openKey.value = null;
  emit('changed');
}

// ─── the view : moved and zoomed as a workflow's graph ────────────────────────
const stage = ref(null);
const root = ref(null);
// the reader moved or zoomed it : it stays as they put it, across the readings too
let moved = false;
const { view, dragging, stageBox, zoomTo, zoomBy, onWheel, onPointerDown, onPointerMove, onPointerUp, wasDragged } =
  usePanZoom(stage, { onMoved: () => (moved = true) });
const graphSize = () => ({ width: root.value.offsetWidth, height: root.value.offsetHeight });

/**
 * The view the graph opens with, again each time its size or the viewport's changes, until the
 * reader moves it.
 */
function openView() {
  const r = stageBox();
  if (r && root.value && !moved) view.value = openingView(graphSize(), r.width, r.height);
}

/**
 * The whole graph in the viewport, however small.
 */
function fitView() {
  const r = stageBox();
  if (r) view.value = fitViewOf(graphSize(), r.width, r.height, PAD);
  moved = true;
}

// full screen and back : opened again
const { fullscreen } = useFullscreen();
watch(fullscreen, () => {
  moved = false;
  nextTick(openView);
});

/**
 * The click a drag ends with opens nothing.
 *
 * Args:
 *   e (MouseEvent): the click.
 */
function onClick(e) {
  if (!wasDragged()) return;
  e.preventDefault();
  e.stopPropagation();
}

// ─── the lines ────────────────────────────────────────────────────────────────
// Drawn under the cards, from where the cards are : measured again when one is added or moves.
const size = ref({ width: 0, height: 0 });
// the arrows along the line of one that runs a job
const ARROWS = 4;
const lines = ref([]);
// the card under the pointer (or in focus) : its line stands out
const active = ref(null);

/**
 * Measures the cards and draws a line from its controller to each runner and builder.
 */
function draw() {
  const el = root.value;
  if (!el) return;
  // on screen the graph is scaled : its own pixels are what the lines are drawn in
  const origin = el.getBoundingClientRect();
  const scale = origin.width / el.offsetWidth || 1;
  const box = (node) => {
    const r = node.getBoundingClientRect();
    return {
      left: (r.left - origin.left) / scale,
      right: (r.right - origin.left) / scale,
      top: (r.top - origin.top) / scale,
      bottom: (r.bottom - origin.top) / scale,
    };
  };
  const boxes = new Map([...el.querySelectorAll('[data-node]')].map((n) => [n.dataset.node, box(n)]));
  // the controllers as a whole : any of them may use any runner, whichever holds its socket now
  const from = boxes.get('controllers');
  size.value = graphSize();
  lines.value = [...builders.value, ...runners.value].flatMap((card) => {
    const to = boxes.get(card.key);
    return from && to ? [{ key: card.key, state: card.state, running: card.running, d: lineBetween(from, to) }] : [];
  });
}

/**
 * The graph as it is now : its lines, and its view.
 */
function update() {
  draw();
  openView();
}

let observer = null;
onMounted(() => {
  update();
  if (typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(update);
  observer.observe(stage.value);
  observer.observe(root.value);
});
onBeforeUnmount(() => observer?.disconnect());
watch([runners, builders, controllers], () => nextTick(update));
</script>

<template>
  <Teleport to="body" :disabled="!fullscreen">
    <div v-if="fullscreen" class="awx-workflow-backdrop" @click="fullscreen = false" />
    <!-- a panel as a workflow's graph (styles/graphPanel.scss) : its toolbar, the graph under it -->
    <div
      class="awx-workflow af-topology-panel"
      :class="{ 'awx-fullscreen': fullscreen }"
      :role="fullscreen ? 'dialog' : null"
    >
      <div class="awx-workflow-toolbar">
        <div class="awx-workflow-label">
          <FaIcon icon="sitemap" />
          <span>{{ t('topologyPage.title') }}</span>
          <span class="awx-workflow-sep" aria-hidden="true"></span>
          <span class="awx-workflow-count"
            ><FaIcon icon="plug" />{{ t('topologyPage.connected', { n: connected, total }) }}</span
          >
        </div>
        <div class="awx-workflow-tools">
          <AppZoomTools
            :zoom="view.k"
            :fullscreen="fullscreen"
            @zoom="zoomBy"
            @actual="zoomTo(1)"
            @fit="fitView()"
            @fullscreen="fullscreen = !fullscreen"
          />
        </div>
      </div>
      <!-- the viewport : a drag moves the graph, the wheel zooms it around the pointer -->
      <div
        ref="stage"
        class="af-topology-viewport af-topology-stage"
        :class="{ 'af-topology-dragging': dragging }"
        @wheel="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @click.capture="onClick"
        @dragstart.prevent
      >
        <div
          ref="root"
          class="af-topology"
          :style="{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }"
        >
          <svg class="af-topology-lines" :width="size.width" :height="size.height" aria-hidden="true">
            <path
              v-for="line in lines"
              :key="line.key"
              :d="line.d"
              :class="[
                `af-line-${line.state}`,
                {
                  'af-line-active': active === line.key,
                  'af-line-faded': active && active !== line.key,
                },
              ]"
            />
            <!-- running a job : arrows go along its line, from the controller to it -->
            <g
              v-for="line in lines.filter((l) => l.running)"
              :key="`run-${line.key}`"
              class="af-line-running"
              :class="{ 'af-line-faded': active && active !== line.key }"
            >
              <path
                v-for="n in ARROWS"
                :key="n"
                d="M-5 -6 L6 0 L-5 6 Z"
                :style="{ offsetPath: `path('${line.d}')`, '--af-at': (n - 0.5) / ARROWS }"
              />
            </g>
          </svg>

          <!-- the controller nodes : several in one frame, which every line starts at -->
          <div class="af-topology-column">
            <div class="fw-bold">
              <FaIcon icon="server" class="me-2" />{{
                t(controllers.length > 1 ? 'topologyPage.controllers' : 'topologyPage.controller')
              }}
            </div>
            <div :class="{ 'af-topology-group': controllers.length > 1 }" data-node="controllers">
              <button
                v-for="node in controllers"
                :key="node.key"
                type="button"
                class="af-topology-node af-topology-controller"
                :data-node="node.key"
                @click="openKey = node.key"
              >
                <!-- a pod's name too long is cut before its end, which tells it from the others -->
                <span class="d-flex fw-bold" :title="node.name"
                  ><span class="af-topology-start">{{ node.name.slice(0, -NAME_END) }}</span
                  ><span class="flex-shrink-0">{{ node.name.slice(-NAME_END) }}</span></span
                >
                <span class="d-block text-body-secondary text-truncate" :title="node.about">{{ node.about }}</span>
                <span class="d-block text-body-secondary">{{ node.version }}</span>
              </button>
            </div>
          </div>

          <div class="af-topology-column">
            <!-- the builders : only when there are some -->
            <template v-if="topology.builders.length">
              <div class="fw-bold"><FaIcon icon="hammer" class="me-2" />{{ t('sidebar.builders') }}</div>
              <AppTopologyCard
                v-for="card in builders"
                :key="card.key"
                :card="card"
                :faded="!!active && active !== card.key"
                @active="active = $event"
                @click="openKey = card.key"
              />
              <div v-if="!builders.length" class="text-body-secondary fst-italic">
                {{ t('search.noResults', { query }) }}
              </div>
            </template>
            <div class="fw-bold" :class="{ 'af-topology-next': topology.builders.length }">
              <FaIcon icon="rocket" class="me-2" />{{ t('sidebar.runners') }}
            </div>
            <AppTopologyCard
              v-for="card in runners"
              :key="card.key"
              :card="card"
              :faded="!!active && active !== card.key"
              @active="active = $event"
              @click="openKey = card.key"
            />
            <div v-if="!runners.length" class="text-body-secondary fst-italic">
              {{ topology.runners.length ? t('search.noResults', { query }) : t('topologyPage.none') }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
  <AppTopologyDialog
    v-if="opened"
    v-bind="opened"
    @close="openKey = null"
    @decided="decided()"
    @changed="(id) => emit('changed', id)"
  />
</template>

<style scoped>
.af-topology-panel {
  margin-bottom: 0;
}
/* the toolbar one row on a narrower window too : without its count */
@media (max-width: 1199.98px) {
  .af-topology-panel .awx-workflow-sep,
  .af-topology-panel .awx-workflow-count {
    display: none;
  }
}
.af-topology-start {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: pre;
}
/* no page scroll nor browser zoom over it */
.af-topology-stage {
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.af-topology-dragging,
.af-topology-dragging :deep(*) {
  cursor: grabbing;
}
.af-topology-lines {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.af-topology-lines path {
  fill: none;
  stroke: var(--bs-secondary);
  stroke-width: 2;
  stroke-dasharray: 6 5;
  transition: opacity 0.15s;
}
.af-topology-lines .af-line-connected {
  stroke: var(--bs-success);
  stroke-dasharray: none;
}
/* running a job : the arrows along its line, spread over it (still for who asked for less motion) */
.af-topology-lines .af-line-running path {
  fill: var(--bs-success);
  stroke: none;
  offset-distance: calc(var(--af-at) * 100%);
  offset-rotate: auto;
}
@media (prefers-reduced-motion: no-preference) {
  .af-topology-lines .af-line-running path {
    animation: af-line-run 3s linear infinite;
    animation-delay: calc(var(--af-at) * -3s);
  }
}
@keyframes af-line-run {
  from {
    offset-distance: 0%;
  }
  to {
    offset-distance: 100%;
  }
}
.af-topology-lines .af-line-down {
  stroke: var(--bs-danger);
}
.af-topology-lines .af-line-pending {
  stroke: var(--af-approve);
}
/* the card under the pointer : its line stands out and the others fade, as a workflow's graph
   (AppAwxWorkflow) */
.af-topology-lines .af-line-active {
  stroke-width: 3;
}
.af-topology-lines .af-line-faded {
  opacity: 0.2;
}
.af-topology-controller {
  position: relative;
  display: block;
  width: 100%;
  color: inherit;
  text-align: start;
}
/* the only one is blue ; of several, their frame is */
.af-topology-controller:only-child {
  border-color: var(--bs-primary);
}
.af-topology-controller:hover {
  background: var(--bs-tertiary-bg);
}
</style>
