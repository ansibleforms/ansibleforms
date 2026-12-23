/******************************************************************/
/*                                                                */
/*  A moment as a while ago, in the language shown (2 minutes     */
/*  ago, yesterday) : when a runner asked to join, when it was    */
/*  last seen.                                                    */
/*                                                                */
/******************************************************************/

/**
 * A moment as a while ago.
 *
 * Args:
 *   value (string): a date as the api gives it (ISO, UTC).
 *   locale (string): the user's language.
 *   now (number): the present, in milliseconds.
 *
 * Returns:
 *   string: the words, '' for what is no date.
 */
export function timeAgo(value, locale, now = Date.now()) {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  if (Number.isNaN(seconds)) return '';
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const steps = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 30],
  ];
  let amount = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(amount) < size) return rtf.format(unit === 'second' ? Math.min(amount, 0) : amount, unit);
    amount = Math.round(amount / size);
  }
  return rtf.format(amount, 'month');
}

export default { timeAgo };
