<script setup>
/******************************************************************/
/*                                                                */
/*  Restore an earlier version : the one dialog every Designer    */
/*  section with files opens for what is open (a playbook, a vars */
/*  file, an inventory's file, a workflow, an execution environment).*/
/*  Its versions in a dropdown (its git history in a repository,  */
/*  its snapshots in a local folder), the one picked compared     */
/*  with the text open line by line (AppTextDiff), and Restore,   */
/*  which hands its text to the section : put in the editor,      */
/*  unsaved, for Save (and Push in a repository).                 */
/*                                                                */
/*  @props:                                                       */
/*      versions: Array - { id, date, author (null : a local      */
/*         snapshot), subject, current (the text saved now) }     */
/*      source: String - 'git' or 'local' (the help line's words) */
/*      current: String - the text open                           */
/*      load: Function - async (id) => { content, whole (true :   */
/*         a whole file shown, not one to restore) }              */
/*      busy: Boolean - the section is busy                       */
/*                                                                */
/*  @emits:                                                       */
/*      restore: String - the version's text                      */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import dayjs from 'dayjs';

const props = defineProps({
  versions: { type: Array, default: () => [] },
  source: { type: String, default: 'git' },
  current: { type: String, default: '' },
  load: { type: Function, required: true },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['restore', 'close']);
const { t } = useI18n();

// ─── the versions ─────────────────────────────────────────────────────────────
// a subject longer than this is cut in the dropdown (its option stays one line)
const SUBJECT_MAX = 60;

/**
 * A version as the dropdown names it : its date, who made it (a local snapshot's none), what its
 * commit says, and whether it is the text saved now.
 *
 * Args:
 *   v (object): the version.
 *
 * Returns:
 *   string: its label.
 */
function labelOf(v) {
  const subject = v.subject && v.subject.length > SUBJECT_MAX ? `${v.subject.slice(0, SUBJECT_MAX)}…` : v.subject;
  const parts = [dayjs(v.date).format('YYYY-MM-DD HH:mm'), v.author || t('designer.versions.localSnapshot')];
  if (subject) parts.push(subject);
  if (v.current) parts.push(t('designer.versions.saved'));
  return parts.join(' · ');
}
const options = computed(() => props.versions.map((v) => ({ value: v.id, label: labelOf(v) })));

// the one picked : the newest whose text is not the one saved now (else the newest)
const picked = ref((props.versions.find((v) => !v.current) || props.versions[0] || {}).id || '');

// ─── the version's text ───────────────────────────────────────────────────────
// read when it is picked ; a whole file (no entry of the name in it) is shown, not restored
const text = ref('');
const whole = ref(false);
const loading = ref(false);
const error = ref('');
// the last read asked : an answer to one picked before it is dropped
let asked = 0;
watch(
  picked,
  async (id) => {
    text.value = '';
    whole.value = false;
    error.value = '';
    if (!id) return;
    const mine = ++asked;
    loading.value = true;
    try {
      const out = await props.load(id);
      if (mine !== asked) return;
      text.value = out?.content ?? '';
      whole.value = !!out?.whole;
    } catch (e) {
      if (mine === asked)
        error.value = e?.response?.data?.error || e?.response?.data?.message || e?.message || String(e);
    } finally {
      if (mine === asked) loading.value = false;
    }
  },
  { immediate: true },
);

// the help line under the dropdown : where the versions come from
const help = computed(() =>
  props.source === 'local' ? t('designer.versions.helpLocal') : t('designer.versions.helpGit'),
);
// Restore : a version read, one to restore (no whole file), nothing under way
const canRestore = computed(() => !!picked.value && !loading.value && !error.value && !whole.value && !props.busy);
</script>
<template>
  <BsModal icon="trash-arrow-up" @close="emit('close')">
    <template #title>{{ t('designer.versions.title') }}</template>
    <template #default>
      <BsInput
        :isFloating="false"
        type="select"
        icon="clock-rotate-left"
        v-model="picked"
        :values="options"
        name="restoreVersion"
        :label="t('designer.versions.label')"
        :disabled="busy"
        :emptyText="t('designer.versions.none')"
        :help="help"
      />
      <div class="mt-3">
        <label class="form-label fw-bold">{{ t('designer.versions.changes') }}</label>
        <div v-if="loading" class="text-muted">{{ t('designer.loading') }}</div>
        <div v-else-if="error" class="text-danger">{{ t('designer.versions.loadFailed', { error }) }}</div>
        <template v-else-if="picked">
          <div v-if="whole" class="text-muted mb-2">{{ t('designer.versions.wholeFile') }}</div>
          <!-- what Restore changes in the text open : the text open before, the version after
               (a whole file is shown as it is, against nothing) -->
          <AppTextDiff :before="whole ? '' : current" :after="text" :emptyText="t('designer.versions.same')" />
        </template>
      </div>
    </template>
    <template #footer>
      <BsButton icon="trash-arrow-up" :disabled="!canRestore" @click="emit('restore', text)">{{
        t('designer.restore')
      }}</BsButton>
    </template>
  </BsModal>
</template>
