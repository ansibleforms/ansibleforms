import express from 'express';
import capacityHistoryController from '../../controllers/v2/capacityHistory.controller.js';
const router = express.Router();
import insightListsController from '../../controllers/v2/insightLists.controller.js';
import resourcesController from '../../controllers/v2/resources.controller.js';
import capacityController from '../../controllers/v2/capacity.controller.js';
import topologyController from '../../controllers/v2/topology.controller.js';
import insightsController from '../../controllers/v2/insights.controller.js';
import summaryController from '../../controllers/v2/summary.controller.js';
import networkController from '../../controllers/v2/network.controller.js';
import storageController from '../../controllers/v2/storage.controller.js';
import usageHistoryController from '../../controllers/v2/usageHistory.controller.js';

// the runners and the builders by the hour (Observability > Connections)
router.get('/capacity/hours', capacityHistoryController.hours);

// The Observability pages' own reads, under /api/v2/system beside the maintenance tasks : the mount
// applies authobj + checkObservabilityMiddleware (see app.js), as they only read ; the tasks, which are
// changed too, keep the settings' guard (system.routes.js).

// the runs of the last days and how they ended, by hour and form
router.get('/form-runs', insightsController.formRuns);
// the instance at a glance (Observability > Overview > Summary)
router.get('/summary', summaryController.get);
// what the server uses of its processor and memory (Observability > Resources > Compute, Memory)
router.get('/resources', resourcesController.get);
// the jobs each runner runs out of its slots, and those waiting (the observability's runners)
router.get('/capacity', capacityController.get);
// the controller nodes, the runners and the builders (Observability > Overview > Topology)
router.get('/topology', topologyController.get);
// what the jobs changed and what failed on which host, and the notifications sent (Observability >
// Insights)
router.get('/host-changes', insightListsController.hostChanges);
router.get('/host-failures', insightListsController.hostFailures);
router.get('/approvals', insightListsController.approvals);
router.get('/notifications', insightListsController.notifications);
// the pulls and pushes of the repositories (Observability > Connections)
router.get('/repositories', insightListsController.repositories);

// the hours of the processor and the memory, the HTTP requests the server gets and makes, and what
// each persistent folder holds (Observability > Resources)
router.get('/resources/hours', usageHistoryController.resourceHours);
router.get('/network', networkController.get);
router.get('/network/hours', usageHistoryController.requestHours);
router.get('/network/requests', usageHistoryController.requestNames);
router.get('/storage', storageController.get);

export default router;
