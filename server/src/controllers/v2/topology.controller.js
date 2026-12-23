import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeTopology } from '../../lib/topology.js';

// GET /api/v2/system/topology : the controller nodes, the runners and the builders, and how each is
// connected (Observability > Overview > Topology) ; with ?fresh=true, every runner is asked again first
// (the page's Refresh), with ?fresh=<id> that one only (a dialog's Test connection).
const get = async function (req, res) {
  try {
    res.json(RestResult.single(await describeTopology(req.query.fresh === 'true' || Number(req.query.fresh) || false)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedTopology'), helpers.getError(err)));
  }
};

export default { get };
