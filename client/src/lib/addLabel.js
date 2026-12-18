/******************************************************************/
/*                                                                */
/*  A list's Add button's words ("Add user", "Add Runner") : the  */
/*  list's own when its language says them otherwise than the     */
/*  shared "Add {item}" (a noun's gender, case or article),       */
/*  looked up under settings.common.addLabel.<titleKey> ; the     */
/*  noun in a sentence's case unless it is a proper noun ; a      */
/*  capital first, also where the language puts the noun first.   */
/*  The list (AppAdminMulti) and its grey button while the page   */
/*  loads (AppSkeleton) say the same.                             */
/*                                                                */
/******************************************************************/
import { inSentence } from '@/lib/inSentence';

/**
 * A list's Add button's words.
 *
 * Args:
 *   i18n (object): { t, te, locale } - vue-i18n's functions and the user's language (a string).
 *   list (object): { label, titleKey, properNoun } - the list's noun (translated), its key for its
 *     own words, whether the noun keeps its capital (Runner).
 *
 * Returns:
 *   string: the button's words.
 */
export function addButtonLabel({ t, te, locale }, { label, titleKey, properNoun }) {
  const key = titleKey && `settings.common.addLabel.${titleKey}`;
  const own = key && te && te(key, locale) ? t(key) : null;
  const words = own || t('settings.common.addItem', { item: properNoun ? label : inSentence(label, locale) });
  return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
}

export default { addButtonLabel };
