import express from 'express';
const router = express.Router();
import projectFilesController from '../../controllers/v2/projectFiles.controller.js';
import Middleware from '../../lib/middleware.js';

// the workflows' names (a workflow form's workflow), before /:kind/... takes the path
router.get('/workflows/names', projectFilesController.workflowNames);
// the designer's playbooks, vars files, inventories and workflows : :kind is one of them ; each
// kind written only with its own role option (allowPlaybookDesign, allowWorkflowDesign, ...)
router.get('/:kind', projectFilesController.list);
router.get('/:kind/file', projectFilesController.read);
// a file's earlier versions (its git history, or its local snapshots) and the text of one
router.get('/:kind/versions', projectFilesController.versions);
router.get('/:kind/version', projectFilesController.version);
router.put('/:kind/file', Middleware.checkFileDesignMiddleware, projectFilesController.save);
router.post('/:kind/file', Middleware.checkFileDesignMiddleware, projectFilesController.create);
router.delete('/:kind/file', Middleware.checkFileDesignMiddleware, projectFilesController.remove);
// local content moved into a repository of its usage (an inventory, a playbook, a vars file, a
// workflow file), before its push
router.post('/:kind/adopt', Middleware.checkFileDesignMiddleware, projectFilesController.adopt);
// commit and push the kind's repository
router.post('/:kind/push', Middleware.checkFileDesignMiddleware, projectFilesController.push);

export default router
