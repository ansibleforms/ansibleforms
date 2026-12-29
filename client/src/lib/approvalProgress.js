/******************************************************************/
/*                                                                */
/*  How far a job's approval is : the distinct users who approved */
/*  in its current round, the approvers it needs, and whether the */
/*  signed-in user voted (server/src/models/approvalVote.model.js)*/
/*  and when it times out, or what its timeout decided.           */
/*  Pure : the job's card, the review dialog and the desktop      */
/*  notifications read it.                                        */
/*                                                                */
/******************************************************************/

/**
 * A job's approval as an object : the list sends it as JSON text, the job's page as an object.
 *
 * Args:
 *   job (object): the job, { approval }.
 *
 * Returns:
 *   object|null: the approval, null when there is none or it does not parse.
 */
function approvalOf(job) {
  if (!job?.approval) return null;
  if (typeof job.approval !== 'string') return job.approval;
  try {
    return JSON.parse(job.approval);
  } catch {
    return null;
  }
}

/**
 * How far a job's approval is : the distinct users who approved in its current round, the
 * approvers it needs (its required, one when it does not say), and whether the user voted in it.
 *
 * Args:
 *   job (object): the job as its page reads it, { approval (object or JSON text), votes }.
 *   profile (object): the signed-in user, { username, type }.
 *
 * Returns:
 *   object: { approvals, required, voted, mine (the user's vote, approve or reject, or null),
 *     expires (when its timeout runs out, an ISO time, or null), timedOut (what its timeout
 *     decided : approve or reject, or null) }.
 */
export function approvalProgress(job, profile) {
  const kept = approvalOf(job) || {};
  // an approval of several stages : the stage running (its current) decides, as the server's
  // currentOf (server/src/lib/approvalStages.js)
  const approval = kept.current && Array.isArray(kept.stages) ? { ...kept.current, timedOut: kept.timedOut } : kept;
  const n = Number(approval.required);
  const required = Number.isInteger(n) && n >= 1 ? n : 1;
  const round = String(approval.round || '');
  const votes = (Array.isArray(job?.votes) ? job.votes : []).filter((v) => String(v.round || '') === round);
  const approvers = new Set(votes.filter((v) => v.vote === 'approve').map((v) => `${v.user_type}:${v.user}`));
  const mineVote = votes.find(
    (v) => v.user === profile?.username && (v.user_type || 'local') === (profile?.type || 'local'),
  );
  return {
    approvals: approvers.size,
    required,
    voted: !!mineVote || job?.voted === true,
    mine: mineVote?.vote || null,
    // its own timeout's, else the settings' time limit's (APPROVAL_MAX_HOURS), as the server tells it
    expires: approval.expires || job?.approval_expires || null,
    timedOut: approval.timedOut === 'approve' || approval.timedOut === 'reject' ? approval.timedOut : null,
  };
}

/**
 * The stages of a job's approval of several (server/src/lib/approvalStages.js), for its page :
 * each with its title, its approvers, and where it stands. None for an approval of one stage.
 *
 * Args:
 *   job (object): the job as its page reads it, { status, approval, votes }.
 *
 * Returns:
 *   object[]: { index, title, approvers (its roles, groups and users, as one text), state (passed,
 *     timeout : passed by its timeout, waiting, rejected, pending : not started yet), approvals and
 *     required (the stage running only) }.
 */
export function approvalStages(job) {
  const kept = approvalOf(job);
  if (!kept?.current || !Array.isArray(kept.stages) || kept.stages.length < 2) return [];
  const passed = new Map((Array.isArray(kept.passed) ? kept.passed : []).map((p) => [Number(p.index), p]));
  const at = Number(kept.current.index) || 0;
  const progress = approvalProgress(job, null);
  return kept.stages.map((s, i) => {
    let state = 'pending';
    if (passed.has(i)) state = passed.get(i).how === 'timeout' ? 'timeout' : 'passed';
    else if (i === at) {
      if (job?.status === 'approve') state = 'waiting';
      else if (job?.status === 'rejected') state = 'rejected';
      else state = 'passed';
    }
    const approvers = [...(s.roles || []), ...(s.groups || []), ...(s.users || [])].join(', ');
    return {
      index: i,
      title: s.title || '',
      approvers,
      state,
      ...(state === 'waiting' ? { approvals: progress.approvals, required: progress.required } : {}),
    };
  });
}
