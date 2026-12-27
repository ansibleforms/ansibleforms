import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeStorage } from '../../lib/storage.js';

// GET /api/v2/system/storage : the size of each persistent folder (Observability > Resources > Storage) ;
// with ?fresh=true, measured again first (the page's Refresh).
const get = async function (req, res) {
  try {
    res.json(RestResult.single(await describeStorage(req.query.fresh === 'true')));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedStorage'), helpers.getError(err)));
  }
};

export default { get };
