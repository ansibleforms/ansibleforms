<script setup>
/******************************************************************/
/*                                                                */
/*  A form's history, as a card over the form, like its extravars : */
/*  how long the form usually takes, how often it succeeds, and   */
/*  its last runs, each leading to its job. Read when it is shown, */
/*  and again when a run launched from the page changes status.   */
/*                                                                */
/*  The runs are those the user may see ; none, and no link to    */
/*  the jobs, for a role without them (showJobs).                 */
/*                                                                */
/*  @props:                                                       */
/*      form: String - the form's name                            */
/*      status: String - the status of the run launched from the  */
/*              page, '' without one                              */
/*                                                                */
/*  @emit:                                                        */
/*      close: its × clicked                                      */
/*                                                                */
/******************************************************************/
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import axios from 'axios';
import AppStatusPill from '@/components/AppStatusPill.vue';
import Helpers from '@/lib/Helpers';
import { successShare, usualTime } from '@/lib/formHistory';
import { isOwnJob } from '@/lib/jobNotifications';
import Time from '@/lib/Time';
import { jobsPath } from '@/lib/jobsPath';
import { durationSeconds, formatDuration } from '@/lib/jobTime';
import { timeAgo } from '@/lib/timeAgo';
import { useAppStore } from '@/stores/app';

const props = defineProps({
  form: { type: String, required: true },
  status: { type: String, default: '' },
});
defineEmits(['close']);
const { t, locale } = useI18n();
const store = useAppStore();

const history = ref(null);
const error = ref('');
// the read asked last : the answer of one before (another form's) is dropped
let asked = 0;

const seesJobs = computed(() => store.profile?.options?.showJobs !== false);
const neverRan = computed(() => {
  const h = history.value;
  return !!h && h.usual === null && !h.runs && !h.last.length;
});

/**
 * Reads the form's history. The one shown stays while it is read again.
 */
async function load() {
  const mine = ++asked;
  error.value = '';
  try {
    const res = await axios.get(`/api/v2/job/form-history?form=${encodeURIComponent(props.form)}`);
    if (mine === asked) history.value = res.data;
  } catch (err) {
    if (mine === asked) error.value = Helpers.parseAxiosResponseError(err, t('formHistory.failedLoad'));
  }
}

watch(
  [() => props.form, () => props.status],
  ([form], [before]) => {
    // another form on the same page : its own history
    if (form !== before) history.value = null;
    load();
  },
  { immediate: true },
);
onBeforeUnmount(() => (asked += 1));
</script>

<template>
  <div class="af-output-panel af-form-history">
    <div class="af-data-head">
      <span class="af-data-title"><FaIcon icon="clock-rotate-left" />{{ t('formHistory.title') }}</span>
      <div class="af-data-tools">
        <router-link
          v-if="seesJobs && history?.last.length"
          :to="{ path: jobsPath(null), query: { search: form } }"
          class="af-tool-btn text-decoration-none"
          ><FaIcon icon="list" />{{ t('formHistory.seeAll') }}</router-link
        >
        <button type="button" class="af-tool-btn af-tool-icon" :aria-label="t('common.close')" @click="$emit('close')">
          <FaIcon icon="xmark" />
        </button>
      </div>
    </div>
    <div class="af-form-history-body">
      <div v-if="error" class="text-danger">{{ error }}</div>
      <FaIcon v-else-if="!history" icon="spinner" spin />
      <div v-else-if="neverRan" class="text-body-secondary">{{ t('formHistory.empty') }}</div>
      <template v-else>
        <dl class="af-form-history-figures">
          <dt>{{ t('formHistory.usual') }}</dt>
          <dd>{{ usualTime(history.usual, t) }}</dd>
          <dt>{{ t('formHistory.success') }}</dt>
          <dd>{{ successShare(history, t) }}</dd>
        </dl>
        <template v-if="seesJobs && history.last.length">
          <div class="af-form-history-title">{{ t('formHistory.last') }}</div>
          <div class="af-form-history-runs">
            <router-link v-for="run in history.last" :key="run.id" :to="`/jobs/${run.id}`" class="af-form-history-run">
              <span><AppStatusPill :status="run.status" /></span>
              <span :title="Time.format(run.start)">{{ timeAgo(run.start, locale) }}</span>
              <span class="text-body-secondary">{{ formatDuration(durationSeconds(run), { short: true }) }}</span>
              <!-- who, for another user's -->
              <span class="text-body-secondary">{{ isOwnJob(run, store.profile) ? '' : run.user }}</span>
            </router-link>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.af-form-history {
  margin-bottom: 1rem;
}
.af-form-history-body {
  padding: 0.875rem 1rem;
  /* the extravars' grey (.af-data-body), the page's own text */
  background: var(--af-bg-light-subtle-color);
}
// the two figures : a line each, its name and then its value
.af-form-history-figures {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 0.75rem;
  margin: 0;
  dt {
    font-weight: normal;
    color: var(--bs-secondary-color);
  }
  dd {
    margin: 0;
    font-weight: 600;
  }
}
.af-form-history-title {
  margin: 0.875rem 0 0.25rem;
  color: var(--bs-secondary-color);
}
// the runs : their status, when, how long and who in columns ; a whole line leads to its job
.af-form-history-runs {
  display: grid;
  grid-template-columns: auto auto auto 1fr;
  margin: 0 -0.5rem;
}
.af-form-history-run {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  column-gap: 1.5rem;
  padding: 0.25rem 0.5rem;
  border-radius: var(--bs-border-radius);
  color: var(--bs-body-color);
  text-decoration: none;
  white-space: nowrap;
  &:hover {
    background-color: var(--bs-tertiary-bg);
  }
  > :last-child {
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
