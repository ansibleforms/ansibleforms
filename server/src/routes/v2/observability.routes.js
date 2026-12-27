import express from 'express';
const router = express.Router();
import resourcesController from '../../controllers/v2/resources.controller.js';
import topologyController from '../../controllers/v2/topology.controller.js';
import summaryController from '../../controllers/v2/summary.controller.js';
import networkController from '../../controllers/v2/network.controller.js';
import storageController from '../../controllers/v2/storage.controller.js';
import usageHistoryController from '../../controllers/v2/usageHistory.controller.js';

// The Observability pages' own reads, under /api/v2/system beside the maintenance tasks : the mount
// applies authobj + checkObservabilityMiddleware (see app.js), as they only read ; the tasks, which are
// changed too, keep the settings' guard (system.routes.js).

// the instance at a glance (Observability > Overview > Summary)
router.get('/summary', summaryController.get);
// what the server uses of its processor and memory (Observability > Resources > Compute, Memory)
router.get('/resources', resourcesController.get);
// the controller nodes, the runners and the builders (Observability > Overview > Topology)
router.get('/topology', topologyController.get);

// the hours of the processor and the memory, the HTTP requests the server gets and makes, and what
// each persistent folder holds (Observability > Resources)
router.get('/resources/hours', usageHistoryController.resourceHours);
router.get('/network', networkController.get);
router.get('/network/hours', usageHistoryController.requestHours);
router.get('/network/requests', usageHistoryController.requestNames);
router.get('/storage', storageController.get);

export default router;
