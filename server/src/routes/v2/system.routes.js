import express from 'express';
const router = express.Router();
import systemTaskController from '../../controllers/v2/systemTask.controller.js';
import resourcesController from '../../controllers/v2/resources.controller.js';
import topologyController from '../../controllers/v2/topology.controller.js';
import summaryController from '../../controllers/v2/summary.controller.js';

// The mount already applies authobj + checkSettingsMiddleware (see app.js) : the app's own
// maintenance tasks are the admin settings' business, as the Status page they sit beside. A task
// is the app's own : only when it runs is changed, as a setting (its cron's variable, or a runner
// hub loop's seconds, written as Settings > System > General writes, refused while
// ALLOW_ENV_EDIT=0) ; and it may be run once now, recorded as a scheduled run (Run now on its page).
router.get('/tasks', systemTaskController.list);
router.get('/tasks/:key', systemTaskController.get);
router.put('/tasks/:key/schedule', systemTaskController.saveSchedule);
router.post('/tasks/:key/run', systemTaskController.run);

// the instance at a glance (Settings > Overview > Summary)
router.get('/summary', summaryController.get);
// what the server uses of its processor, memory and disk (Settings > Overview > Resources)
router.get('/resources', resourcesController.get);
// the controller nodes, the runners and the builders (Settings > Overview > Topology)
router.get('/topology', topologyController.get);

export default router;
