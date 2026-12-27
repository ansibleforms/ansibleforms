import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { validInstant } from './audit.controller.js';
import { keptSince, describeStatistics } from '../../lib/insights.js';

/**
 * A handler of one of the observability's reads of the last days : ?from is the period's start and ?to
 * its end, ISO moments. The answer says since when everything is kept too (since).
 *
 * Args:
 *   describe (Function): (user, from, to) => what the page shows (lib/insights.js).
 *   failed (string): the key of what is said when it cannot be read.
 *   kept (Function): (user) => since when everything it shows is kept.
 *
 * Returns:
 *   Function: the express handler.
 */
export const read = (describe, failed, kept = keptSince) => async function (req, res) {
  const { from, to } = req.query;
  if (!validInstant(from) || !validInstant(to)) return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  try {
    const user = req?.user?.user || {};
    const [shown, since] = await Promise.all([describe(user, from, to), kept(user)]);
    res.json(RestResult.single({ ...shown, since }));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, failed), helpers.getError(err)));
  }
};

// GET /api/v2/system/statistics : the runs, how many succeeded and how long they took, by form
const statistics = read(describeStatistics, 'health.failedStatistics');

export default { statistics };
