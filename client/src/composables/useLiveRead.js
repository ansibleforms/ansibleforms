/******************************************************************/
/*                                                                */
/*  What a dashboard shows (Compute, Memory, Runners, Network,    */
/*  Storage) : read as the page opens, and again after a while as */
/*  long as it is seen, or as soon as it is seen again.           */
/*                                                                */
/******************************************************************/
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { toast } from 'vue-sonner';
import axios from 'axios';
import Profile from '@/lib/Profile';
import Helpers from '@/lib/Helpers';

/**
 * Reads a dashboard's data, again and again. Nothing is read again while the page is in a hidden tab ; one
 * opened in a hidden tab does read, so it is there when it is seen.
 *
 * Args:
 *   url (string|Function): where it is read, or () => it when it changes ; with ?fresh=true when asked for by Refresh.
 *   options (object): { failedText, () => what is said when it cannot be read ; everyMs, (data) => how
 *     long until it is read again, none : only by Refresh }.
 *
 * Returns:
 *   object: authenticated, data (null until read), failed (the last reading), load (fresh => reads it again now).
 */
export function useLiveRead(url, { failedText, everyMs = null }) {
  const authenticated = ref(false);
  const data = ref(null);
  let timer = null;
  let gone = false;
  // a failure is said once, not at each reading until the server answers again ; Refresh always says it
  const failed = ref(false);
  // each reading its number : only the last one asked for is shown
  let asked = 0;
  // one was due while the page was in a hidden tab
  let missed = false;

  /**
   * Reads the data.
   *
   * Args:
   *   fresh (boolean): the server measures again first (Refresh), else what it has.
   */
  async function load(fresh = false) {
    clearTimeout(timer);
    const mine = ++asked;
    missed = document.hidden && !!everyMs && !!data.value;
    if (!missed) {
      try {
        const res = await axios.get(typeof url === 'function' ? url() : url, { params: fresh ? { fresh: true } : {} });
        if (mine !== asked || gone) return;
        data.value = res.data.result ?? res.data;
        failed.value = false;
      } catch (err) {
        if (mine !== asked || gone) return;
        if (fresh || !failed.value) toast.error(Helpers.parseAxiosResponseError(err, failedText()));
        failed.value = true;
      }
    }
    if (everyMs && !gone && mine === asked) timer = setTimeout(() => load(), everyMs(data.value));
  }
  onMounted(async () => {
    authenticated.value = !!(await Profile.load());
    if (authenticated.value && !gone) await load();
  });
  const seen = () => !document.hidden && missed && load();
  document.addEventListener('visibilitychange', seen);
  onBeforeUnmount(() => {
    gone = true;
    document.removeEventListener('visibilitychange', seen);
    clearTimeout(timer);
  });

  return { authenticated, data, failed, load };
}
