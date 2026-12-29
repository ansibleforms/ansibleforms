import express from 'express';
const router = express.Router();
import jobControllerv2 from '../../controllers/v2/job.controller.js';
import uploadController from '../../controllers/v2/upload.controller.js';

// get approvals count
router.get('/approvals', jobControllerv2.findApprovals);
// the paused jobs' count (the header's bell)
router.get('/paused', jobControllerv2.findPaused);
// the jobs' count by status (the jobs menu)
router.get('/counts', jobControllerv2.countJobs);
// the jobs list a page at a time, what its Select all ticks, and what a column's menu offers
router.get('/list', jobControllerv2.listJobs);
router.get('/list/selectable', jobControllerv2.listSelectable);
router.get('/list/values/:column', jobControllerv2.listValues);
// upload file
router.post('/upload',uploadController.upload)
// whether a form's check toggle gives a dry run (before /:id)
router.get('/check-mode', jobControllerv2.getCheckMode);
// a form's usual time, success rate and last runs (before /:id)
router.get('/form-history', jobControllerv2.getFormHistory);
// get a job
router.get('/:id', jobControllerv2.getJob);
// a workflow job's node : its variables and its artifacts
router.get('/:id/node/:nodeId', jobControllerv2.getWorkflowNode);
// a playbook job's structured events (its grid, timeline and recap)
router.get('/:id/events', jobControllerv2.getJobEvents);
// one event with its whole result : a host's line of the output clicked
router.get('/:id/events/:order', jobControllerv2.getJobEvent);
// get raw form data for a job
router.get('/:id/rawformdata', jobControllerv2.getRawFormData);
// download a job
router.get('/:id/download', jobControllerv2.download);
// delete a job
router.delete('/:id', jobControllerv2.deleteJob);
// launch job
router.post('/', jobControllerv2.launch);
// abort a job
router.post('/:id/abort/', jobControllerv2.abortJob);
// pause a running workflow or playbook job after its current step, and resume it
router.post('/:id/pause/', jobControllerv2.pauseJob);
router.post('/:id/resume/', jobControllerv2.resumeJob);
// what a relaunch can be besides a full one (the failed hosts of an ended job)
router.get('/:id/relaunch-options', jobControllerv2.getRelaunchOptions);
// relaunch a job
router.post('/:id/relaunch/', jobControllerv2.relaunchJob);
// approve a job, with an optional comment ({ comment })
router.post('/:id/approve/', jobControllerv2.approveJob);
// reject a job, with an optional comment ({ comment })
router.post('/:id/reject/', jobControllerv2.rejectJob);
// the votes on a job's approvals : who, approve or reject, when, what they said
router.get('/:id/votes', jobControllerv2.getJobVotes);
// get all jobs
router.get('/', jobControllerv2.findAllJobs);


export default router
