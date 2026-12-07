/******************************************************************/
/*                                                                */
/*  useSectionSave : what the designer's sections do the same way */
/*  when they save a file read whole (the categories' and the     */
/*  constants' files, useKeyFiles ; an execution environments' file, */
/*  AppRteImages) : the file sent back with the hash it was read  */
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
 *   object: { putHashed, confirmRemovals }.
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
  async function putHashed(url, body, params, label) {
    try {
      return await axios.put(url, body, { params });
    } catch (e) {
      if (changedMeanwhile(e)) throw new Error(t('designer.keyFiles.changedMeanwhile', { file: label }), { cause: e });
      throw e;
    }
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

  return { putHashed, confirmRemovals };
}

export default useSectionSave;
