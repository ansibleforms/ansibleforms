<script setup>
/******************************************************************/
/*                                                                */
/*  Import backup : the backups page's dialog that brings in a    */
/*  .tar.gz a backup's Download gave, here or on another host,    */
/*  as a new backup (POST /api/v2/backup/import). Import stays    */
/*  off until a file is chosen ; the description is optional      */
/*  (the archive's own is kept without one).                      */
/*                                                                */
/*  @emits:                                                       */
/*      imported: Object - the new backup, as the server gives it */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { ref, computed } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import Helpers from '@/lib/Helpers.js';

const emit = defineEmits(['imported', 'close']);
const { t } = useI18n();

// the archive chosen ; null : none yet
const file = ref(null);
// the description it gets ; empty : the archive's own
const description = ref('');
// the upload under way, its progress in percent (null : not uploading)
const progress = ref(null);
const busy = computed(() => progress.value !== null);
// Import : a file chosen, nothing under way
const canImport = computed(() => !!file.value && !busy.value);

/**
 * Keeps the file the field gives (its first one).
 *
 * Args:
 *   event (Event): the file field's change.
 */
function pick(event) {
  file.value = event?.target?.files?.[0] || null;
}

/**
 * Uploads the archive ; the server's message in a toast, then the dialog closes on success. A
 * refusal (not a backup, too large) keeps it open, with the server's reason in the toast.
 */
async function importBackup() {
  if (!canImport.value) return;
  const form = new FormData();
  // the description first : read before the file, which can be gigabytes
  if (description.value.trim()) form.append('description', description.value.trim());
  form.append('file', file.value);
  progress.value = 0;
  try {
    const result = await axios.post('/api/v2/backup/import', form, {
      onUploadProgress: (e) => {
        if (e.total) progress.value = Math.round((e.loaded * 100) / e.total);
      },
    });
    toast.success(result.data?.message || t('admin.backups.imported'));
    emit('imported', result.data);
    emit('close');
  } catch (err) {
    toast.error(Helpers.parseAxiosResponseError(err, t('admin.backups.importFailed')));
  } finally {
    progress.value = null;
  }
}
</script>
<template>
  <BsModal size="md" icon="file-import" :closable="!busy" @close="emit('close')">
    <template #title>{{ t('settings.backups.import') }}</template>
    <template #default>
      <label class="form-label fw-bold" for="af-backup-import-file">{{ t('admin.backups.importFile') }}</label>
      <BsInputFileRaw
        name="file"
        uid="af-backup-import-file"
        icon="box-archive"
        accept=".tar.gz,.tgz,application/gzip"
        :readonly="busy"
        :progress="progress ?? undefined"
        @change="pick"
      />
      <div class="form-text">{{ t('admin.backups.importFileHelp') }}</div>
      <label class="form-label fw-bold mt-3" for="af-backup-import-description">{{
        t('settings.fields.description')
      }}</label>
      <!-- its left icon, as every typed input of a dialog (BsInput's markup) -->
      <div class="input-group">
        <span class="input-group-text text-gray-500"><FaIcon icon="info-circle" :fixedwidth="true" /></span>
        <input
          id="af-backup-import-description"
          v-model="description"
          class="form-control"
          type="text"
          :disabled="busy"
        />
      </div>
      <div class="form-text">{{ t('admin.backups.importDescriptionHelp') }}</div>
    </template>
    <template #footer>
      <BsButton :icon="busy ? 'spinner' : 'file-import'" :spin="busy" :disabled="!canImport" @click="importBackup()">{{
        t('settings.backups.import')
      }}</BsButton>
    </template>
  </BsModal>
</template>
