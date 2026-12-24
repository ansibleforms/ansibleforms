/******************************************************************/
/*                                                                */
/*  What a user may do with a job : the rules behind a job's      */
/*  buttons (its page's title line, its row's menu in the list)   */
/*                                                                */
/*  Drawn from the job's row and the signed-in user alone (the    */
/*  profile : username, type, roles, options ; the token's own    */
/*  user carries them all), so the start-up screen               */
/*  (AppLoadingScreen) decides the same as the job's page         */
/*  (pages/jobs.vue) before the app has started : both draw       */
/*  AppJobActions, which asks here.                               */
/*                                                                */
/*  The server checks every action again ; these only keep a      */
/*  button away from who would be refused.                        */
/*                                                                */
/******************************************************************/

/**
 * Whether the user is an admin : the store's flag (State.refreshAuthenticated) or, before the
 * app has set it, the admin role of the profile (the same token's user).
 *
 * Args:
 *   profile (object|null): the signed-in user, { roles }.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true for an admin.
 */
export function isAdminUser(profile, admin = false) {
  return !!admin || (Array.isArray(profile?.roles) && profile.roles.includes('admin'));
}

/**
 * Whether the user may delete jobs at all : a role option (allowJobDeletion), on unless a role
 * turns it off. Without it, no Delete and no ticking of jobs to delete.
 *
 * Args:
 *   profile (object|null): the signed-in user, { options }.
 *
 * Returns:
 *   boolean: true when they may.
 */
export function mayDeleteJobs(profile) {
  return profile?.options?.allowJobDeletion !== false;
}

/**
 * Whether the user acts on every user's jobs (abort, delete, relaunch) : an admin, or a role
 * with manageAllJobs.
 *
 * Args:
 *   profile (object|null): the signed-in user, { roles, options }.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when they do.
 */
export function managesAllJobs(profile, admin = false) {
  return isAdminUser(profile, admin) || !!profile?.options?.manageAllJobs;
}

/**
 * Whether the user sees every user's jobs (the jobs list, desktop notifications for anyone's
 * jobs) : who manages them all, or a role with showAllJobLogs, as the server's seesAllJobs.
 *
 * Args:
 *   profile (object|null): the signed-in user, { roles, options }.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when they do.
 */
export function seesAllJobs(profile, admin = false) {
  return managesAllJobs(profile, admin) || !!profile?.options?.showAllJobLogs;
}

/**
 * Whether the user may act on a job (abort, pause, resume, relaunch it) : theirs, or every job
 * with manageAllJobs.
 *
 * Args:
 *   job (object): the job, { user, user_type }.
 *   profile (object|null): the signed-in user, { username, type, roles, options }.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when they may.
 */
export function canManageJob(job, profile, admin = false) {
  return (
    managesAllJobs(profile, admin) ||
    (job?.user === profile?.username && (job?.user_type || 'local') === (profile?.type || 'local'))
  );
}

/**
 * Whether a job can be deleted : as its row's delete icon - not one waiting for approval, and a
 * running one (or one asked to abort) by who manages every job only.
 *
 * Args:
 *   job (object): the job, { status, abort_requested, user, user_type }.
 *   profile (object|null): the signed-in user.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when it can.
 */
export function canDeleteJob(job, profile, admin = false) {
  return (
    mayDeleteJobs(profile) &&
    canManageJob(job, profile, admin) &&
    job.status != 'approve' &&
    ((job.status != 'running' && !job.abort_requested) || managesAllJobs(profile, admin))
  );
}

/**
 * Whether a job's Relaunch is offered : an ended job (not running, waiting for approval or
 * paused) the user may act on, with the role option allowJobRelaunch ; an execution environment's
 * build (job_type build, its image in target) with allowRteBuild instead, as the Designer's
 * Build : it builds that execution environment again, as its definition is now.
 *
 * Args:
 *   job (object): the job, { status, job_type, user, user_type }.
 *   profile (object|null): the signed-in user.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function canRelaunchJob(job, profile, admin = false) {
  return (
    !!job &&
    job.status != 'running' &&
    job.status != 'approve' &&
    job.status != 'paused' &&
    canManageJob(job, profile, admin) &&
    (job.job_type === 'build'
      ? !!profile?.options?.allowRteBuild && !!job.target
      : !!profile?.options?.allowJobRelaunch)
  );
}

/**
 * Whether a paused job's Resume is offered : one that can go on (no resume_refused) the user may
 * act on.
 *
 * Args:
 *   job (object): the job.
 *   profile (object|null): the signed-in user.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function canResumeJob(job, profile, admin = false) {
  return job?.status == 'paused' && !job.resume_refused && canManageJob(job, profile, admin);
}

/**
 * Whether a job is under way, so it can be aborted : it runs, it is paused, or it is a workflow job
 * waiting at one of its approval nodes (its run goes on around it). Any other job waiting for its
 * approval has not started : it is approved or rejected. As the server's Job.requestAbort.
 *
 * Args:
 *   job (object|null): the job, { status, job_type }.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function jobUnderWay(job) {
  return (
    job?.status == 'running' || job?.status == 'paused' || (job?.status == 'approve' && job.job_type === 'workflow')
  );
}

/**
 * Whether a job's Abort is offered : a job under way (jobUnderWay) not asked to abort yet, the user
 * may act on. Who may only approve it does not abort it, nor anyone but an admin a job whose form
 * turns it off (abortable: false : the server marks the job so, for who may not).
 *
 * Args:
 *   job (object): the job.
 *   profile (object|null): the signed-in user.
 *   admin (boolean): the store's isAdmin.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function canAbortJob(job, profile, admin = false) {
  return jobUnderWay(job) && job.abortable !== false && !job.abort_requested && canManageJob(job, profile, admin);
}

export default {
  isAdminUser,
  seesAllJobs,
  mayDeleteJobs,
  managesAllJobs,
  canManageJob,
  canDeleteJob,
  canRelaunchJob,
  canResumeJob,
  jobUnderWay,
  canAbortJob,
};
