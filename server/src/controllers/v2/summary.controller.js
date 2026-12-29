import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeSummary } from '../../lib/summary.js';

// GET /api/v2/system/summary : the instance at a glance (Observability > Overview > Summary) ; ?since is
// when the user's day started, for the jobs of today, or the period picked ; with ?until too, one that is
// over : the jobs that ended in it.
const get = async function (req, res) {
  try {
    res.json(RestResult.single(await describeSummary(req?.user?.user || {}, req.query.since, req.query.until)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedSummary'), helpers.getError(err)));
  }
};

export default { get };
