/******************************************************************/
/*                                                                */
/*  A job's status in words, as its pill says it (AppStatusPill)  */
/*  and as the menu of a Status column lists it.                  */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';

/**
 * The words of the statuses, in the language shown.
 *
 * Returns:
 *   Function: (status) => its label ; one without a translation (AWX's own words) capitalized as
 *     the others, '' for none.
 */
export function useStatusText() {
  const { t, te } = useI18n();
  return (status) => {
    if (!status) return '';
    for (const key of [`jobs.statusLabel.${status}`, `jobs.menu.${status}`]) if (te(key)) return t(key);
    return status.charAt(0).toUpperCase() + status.slice(1);
  };
}
