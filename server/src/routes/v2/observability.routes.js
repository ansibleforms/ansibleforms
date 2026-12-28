import express from 'express';
import capacityHistoryController from '../../controllers/v2/capacityHistory.controller.js';
const router = express.Router();
import resourcesController from '../../controllers/v2/resources.controller.js';
import capacityController from '../../controllers/v2/capacity.controller.js';
import topologyController from '../../controllers/v2/topology.controller.js';
import summaryController from '../../controllers/v2/summary.controller.js';

// the runners and the builders by the hour (Observability > Connections)
router.get('/capacity/hours', capacityHistoryController.hours);

// The Observability pages' own reads, under /api/v2/system beside the maintenance tasks : the mount
// applies authobj + checkObservabilityMiddleware (see app.js), as they only read ; the tasks, which are
// changed too, keep the settings' guard (system.routes.js).

// the instance at a glance (Observability > Overview > Summary)
router.get('/summary', summaryController.get);
// what the server uses of its processor, memory and disk (Observability > Overview > Resources)
router.get('/resources', resourcesController.get);
// the jobs each runner runs out of its slots, and those waiting (the observability's runners)
router.get('/capacity', capacityController.get);
// the controller nodes, the runners and the builders (Observability > Overview > Topology)
router.get('/topology', topologyController.get);

export default router;
