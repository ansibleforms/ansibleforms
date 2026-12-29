/******************************************************************/
/*                                                                */
/*  What an audit entry says was done, in words : its action, and */
/*  what it was done on after it (Runner updated: rte). Shared by */
/*  the audit log and a user's Activity tab.                      */
/*                                                                */
/*  What it was done on is left out where it only repeats the     */
/*  row : the user who signed in, or the action's own word, which */
/*  the server writes when the request names nothing (lock, env). */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import Time from '@/lib/Time';

// the outcomes, and their words
const OUTCOMES = {
  success: 'audit.outcomeSuccess',
  failure: 'audit.outcomeFailure',
  denied: 'audit.outcomeDenied',
};

const wordsOf = (text) =>
  String(text)
    .toLowerCase()
    .split(/[./_-]/)
    .filter(Boolean);

/**
 * What an entry was done on, as its row shows it.
 *
 * Args:
 *   entry (object): the entry (action, target, actor).
 *
 * Returns:
 *   string: its name, #42 for an id ; '' when there is none, or it only repeats the row.
 */
export function auditTarget({ action, target, actor }) {
  const raw = String(target ?? '').trim();
  if (!raw || raw === actor) return '';
  const said = new Set(wordsOf(action ?? ''));
  if (wordsOf(raw).every((word) => said.has(word))) return '';
  // an id (a backup's 14 digits are its name)
  if (/^\d{1,10}$/.test(raw)) return `#${raw}`;
  try {
    // a name read from an address (Add%20user)
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The words of a search, as the server looks for them : in small letters, without the colon after
 * an action (Runner updated: rte) nor the name of the clock, which every time has.
 *
 * Args:
 *   text (string): what was typed.
 *
 * Returns:
 *   string[]: the words, each once.
 */
export function searchWords(text) {
  const now = new Date();
  // summer and winter have different names
  const clock = [0, 6].map((month) => Time.zoneName(new Date(now.getFullYear(), month, 1), Time.zone()).toLowerCase());
  const words = text
    .toLowerCase()
    .split(/[\s：]+/)
    .map((word) => word.replace(/:+$/, ''));
  return [...new Set(words)].filter((word) => word && !clock.includes(word));
}

/**
 * The words of the audit entries.
 *
 * Returns:
 *   object: { actionLabel (an action in words, as the filters name it ; the stored action when it
 *     has none), actionText (an entry's action and what it was done on), outcomeText (an outcome's
 *     word ; as it is when it is not known), searchParams (a search as the server takes it) }.
 */
export function useAuditAction() {
  const { t, te } = useI18n();
  const actionLabel = (action) => {
    if (!action) return '';
    const key = 'audit.actionLabels.' + String(action).replace(/[.-]/g, '_');
    return te(key) ? t(key) : action;
  };
  const actionText = (entry) => {
    const target = auditTarget(entry);
    const action = actionLabel(entry.action);
    return target ? t('audit.actionOn', { action, target }) : action;
  };
  const outcomeText = (outcome) => (Object.hasOwn(OUTCOMES, outcome) ? t(OUTCOMES[outcome]) : String(outcome ?? ''));

  /**
   * A search as the server takes it : it holds the actions and the outcomes as they are stored,
   * so each word comes with those whose label has it.
   *
   * Args:
   *   text (string): what was typed.
   *   actions (string[]): the actions recorded.
   *
   * Returns:
   *   object: search, meanings, timezone and dateFormat ; none for no words.
   */
  function searchParams(text, actions) {
    const words = searchWords(text);
    if (!words.length) return {};
    const labels = actions.map((action) => ({ action, label: actionLabel(action).toLowerCase() }));
    const names = (list) => list.map(({ action }) => action).join(' ');
    const meanings = {};
    for (const word of words) {
      const having = labels.filter(({ label }) => label.includes(word));
      const others = labels.filter(({ label }) => !label.includes(word));
      meanings[word] = {
        // the shorter list : a letter or two are in most of them, and an address has its limits
        ...(having.length > others.length ? { actionsExcept: names(others) } : { actions: names(having) }),
        outcomes: Object.keys(OUTCOMES)
          .filter((outcome) => outcomeText(outcome).toLowerCase().includes(word))
          .join(' '),
        // who did it when nobody did
        ...(t('audit.system').toLowerCase().includes(word) ? { system: true } : {}),
      };
    }
    return {
      search: words.join(' '),
      meanings: JSON.stringify(meanings),
      timezone: Time.zone(),
      dateFormat: Time.datePattern(),
    };
  }

  return { actionLabel, actionText, outcomeText, searchParams };
}
