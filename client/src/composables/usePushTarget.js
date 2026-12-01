/******************************************************************/
/*                                                                */
/*  usePushTarget : the designer's Push of content still local    */
/*  (in no repository yet), and the forms' Push among several     */
/*  repositories : the shared dialog (AppPushTargetDialog) that   */
/*  asks where, the repositories' New dialog over it (a new       */
/*  repository of the section's usage), its clone awaited, then   */
/*  the section's own push into the one chosen (lib/pushTarget.js)*/
/*                                                                */
/******************************************************************/
import { ref, computed } from 'vue';
import axios from 'axios';
import { toast } from 'vue-sonner';
import { useI18n } from 'vue-i18n';
import getSettings from '@/config/settings';

/**
 * The Push dialog of the designer.
 *
 * Args:
 *   deps (object): {
 *     canCreateRepositories (Ref<boolean>): whether the user may make a repository (its New
 *       repository offered),
 *   }.
 *
 * Returns:
 *   object: { pushTarget, pushTargetBusy, repoDialog, repoDialogSettings, openPushTarget,
 *     onPushTarget, onPushTargetAll, onPushTargetNew, onRepoCreated }.
 */
export function usePushTarget({ canCreateRepositories }) {
  const { t } = useI18n();

  // the dialog open : { section, title, help, repositories, selected, canCreate, pushAll, usage,
  // name (a new repository's name preset), autoPush (pushed once its new repository is cloned),
  // push (name) => Promise, pushEvery () => Promise } ; null : closed
  const pushTarget = ref(null);
  // a new repository's clone, or a push, under way : the dialog waits
  const pushTargetBusy = ref(false);
  // the repositories' New dialog (Settings > Repositories), its usage preset and not to change here
  const repoDialog = ref(null);
  const repoDialogSettings = computed(() => {
    const repositories = getSettings(t).repositories;
    const inventories = pushTarget.value?.section === 'Inventories';
    return {
      ...repositories,
      // the inventories' says what it makes : a new inventory (a repository, named as the section)
      ...(inventories ? { label: t('designer.formInventory'), labelPlural: t('designer.inventories') } : {}),
      fields: repositories.fields.map((f) => (f.step === 'usage' ? { ...f, readonly: true } : f)),
    };
  });

  /**
   * Opens the push dialog.
   *
   * Args:
   *   target (object): what it pushes (pushTarget's shape, without the defaults).
   */
  function openPushTarget(target) {
    pushTarget.value = {
      title: t('designer.pushTarget.title'),
      help: '',
      repositories: [],
      selected: '',
      canCreate: false,
      pushAll: false,
      autoPush: false,
      name: '',
      ...target,
    };
  }

  /**
   * Pushes into the repository chosen in the dialog : the section's own push, the dialog closed once
   * it is done (it stays open, its choice kept, when it failed).
   *
   * Args:
   *   name (string): the repository.
   */
  async function onPushTarget(name) {
    const target = pushTarget.value;
    if (!target || !name) return;
    pushTargetBusy.value = true;
    try {
      const done = await target.push(name);
      if (done !== false && pushTarget.value === target) pushTarget.value = null;
    } finally {
      pushTargetBusy.value = false;
    }
  }

  /** The forms' Push all, from the dialog. */
  async function onPushTargetAll() {
    const target = pushTarget.value;
    if (!target?.pushEvery) return;
    pushTarget.value = null;
    await target.pushEvery();
  }

  /** The dialog's New repository : the repositories' New dialog, the section's usage preset. */
  function onPushTargetNew() {
    const target = pushTarget.value;
    if (!target || !canCreateRepositories.value) return;
    repoDialog.value?.newItem({ [target.usage]: true, ...(target.name ? { name: target.name } : {}) });
  }

  /**
   * The new repository is created : once cloned, it is chosen in the dialog (a local inventory is
   * pushed into it at once : the repository is that inventory) ; a clone that failed is said.
   *
   * Args:
   *   name (string): the repository's name.
   */
  async function onRepoCreated(name) {
    const target = pushTarget.value;
    pushTargetBusy.value = true;
    try {
      for (let i = 0; i < 60; i++) {
        let status;
        try {
          status = (await axios.get(`/api/v2/repository/${encodeURIComponent(name)}`)).data?.status;
        } catch {
          status = null;
        }
        if (status === 'success') {
          // the dialog closed meanwhile : nothing more to do
          if (!target || pushTarget.value !== target) return;
          target.repositories = [...new Set([...target.repositories, name])];
          target.selected = name;
          if (target.autoPush) {
            pushTargetBusy.value = false;
            await onPushTarget(name);
          }
          return;
        }
        if (status === 'failed') {
          // the content stays local
          toast.error(t('designer.pushTarget.cloneFailed', { name }));
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      pushTargetBusy.value = false;
    }
  }

  return {
    pushTarget,
    pushTargetBusy,
    repoDialog,
    repoDialogSettings,
    openPushTarget,
    onPushTarget,
    onPushTargetAll,
    onPushTargetNew,
    onRepoCreated,
  };
}

export default usePushTarget;
