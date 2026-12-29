/******************************************************************/
/*                                                                */
/*  The server's log on its page : the colour of each level, and  */
/*  a request's id as its line shows it. The entries are the      */
/*  server's (server/src/lib/logEntries.js).                      */
/*                                                                */
/******************************************************************/
import { PILL } from '@/lib/tableCells';

// the levels, the most severe first (server/src/lib/logger.js : syslog's, and deprecated, which
// ranks with a warning), each with its pill's colour
export const LEVELS = {
  emerg: PILL.red,
  alert: PILL.red,
  crit: PILL.red,
  error: PILL.red,
  warning: PILL.amber,
  deprecated: PILL.orange,
  // the ordinary ones : the more they matter, the stronger
  notice: PILL.blue,
  info: PILL.cyan,
  debug: PILL.grey,
};

/**
 * A request's id as its line shows it : the first part of a long one (a UUID), whole otherwise.
 *
 * Args:
 *   id (string): the id.
 *
 * Returns:
 *   string: what is shown.
 */
export function shortRequest(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? id.slice(0, 8) : id;
}
