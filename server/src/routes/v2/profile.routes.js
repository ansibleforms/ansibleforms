import express from 'express';
const router = express.Router();
import userController from '../../controllers/v2/user.controller.js';
import apiTokenController from '../../controllers/v2/apiToken.controller.js';
import approvalDelegationController from '../../controllers/v2/approvalDelegation.controller.js';
import { authRateLimit } from '../../lib/authRateLimit.js';
// the routes that check a password or hand out a token : the same ceiling per address as the
// sign-in (lib/authRateLimit.js), a count of their own ; reading the profile is not limited. A
// wrong current password also counts toward the account lockout (user.controller.js)
const limiter = authRateLimit();
// Retrieve profile
router.get('/', userController.find);
// Profile > Account : the user's own row, groups and roles, as the lists of Settings > Access
router.get('/account', userController.findAccount);
// the user's own description and email (a local account's ; an LDAP or SSO user's description)
router.patch('/account', userController.updateAccount);
// Update password
router.put('/', limiter, userController.changePassword);
// the user's api tokens : made from this session, listed, revoked (#1068)
router.get('/tokens', apiTokenController.findMine);
router.post('/tokens', limiter, apiTokenController.create);
router.delete('/tokens/:sid', limiter, apiTokenController.revokeMine);
// Profile > Approvals : the user's approval delegations, and those to them
router.get('/delegations', approvalDelegationController.findMine);
router.post('/delegations', approvalDelegationController.createMine);
router.delete('/delegations/:id', approvalDelegationController.deleteMine);
// the names of the app's roles, which a delegation to a role picks from
router.get('/roles', approvalDelegationController.roleNames);

export default router
