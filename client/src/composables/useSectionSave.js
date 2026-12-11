/******************************************************************/
/*                                                                */
/*  useSectionSave : what the designer's sections do the same way */
/*  when they save a file read whole (the categories' and the     */
/*  constants' files, useKeyFiles ; an execution environments' file, */
/*  AppEeImages) : the file sent back with the hash it was read  */
/*  with, refused when it changed meanwhile (another tab, a       */
/*  pull) ; and the question before a save that takes entries out */
/*  of it.                                                        */
/*                                                                */
/******************************************************************/
import axios from 'axios';
import { useI18n } from 'vue-i18n';
import { askConfirm } from '@/lib/confirmPrompt';

/**
 * Whether a file's save was refused because the file changed since it was read (another tab, a
 * pull) : the server's 409 of its hash.
 *
 * Args:
 *   e (Error): the axios error.
 *
 * Returns:
 *   boolean: true for that refusal.
 */
export const changedMeanwhile = (e) =>
  e?.response?.status === 409 && /changed meanwhile/.test(String(e.response.data?.error || ''));

/**
 * The saves of the files a section reads whole.
 *
 * Returns:
 *   object: { putHashed, sendHashed, confirmRemovals }.
 */
export function useSectionSave() {
  const { t } = useI18n();

  /**
   * Saves a file's text with the hash it was read with (PUT) ; a file changed meanwhile is said so,
   * by its name.
   *
   * Args:
   *   url (string): the address of the save.
   *   body (object): { text, hash } : the text, and the hash it was read with.
   *   params (object): the address's query (which file).
   *   label (string): the file, as the user reads it in the message.
   *
   * Returns:
   *   Promise<object>: the server's answer.
   *
   * Raises:
   *   Error: the file changed meanwhile (designer.keyFiles.changedMeanwhile) ; any other refusal as
   *     it came.
   */
  function putHashed(url, body, params, label) {
    return sendHashed('put', url, body, params, label);
  }

  /**
   * Asks before a save that takes entries out of a file : the question, its names under it.
   *
   * Args:
   *   gone (string[]): the names taken out.
   *   question (string): the question, translated.
   *   title (string): the dialog's title, translated.
   *
   * Returns:
   *   Promise<boolean>: false when the user said no.
   */
  function confirmRemovals(gone, question, title) {
    return askConfirm(question, { title, icon: 'trash', details: [gone.join(', ')] });
  }

  /**
   * Sends a file's save or delete with the hash it was read with (any method) ; a file changed
   * meanwhile is said so, by its name, as putHashed says it.
   *
   * Args:
   *   method (string): 'post', 'put' or 'delete'.
   *   url (string): the address.
   *   body (object|null): what is sent (post, put) ; null for a delete.
   *   params (object): the address's query (a delete's path and hash).
   *   label (string): the file, as the user reads it in the message.
   *
   * Returns:
   *   Promise<object>: the server's answer.
   *
   * Raises:
   *   Error: the file changed meanwhile ; any other refusal as it came.
   */
  async function sendHashed(method, url, body, params, label) {
    try {
      return method === 'delete'
        ? await axios.delete(url, { params })
        : await axios[method](url, body, params ? { params } : undefined);
    } catch (e) {
      if (changedMeanwhile(e)) throw new Error(t('designer.keyFiles.changedMeanwhile', { file: label }), { cause: e });
      throw e;
    }
  }

  return { putHashed, sendHashed, confirmRemovals };
}

export default useSectionSave;
