import express from 'express';
const router = express.Router();
import approvalDelegationController from '../../controllers/v2/approvalDelegation.controller.js';

// Settings > Access > Delegations : every approval delegation (models/approvalDelegation.model.js)
router.get('/', approvalDelegationController.find);
router.post('/', approvalDelegationController.create);
router.get('/:id', approvalDelegationController.findById);
router.put('/:id', approvalDelegationController.update);
router.delete('/:id', approvalDelegationController.delete);

export default router
