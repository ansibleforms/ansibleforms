/******************************************************************/
/*                                                                */
/*  What the History button of a form says : its usual time in    */
/*  words, and how many of its runs succeed.                      */
/*                                                                */
/******************************************************************/

/**
 * A form's usual time in words, to the minute : it is an estimate, seconds would say too much.
 *
 * Args:
 *   seconds (number|null): the usual time.
 *   t (function): vue-i18n's translate function.
 *
 * Returns:
 *   string: < 1 minute, about 6 min, about 1 h 20 min ; an en dash while unknown.
 */
export function usualTime(seconds, t) {
  if (seconds === null || seconds === undefined) return '–';
  if (seconds < 60) return t('formHistory.lessThanMinute');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('formHistory.aboutMinutes', { m: minutes });
  const h = Math.floor(minutes / 60);
  return minutes % 60 ? t('formHistory.aboutTime', { h, m: minutes % 60 }) : t('formHistory.aboutHours', { h });
}

/**
 * How many of a form's runs succeed : the share, and the runs it is of.
 *
 * Args:
 *   history (object): the form's history, { runs, succeeded, days (the days jobs are kept, 0 for ever) }.
 *   t (function): vue-i18n's translate function.
 *
 * Returns:
 *   string: 97% (32 of 33 runs succeeded in the last 90 days), without the days when jobs are kept
 *     for ever ; an en dash without a run.
 */
export function successShare({ runs, succeeded, days }, t) {
  if (!runs) return '–';
  // never 100% while one failed, nor 0% while one succeeded
  let share = Math.round((succeeded * 100) / runs);
  if (share === 100 && succeeded < runs) share = 99;
  if (share === 0 && succeeded > 0) share = 1;
  return days
    ? t('formHistory.share', { share, succeeded, runs, n: days })
    : t('formHistory.shareEver', { share, succeeded, runs });
}
