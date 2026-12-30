import { read } from './insights.controller.js';
import { describeRepositories, operationsKeptSince } from '../../lib/repositoryHistory.js';
import { decisionsKeptSince, deliveriesKeptSince, describeApprovals, describeDeliveries, describeHostChanges, describeHostFailures } from '../../lib/insightLists.js';

// GET /api/v2/system/host-changes : what the jobs changed, a row per job and host
const hostChanges = read(describeHostChanges, 'health.failedHostChanges');
// GET /api/v2/system/host-failures : what failed on the hosts, a row per job and host
const hostFailures = read(describeHostFailures, 'health.failedHostFailures');
// GET /api/v2/system/approvals : the approvals decided, by whom and after how long
const approvals = read(describeApprovals, 'health.failedApprovals', decisionsKeptSince);
// GET /api/v2/system/notifications : the notifications sent, and those that were not
const notifications = read(describeDeliveries, 'health.failedDeliveries', deliveriesKeptSince);
// GET /api/v2/system/repositories : the pulls and pushes of the repositories
const repositories = read(describeRepositories, 'health.failedRepositories', operationsKeptSince);

export default { hostChanges, hostFailures, approvals, notifications, repositories };
