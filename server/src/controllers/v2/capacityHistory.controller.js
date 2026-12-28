import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { validInstant } from './audit.controller.js';
import { describeCapacityHours } from '../../lib/capacityHistory.js';

// GET /api/v2/system/capacity/hours : the runners and the builders by the hour, since ?from (an ISO moment)
const hours = async function (req, res) {
  const { from } = req.query;
  if (!validInstant(from)) return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  try {
    res.json(RestResult.single(await describeCapacityHours(from)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedCapacity'), helpers.getError(err)));
  }
};

export default { hours };
