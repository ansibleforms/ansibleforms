/******************************************************************/
/*                                                                */
/*  Pause and resume of a job (7.10.0) : which jobs can pause, and */
/*  what their Pause button says. A workflow job of its own pauses */
/*  after its current step (node), a playbook on an AnsibleForms   */
/*  runner (RTE) after its current task. AWX, AAP, Ascender,       */
/*  Semaphore, Rundeck and Jenkins jobs keep Abort only, and so    */
/*  does a multistep (deprecated).                                 */
/*                                                                */
/******************************************************************/

/**
 * Whether a job can pause, by its type : a workflow job of its own (not a node of another), or a
 * playbook on an AnsibleForms runner.
 *
 * Args:
 *   job (object): { job_type, parent_id, runner_kind }.
 *
 * Returns:
 *   boolean: true when it can.
 */
export function canPauseType(job) {
  if (!job) return false;
  if (job.job_type === 'workflow') return !job.parent_id;
  return job.job_type === 'ansible' && job.runner_kind === 'rte';
}

/**
 * Whether a job's Pause button shows now : it can pause, it runs, and neither a pause nor an abort
 * is asked of it yet.
 *
 * Args:
 *   job (object): the job (its page's, or the form's running one).
 *
 * Returns:
 *   boolean: true when Pause is offered.
 */
export function pauseOffered(job) {
  return canPauseType(job) && job.status === 'running' && !Number(job.pause_requested) && !Number(job.abort_requested);
}

/**
 * The i18n key of a job's Pause button : after the current step (a workflow), or task (a playbook).
 *
 * Args:
 *   job (object): the job.
 *
 * Returns:
 *   string: form.pauseAfterStep or form.pauseAfterTask.
 */
export function pauseLabelKey(job) {
  return job?.job_type === 'workflow' ? 'form.pauseAfterStep' : 'form.pauseAfterTask';
}
