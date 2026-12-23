<script setup>
import { toast } from 'vue-sonner';
import Profile from '@/lib/Profile';
import axios from 'axios';
import getSettings from '@/config/settings';
import { useI18n } from 'vue-i18n';

const { t, locale } = useI18n();
const settings = computed(() => getSettings(t));
import Helpers from '@/lib/Helpers';
import { timeAgo } from '@/lib/timeAgo';
import { useAppStore } from '@/stores/app';
import { useApprovalReviews } from '@/composables/useApprovalReviews';

// a runner receives the credentials of the jobs it runs : only an admin changes one (the
// server refuses the others), a user with settings access sees and tests them
const store = useAppStore();

const authenticated = ref(false);
const tests = ref({});
const list = ref(null);

// ─── the runners waiting for approval : a notice above the list ───────────────
// (the list leaves them out, settings.runners.rowFilter) : the first thing on the page, never on
// some page of the list
const { pending, reviewing, loadPending, reviewAll, reviewOne, closeReview, decided } = useApprovalReviews(
  '/api/v2/runner/',
  list,
);

// what each one said of itself (rteHub.askToJoin), read once per row
const info = (r) => {
  try {
    return JSON.parse(r?.pending_info || '{}') || {};
  } catch {
    return {};
  }
};
/**
 * A runner waiting for approval in a few words : its host, its IP address, its mode, its address
 * (inbound), its fingerprint and when it asked, each as key and value ; its version is in the
 * review dialog (it does not decide an approval : an RTE of another contract cannot ask to join).
 * When it asked reads as a phrase (asked 17 minutes ago), its full date and time on hover.
 *
 * Args:
 *   r (object): the runner.
 *
 * Returns:
 *   Array<object>: { key, value, title? }, those it has.
 */
function details(r) {
  const i = info(r);
  return [
    { key: t('settings.runners.pendingHost'), value: i.host },
    { key: t('settings.runners.pendingIp'), value: i.ip },
    { key: t('settings.runners.rteMode'), value: i.mode && t(`settings.runners.rteMode_${i.mode}`) },
    { key: t('settings.fields.uri'), value: i.url },
    // compared character by character with the installer's : in a fixed-width font
    { key: t('settings.runners.pendingFingerprint'), value: i.fingerprint, mono: true },
    // when it asked : a phrase (asked 17 minutes ago), not key: value ; its date on hover
    {
      key: 'since',
      text: r.pending_since && t('settings.runners.pendingAgo', { when: ago(r.pending_since) }),
      value: r.pending_since,
      title: r.pending_since && Helpers.formatServerDate(r.pending_since),
    },
  ].filter((d) => d.value);
}

// now, again every 30 seconds : "a while ago" keeps up while the page is open
const now = ref(Date.now());
const clock = setInterval(() => (now.value = Date.now()), 30000);
onBeforeUnmount(() => clearInterval(clock));

// a moment as a while ago, in the language shown
const ago = (value) => timeAgo(value, locale.value, now.value);

async function test_connection(item) {
  if (item) {
    if (!tests.value[item.id]) {
      try {
        tests.value[item.id] = t('admin.testing');
        const result = await axios.post(`/api/v2/runner/${item.id}/check`, {});
        toast.success(result.data.result);
      } catch (err) {
        toast.error(Helpers.parseAxiosResponseError(err, t('admin.connectionFailed')));
      } finally {
        delete tests.value[item.id];
      }
    } else {
      toast.warning(t('admin.testInProgress'));
    }
  }
}

onMounted(async () => {
  authenticated.value = !!(await Profile.load());
  if (!authenticated.value) {
    return;
  }
  await loadPending();
});
</script>
<template>
  <AppSettingsPage>
    <AppAdminMulti
      v-if="authenticated"
      :settings="settings.runners"
      @test="test_connection"
      :busyItems="tests"
      :apiVersion="2"
      :readOnly="!store.isAdmin"
      ref="list"
    >
      <!-- the runners waiting for approval : a notice above the list ; a click on it reviews them one
           after the other, on a name that one -->
      <template #aboveCard>
        <AppNotice
          v-if="pending.length"
          :title="t('settings.runners.waitingNotice', { count: pending.length }, pending.length)"
          :hint="t('settings.runners.waitingHint', pending.length)"
          :items="pending.map((r) => ({ key: r.id, r }))"
          clickable
          @open="reviewAll()"
        >
          <template #item="{ item: { r } }">
            <a href="#" class="fw-semibold" @click.prevent.stop="reviewOne(r)" @keydown.enter.stop>{{ r.name }}</a>
          </template>
          <template #detail="{ item: { r } }">
            <template v-for="(d, n) in details(r)" :key="d.key"
              ><template v-if="n"> · </template
              ><span :title="d.title || undefined"
                ><template v-if="d.text">{{ d.text }}</template
                ><template v-else
                  >{{ d.key }}: <span :class="{ 'font-monospace': d.mono }">{{ d.value }}</span></template
                ></span
              ></template
            >
          </template>
        </AppNotice>
      </template>
    </AppAdminMulti>
    <AppRunnerApproval
      v-if="reviewing"
      :key="reviewing.id"
      :runner="reviewing"
      @close="closeReview()"
      @decided="decided"
    />
  </AppSettingsPage>
</template>
