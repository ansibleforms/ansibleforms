<script setup>
/******************************************************************/
/*                                                                */
/*  A job at a glance : the card on top of a job's page           */
/*                                                                */
/*  Its header (a collapse, the job's name, its status and its    */
/*  type), a job that needs attention's message, then its facts   */
/*  in a grid : what ran, who launched it, a re-run's origin,     */
/*  when it started and ended, how long it ran ; then the votes   */
/*  on its approvals, who and when, with their comments.          */
/*  Drawn from the job's row alone (its light read,               */
/*  GET /api/v2/job/:id?output=0, is enough) : the job's page     */
/*  (pages/jobs.vue) and the start-up screen (AppLoadingScreen)   */
/*  draw the same card, so the page takes the start-up screen's   */
/*  place without a change.                                       */
/*  The styles are shared (styles/jobFacts.scss).                 */
/*                                                                */
/*  @props:                                                       */
/*      job: Object - the job, as GET /api/v2/job/:id sends it    */
/*            (its output not needed)                             */
/*  @model:                                                       */
/*      collapsed: Boolean - the facts hidden under the header    */
/*            (v-model:collapsed) ; unbound, the card's own       */
/*  @emits:                                                       */
/*      open(id) - a re-run's origin clicked : the job it re-ran  */
/*                                                                */
/******************************************************************/

import { ref, computed, watch, onUpdated, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';
import YAML from 'yaml';
import Helpers from '@/lib/Helpers';
import Time from '@/lib/Time';
import { durationSeconds, formatDuration, shownEnd } from '@/lib/jobTime';
import { useClock } from '@/composables/useClock';
import { jobTypeName, playbookOf } from '@/lib/jobTypes';
import { approvalProgress, approvalStages } from '@/lib/approvalProgress';

// INIT

const { t } = useI18n();

// PROPS

const props = defineProps({
  job: { type: Object, required: true },
});
// the facts hidden under the header (the collapse at the header's left) : the page keeps it
// across the jobs it opens
const collapsed = defineModel('collapsed', { type: Boolean, default: false });
const emit = defineEmits(['open']);

// ------------------------------------------------------------------
// the facts' grid, and the empty cells its last row is filled with : the lines between the facts
// are each fact's own (its left and top), an empty cell would have none
// ------------------------------------------------------------------
const factsList = ref(null);
const blankFacts = ref(0);
/**
 * Counts the empty cells the facts' last row needs : its columns (three, two, one as the page
 * narrows) less the facts in it.
 */
function measureFacts() {
  const dl = factsList.value;
  if (!dl || !dl.offsetParent) return;
  const columns = getComputedStyle(dl).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
  const facts = dl.querySelectorAll(':scope > .af-job-fact:not(.af-job-fact-blank)').length;
  const blanks = (columns - (facts % columns)) % columns;
  if (blanks !== blankFacts.value) blankFacts.value = blanks;
}
// measured again when the grid changes width (its columns) and when its facts change
const factsObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureFacts) : null;
watch(factsList, (el, before) => {
  if (before) factsObserver?.unobserve(before);
  if (el) factsObserver?.observe(el);
});
onUpdated(measureFacts);
onBeforeUnmount(() => factsObserver?.disconnect());

// ------------------------------------------------------------------
// what the facts say
// ------------------------------------------------------------------
// what a job that needs attention gives to follow up (jobs.status_detail, JSON) : as YAML ; none when
// there is none or it cannot be read
const statusDetailYaml = computed(() => {
  const raw = props.job?.status_detail;
  if (!raw) return '';
  try {
    return YAML.stringify(JSON.parse(raw)).trimEnd();
  } catch {
    return '';
  }
});
// the playbook it ran, when it ran one
const jobPlaybook = computed(() => playbookOf(props.job));

// the hosts an ansible job ran on : its limit (--limit), else all of its inventories, else the
// localhost ansible falls back to without one ; null for any other job (AWX decides its own)
const jobHosts = computed(() => {
  const j = props.job;
  if (!j || (j.job_type && j.job_type != 'ansible')) return null;
  const list = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '').trim());
  // a re-run on the failed hosts : those hosts (its __limit__ is only an older RTE's)
  if (Array.isArray(j.extravars?.__limitHosts__) && j.extravars.__limitHosts__.length) {
    return { value: list(j.extravars.__limitHosts__), note: t('jobs.failedHostsNote') };
  }
  const limit = list(j.extravars?.__limit__);
  if (limit) return { value: limit, note: '' };
  const inventory = list(j.extravars?.__inventory__);
  if (inventory) return { value: inventory, note: t('jobs.allHosts') };
  return { value: 'localhost', note: t('jobs.implicit') };
});

// where a job came from : a re-run of another job (its __relaunchOf__), for its facts
const relaunchOrigin = computed(() => {
  const origin = props.job?.extravars?.__relaunchOf__;
  return origin && typeof origin === 'object' && origin.id ? origin : null;
});
// a re-run's scope : where it started again (the failed node, the failed hosts, else the first
// node) and what it had to run - the nodes the run it re-ran had still pending (all but those
// carried over) of the workflow's, the hosts it ran on again (named in its tooltip)
const rerunScope = computed(() => {
  const origin = relaunchOrigin.value;
  if (origin?.scope === 'failedHosts') {
    const hosts = Array.isArray(props.job?.extravars?.__limitHosts__) ? props.job.extravars.__limitHosts__ : [];
    return {
      from: t('jobs.rerunFromFailedHosts'),
      icon: 'server',
      label: t('jobs.rerunHosts'),
      text: hosts.length ? String(hosts.length) : '–',
      title: hosts.join(', '),
    };
  }
  const nodes = props.job?.awx_workflow?.nodes || [];
  const pending = nodes.filter((n) => !n.carried).length;
  return {
    from: origin?.scope === 'failedNode' ? t('jobs.rerunFromFailedNode') : t('jobs.rerunFromFirstNode'),
    icon: 'hourglass-half',
    label: t('jobs.pendingNodes'),
    text: nodes.length ? t('jobs.countOf', { n: pending, total: nodes.length }) : '–',
    title: '',
  };
});

// ------------------------------------------------------------------
// how long it ran : a clock for a job still running, its duration counting up every second
// ------------------------------------------------------------------
// (composables/useClock.js)
const now = useClock(() => !!(props.job?.start && !props.job?.end));

// start to end, or to now while it runs
const jobDuration = computed(() => {
  const j = props.job;
  if (!j?.start) return '–';
  // ended, or paused (standing still at its pause) : as the list says it
  if (j.end || j.ran_before_pause != null) return formatDuration(durationSeconds(j, now.value));
  // running : to now, without the time it was paused before
  return formatDuration(
    Math.max(0, Math.round((now.value - new Date(j.start)) / 1000) - (Number(j.paused_seconds) || 0)),
  );
});

// the trace's id to the clipboard
async function copyTrace() {
  try {
    await Helpers.copyToClipboard(props.job.trace_id);
    toast.success(t('common.copied'));
  } catch (err) {
    toast.error(t('common.copyFailed', { error: String(err?.message || err) }));
  }
}

// a job time in the user's time zone (Profile > Preferences)
function formatTime(time) {
  return Time.format(time);
}
// ------------------------------------------------------------------
// the votes on its approvals (GET /api/v2/job/:id sends them) : who, approve or reject, when, what
// they said, oldest first ; the approval's title beside each when the job waited more than once (a
// workflow's approval nodes, a multistep's approving steps)
// ------------------------------------------------------------------
const votes = computed(() => (Array.isArray(props.job?.votes) ? props.job.votes : []));
const severalApprovals = computed(() => new Set(votes.value.map((v) => v.round)).size > 1);
// a job waiting on an approval that needs several approvers : how many approved so far, shown
// beside the title, the section shown before the first vote too
// an approval whose timeout decided it (onTimeout) : approve or reject, said under the votes
const timedOut = computed(() => (props.job?.approval ? approvalProgress(props.job, null).timedOut : null));
// an approval of several stages : each stage, its approvers and where it stands, in order
const stages = computed(() => approvalStages(props.job));
const STAGE_STATE = {
  passed: { icon: 'circle-check', tone: 'af-vote-approve', key: 'jobs.stagePassed' },
  timeout: { icon: 'hourglass-end', tone: 'af-vote-approve', key: 'jobs.stageTimeout' },
  waiting: { icon: 'hourglass-half', tone: 'af-vote-waiting', key: 'jobs.stageWaiting' },
  rejected: { icon: 'circle-xmark', tone: 'af-vote-reject', key: 'jobs.stageRejected' },
  pending: { icon: 'clock', tone: 'af-vote-pending', key: 'jobs.stagePending' },
};
const waitingQuorum = computed(() => {
  if (props.job?.status !== 'approve') return null;
  const progress = approvalProgress(props.job, null);
  return progress.required > 1 ? progress : null;
});
</script>

<template>
  <!-- the job at a glance : its number and state, then what ran, who launched it, when and for
       how long -->
  <!-- a card as the graph's and the output's : the job's name and pills its header, the
       facts its body -->
  <div class="af-job-summary" :class="{ 'af-job-summary-collapsed': collapsed }">
    <div class="af-job-heading">
      <!-- hide or show the facts, as the graph's and the output's collapse : the header stays -->
      <button
        type="button"
        class="af-tool-btn af-tool-icon af-job-collapse"
        :title="collapsed ? t('jobs.showDetails') : t('jobs.hideDetails')"
        :aria-label="collapsed ? t('jobs.showDetails') : t('jobs.hideDetails')"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <FaIcon :icon="collapsed ? 'angle-down' : 'angle-up'" />
      </button>
      <!-- the job's icon, as the page's title (Job #404) has it -->
      <FaIcon icon="file-lines" class="af-job-heading-icon" />
      <h3 class="af-job-number">{{ job.form || t('jobs.jobTitle', { id: '#' + job.id }) }}</h3>
      <AppStatusPill :status="job.status" />
      <AppStatusPill :label="jobTypeName(job)" tone="grey" />
      <!-- a dry run : nothing was changed -->
      <AppStatusPill v-if="job.check_mode" :label="t('jobs.checkMode')" tone="amber" />
    </div>
    <!-- a job that needs attention : why, and what to follow up, seen even with the details folded -->
    <div
      v-if="job.status === 'warning' && job.status_message"
      class="alert alert-warning af-job-attention mt-2 mb-0"
      role="status"
    >
      <FaIcon icon="triangle-exclamation" class="me-2" /><span class="af-job-attention-message">{{
        job.status_message
      }}</span>
      <details v-if="statusDetailYaml" class="mt-2">
        <summary>{{ t('jobs.attentionDetail') }}</summary>
        <pre class="mb-0 mt-2 af-job-attention-detail">{{ statusDetailYaml }}</pre>
      </details>
    </div>
    <dl v-show="!collapsed" ref="factsList" class="af-job-facts">
      <!-- an ansible job : the hosts it ran on (its limit, else its inventories, else the
         implicit localhost) ; any other job : its form -->
      <div v-if="jobHosts" class="af-job-fact">
        <dt><FaIcon icon="server" />{{ t('jobs.hosts') }}</dt>
        <!-- one line : the hosts cut short when long, their note always seen -->
        <dd :title="jobHosts.value" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ jobHosts.value }}</span><span
            v-if="jobHosts.note"
            class="af-job-fact-note"
            >{{ jobHosts.note }}</span
          >
        </dd>
      </div>
      <!-- an RTE build : the image it builds and the builder it ran on, where a job's form is -->
      <template v-else-if="job.job_type == 'build'">
        <div class="af-job-fact">
          <dt><FaIcon icon="cube" />{{ t('jobs.rteName') }}</dt>
          <dd :title="job.target">{{ job.target || '–' }}</dd>
        </div>
        <div class="af-job-fact">
          <dt><FaIcon icon="hammer" />{{ t('jobs.rteBuilder') }}</dt>
          <dd :title="job.runner">{{ job.runner || '–' }}</dd>
        </div>
      </template>
      <div v-else class="af-job-fact">
        <dt><FaIcon icon="pen-to-square" />{{ t('jobs.form') }}</dt>
        <dd :title="job.form">{{ job.form || '–' }}</dd>
      </div>
      <!-- an AWX job : the job template it launched, and its job's number in AWX -->
      <div v-if="job.job_type == 'awx'" class="af-job-fact">
        <dt><FaIcon icon="scroll" />{{ t('jobs.template') }}</dt>
        <!-- the template cut short when long, its #id always seen -->
        <dd :title="job.target" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ job.target || '–' }}</span>
          <span v-if="job.awx_id" class="af-job-fact-note">
            <a
              v-if="job.runner_job_url"
              :href="job.runner_job_url"
              target="_blank"
              rel="noopener noreferrer"
              :title="t('jobs.openInRunner', { id: job.awx_id, product: jobTypeName(job) })"
              >#{{ job.awx_id }}<FaIcon icon="arrow-up-right-from-square" class="ms-1"
            /></a>
            <template v-else>#{{ job.awx_id }}</template>
          </span>
        </dd>
      </div>
      <!-- a workflow job : the workflow it ran, and how many nodes (where a playbook job's playbook is) -->
      <div v-else-if="job.job_type == 'workflow' && job.awx_workflow" class="af-job-fact">
        <dt><FaIcon icon="diagram-project" />{{ t('workflow.title') }}</dt>
        <!-- one line : the workflow cut short when long, its node count always seen -->
        <dd :title="job.awx_workflow.name" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ job.awx_workflow.name }}</span><span class="af-job-fact-note">{{
            t('workflow.nodes', { count: job.awx_workflow.nodes?.length || 0 })
          }}</span>
        </dd>
      </div>
      <div v-else-if="jobPlaybook" class="af-job-fact">
        <dt><FaIcon icon="scroll" />{{ t('jobs.playbook') }}</dt>
        <dd :title="jobPlaybook">{{ jobPlaybook }}</dd>
      </div>
      <!-- a job of a runner that runs each job in a container of its own : the image it ran in -->
      <div v-if="job.image" class="af-job-fact">
        <dt><FaIcon icon="cube" />{{ t('jobs.image') }}</dt>
        <dd :title="job.image">{{ job.image }}</dd>
      </div>
      <div class="af-job-fact">
        <dt><FaIcon icon="user" />{{ t('jobs.launchedBy') }}</dt>
        <!-- one line : the user cut short when long, how it signs in always seen -->
        <dd :title="job.user" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ job.user || '–' }}</span><span
            v-if="job.user_type"
            class="af-job-fact-note"
            >{{ job.user_type }}</span
          >
        </dd>
      </div>
      <!-- a re-run : the job it re-ran, where it started again, and what it had to run ; a row of
         its own under what ran, the times last -->
      <div v-if="relaunchOrigin" class="af-job-fact">
        <dt><FaIcon icon="redo" />{{ t('jobs.relaunchOf') }}</dt>
        <!-- its name (a re-run runs the same form), its number a link to it, as a template's AWX number -->
        <dd :title="job.form" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ job.form || '–' }}</span><span class="af-job-fact-note"
            ><a href="#" @click.prevent="emit('open', relaunchOrigin.id)">#{{ relaunchOrigin.id }}</a></span
          >
        </dd>
      </div>
      <div v-if="relaunchOrigin" class="af-job-fact">
        <dt><FaIcon icon="forward-step" />{{ t('jobs.rerunFrom') }}</dt>
        <dd>{{ rerunScope.from }}</dd>
      </div>
      <div v-if="relaunchOrigin" class="af-job-fact">
        <dt><FaIcon :icon="rerunScope.icon" />{{ rerunScope.label }}</dt>
        <dd :title="rerunScope.title">{{ rerunScope.text }}</dd>
      </div>
      <div class="af-job-fact">
        <dt><FaIcon icon="play" />{{ t('jobs.startTime') }}</dt>
        <dd>{{ job.start ? formatTime(job.start) : '–' }}</dd>
      </div>
      <div class="af-job-fact">
        <!-- a paused job : the moment it paused, named so -->
        <dt v-if="job.status === 'paused' && job.paused_at"><FaIcon icon="pause" />{{ t('jobs.pauseTime') }}</dt>
        <dt v-else><FaIcon icon="flag-checkered" />{{ t('jobs.endTime') }}</dt>
        <!-- a paused job : where it stopped, its pause's time -->
        <dd>{{ shownEnd(job) ? formatTime(shownEnd(job)) : '–' }}</dd>
      </div>
      <div class="af-job-fact">
        <dt><FaIcon icon="stopwatch" />{{ t('jobs.duration') }}</dt>
        <dd class="af-job-duration">{{ jobDuration }}</dd>
      </div>
      <!-- a re-run of another job : which one, and on what -->
      <!-- launched from a stored job : its name, a link to its page ; none when this user
         does not see it, or it was deleted since (the server sends none then) -->
      <div v-if="job.storedJob" class="af-job-fact">
        <dt><FaIcon icon="floppy-disk" />{{ t('settings.storedJobs.label') }}</dt>
        <dd :title="job.storedJob.name">
          <router-link :to="`/jobs/stored/${job.storedJob.id}`">{{ job.storedJob.name }}</router-link>
        </dd>
      </div>
      <div v-if="job.job_type == 'multistep' && job.subjobs?.length" class="af-job-fact">
        <dt><FaIcon icon="layer-group" />{{ t('jobs.steps') }}</dt>
        <dd>{{ job.subjobs.length }}</dd>
      </div>
      <!-- a traced job (OpenTelemetry) : its trace's id, to look it up in Jaeger or Grafana Tempo -->
      <div v-if="job.trace_id" class="af-job-fact">
        <dt><FaIcon icon="bars-staggered" />{{ t('jobs.trace') }}</dt>
        <dd :title="job.trace_id" class="af-job-fact-split">
          <span class="af-job-fact-text">{{ job.trace_id }}</span><span class="af-job-fact-note"
            ><a
              href="#"
              role="button"
              :title="t('jobs.copyTrace')"
              :aria-label="t('jobs.copyTrace')"
              @click.prevent="copyTrace"
              ><FaIcon icon="copy" /></a
          ></span>
        </dd>
      </div>
      <!-- the last row's empty cells : their lines drawn as the others' -->
      <div v-for="i in blankFacts" :key="'blank' + i" class="af-job-fact af-job-fact-blank" aria-hidden="true" />
    </dl>
    <!-- the votes on its approvals, under the facts : one line each, its comment after it -->
    <div v-if="!collapsed && (votes.length || waitingQuorum || timedOut || stages.length)" class="af-job-votes">
      <!-- an approval of several stages : the chain, each stage where it stands -->
      <template v-if="stages.length">
        <div class="af-job-votes-title"><FaIcon icon="list-ol" />{{ t('jobs.approvalStages') }}</div>
        <ol class="af-job-stages">
          <li v-for="s in stages" :key="s.index">
            <FaIcon :icon="STAGE_STATE[s.state].icon" :class="STAGE_STATE[s.state].tone" />
            <span class="fw-semibold">{{ s.title }}</span>
            {{ t(STAGE_STATE[s.state].key) }}
            <span v-if="s.required > 1" class="af-job-fact-note">{{
              t('jobs.countOf', { n: s.approvals, total: s.required })
            }}</span>
            <span class="af-job-vote-comment">{{ s.approvers }}</span>
          </li>
        </ol>
      </template>
      <div class="af-job-votes-title">
        <FaIcon icon="check-to-slot" />{{ t('jobs.votes')
        }}<span v-if="waitingQuorum && !stages.length" class="af-job-fact-note">{{
          t('jobs.countOf', { n: waitingQuorum.approvals, total: waitingQuorum.required })
        }}</span>
      </div>
      <ul v-if="votes.length || timedOut">
        <li v-for="v in votes" :key="v.id">
          <FaIcon
            :icon="v.vote === 'approve' ? 'circle-check' : 'circle-xmark'"
            :class="v.vote === 'approve' ? 'af-vote-approve' : 'af-vote-reject'"
          />
          <span class="fw-semibold">{{ v.user }}</span>
          <!-- a delegate through a group or a role : which, as the job's output says it -->
          <span v-if="v.on_behalf_of && v.on_behalf_via" class="af-job-fact-note">({{ v.on_behalf_via }})</span>
          {{ v.vote === 'approve' ? t('jobs.voteApproved') : t('jobs.voteRejected') }}
          <!-- a delegate's vote : for whom it was cast -->
          <span v-if="v.on_behalf_of">{{ t('jobs.voteFor', { name: v.on_behalf_of }) }}</span>
          <span v-if="severalApprovals && v.title" class="af-job-fact-note">{{ v.title }}</span>
          <span class="af-job-vote-time">{{ formatTime(v.created_at) }}</span>
          <span v-if="v.comment" class="af-job-vote-comment">{{ v.comment }}</span>
        </li>
        <!-- no one decided : its timeout did -->
        <li v-if="timedOut">
          <FaIcon icon="hourglass-end" :class="timedOut === 'approve' ? 'af-vote-approve' : 'af-vote-reject'" />
          {{ timedOut === 'approve' ? t('jobs.timedOutApproved') : t('jobs.timedOutRejected') }}
        </li>
      </ul>
    </div>
  </div>
</template>
