import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import Log from '../../models/log.model.js';
import { auditKeptSince, describeAudit, describeLog } from '../../lib/logSummaries.js';
import { read } from './insights.controller.js';

// a moment on the server's clock, as the page sends a day of the log and an hour of it
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/;

// GET /api/v2/audit/summary : what the audit log of a period comes to, by hour
const audit = read(describeAudit, 'audit.failedGet', auditKeptSince);

/**
 * GET /api/v2/log/summary : what the server log of some days comes to, by hour.
 *
 * Args:
 *   req (object): the request ; query.from, where they start, and query.to, where they end (now
 *     without it), each YYYY-MM-DDTHH:mm on the server's clock.
 *   res (object): the response ; 400 for a time that is none.
 */
const log = async function (req, res) {
  const { from, to } = req.query;
  const valid = (value) => Log.isDate(LOCAL_TIME.exec(value)?.[1]);
  // (one given twice is a list)
  const texts = typeof from === 'string' && (to === undefined || typeof to === 'string');
  if (!texts || !valid(from) || (to !== undefined && !valid(to))) {
    return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  }
  try {
    res.json(RestResult.single(await describeLog(from.slice(0, 10), to)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'resources.failedGetLog'), helpers.getError(err)));
  }
};

export default { audit, log };
