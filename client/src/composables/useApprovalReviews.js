/******************************************************************/
/*                                                                */
/*  The runners or the builders that asked to join and wait for   */
/*  approval : the notice above their list (AppNotice), and their */
/*  review (AppRunnerApproval) - the notice clicked, one after    */
/*  the other, until none is left or the dialog is closed ; a     */
/*  name clicked, that one alone. Both lists' pages use it        */
/*  (admin/runners.vue, admin/builders.vue).                      */
/*                                                                */
/******************************************************************/
import { ref } from 'vue';
import axios from 'axios';
import { useLiveEvent } from '@/composables/useLiveEvent';

/**
 * Those waiting for approval, and the one being reviewed.
 *
 * Args:
 *   url (string): the api's list they are in.
 *   list (Ref): the page's list (AppAdminMulti), read again when one is decided or changes.
 *
 * Returns:
 *   object: { pending, reviewing, loadPending, reviewAll, reviewOne, closeReview, decided }.
 */
export function useApprovalReviews(url, list) {
  const pending = ref([]);
  const reviewing = ref(null);
  const inTurn = ref(false);

  /** Reads those that asked to join and wait for approval. */
  async function loadPending() {
    const res = await axios.get(url).catch(() => null);
    pending.value = (res?.data?.records || []).filter((r) => Number(r.pending));
  }

  /** Opens the review of the first one waiting, the others to follow once it is decided. */
  function reviewAll() {
    if (!pending.value.length) return;
    inTurn.value = true;
    reviewing.value = pending.value[0];
  }

  /**
   * Opens the review of one (its name clicked), alone.
   *
   * Args:
   *   r (object): the runner or the builder.
   */
  function reviewOne(r) {
    inTurn.value = false;
    reviewing.value = r;
  }

  /** Closes the review : the ones left wait. */
  function closeReview() {
    reviewing.value = null;
    inTurn.value = false;
  }

  /**
   * After an approval or a rejection : the notice and the list read again, and the next one waiting
   * reviewed when they are reviewed in turn.
   */
  async function decided() {
    reviewing.value = null;
    await loadPending();
    list.value?.loadItems();
    if (inTurn.value && pending.value.length) reviewing.value = pending.value[0];
    else inTurn.value = false;
  }

  // one changed elsewhere (asked to join, approved, its socket up or down) : the notice and the
  // list both read again ; the list not while a dialog of it is open (loadItems(false))
  useLiveEvent('runners', async () => {
    await loadPending();
    list.value?.loadItems(false);
  });

  return { pending, reviewing, loadPending, reviewAll, reviewOne, closeReview, decided };
}

export default useApprovalReviews;
