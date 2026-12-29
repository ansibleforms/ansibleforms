import { read } from './insights.controller.js';
import { deliveriesKeptSince, describeHostChanges, describeHostFailures, describeDeliveries } from '../../lib/insightLists.js';

// GET /api/v2/system/host-changes : what the jobs changed, a row per job and host
const hostChanges = read(describeHostChanges, 'health.failedHostChanges');
// GET /api/v2/system/host-failures : what failed on the hosts, a row per job and host
const hostFailures = read(describeHostFailures, 'health.failedHostFailures');
// GET /api/v2/system/notifications : the notifications sent, and those that were not
const notifications = read(describeDeliveries, 'health.failedDeliveries', deliveriesKeptSince);

export default { hostChanges, hostFailures, notifications };
