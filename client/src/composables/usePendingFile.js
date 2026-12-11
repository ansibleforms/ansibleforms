/******************************************************************/
/*                                                                */
/*  usePendingFile : a section's new file, the same in every      */
/*  section of the designer : listed in its explorer at once,     */
/*  open and marked as changed, written only by Save ; its red ×  */
/*  or Undo drops it, nothing written. One at a time : opening    */
/*  another file (its changes dropped, asked first) drops it.     */
/*                                                                */
/******************************************************************/
import { ref } from 'vue';

/**
 * A section's new file, not written yet.
 *
 * Returns:
 *   object: { pending (ref : { path, ...extra } or null), start, drop, is, withPending }.
 */
export function usePendingFile() {
  // the new file : its path, and what the section keeps with it (the files written with it)
  const pending = ref(null);

  /**
   * Starts a new file : listed and open, written by Save.
   *
   * Args:
   *   path (string): its path, as the explorer lists it.
   *   extra (object, optional): what the section keeps with it.
   */
  const start = (path, extra = {}) => {
    pending.value = { ...extra, path };
  };

  /** Drops the new file : nothing written. */
  const drop = () => {
    pending.value = null;
  };

  /**
   * Whether a path is the new file's.
   *
   * Args:
   *   path (string): the path.
   *
   * Returns:
   *   boolean: true for the new file.
   */
  const is = (path) => !!pending.value && !!path && pending.value.path === path;

  /**
   * The paths an explorer lists : the section's files, and the new one.
   *
   * Args:
   *   paths (string[]): the files there.
   *
   * Returns:
   *   string[]: those, with the new file's path when it is not one of them.
   */
  const withPending = (paths) =>
    pending.value && !paths.includes(pending.value.path) ? [...paths, pending.value.path] : paths;

  return { pending, start, drop, is, withPending };
}

export default usePendingFile;
