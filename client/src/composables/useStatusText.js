/******************************************************************/
/*                                                                */
/*  A job's status in words, as its pill says it (AppStatusPill)  */
/*  and as the menu of a Status column lists it.                  */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

/**
 * A status in words.
 *
 * Args:
 *   status (string): the job's status (AWX's too).
 *   i18n (object): { t, te } of vue-i18n.
 *
 * Returns:
 *   string: its label ; one without a translation (AWX's own words) capitalized as the others, ''
 *     for none.
 */
export function statusWords(status, { t, te }) {
  if (!status) return '';
  for (const key of [`jobs.statusLabel.${status}`, `jobs.menu.${status}`]) if (te(key)) return t(key);
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * The words of the statuses, in the language shown.
 *
 * Returns:
 *   Function: (status) => its label (statusWords).
 */
export function useStatusText() {
  const i18n = useI18n();
  return (status) => statusWords(status, i18n);
}
