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
  const approval = approvalOf(job) || {};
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
    expires: approval.expires || null,
    timedOut: approval.timedOut === 'approve' || approval.timedOut === 'reject' ? approval.timedOut : null,
  };
}
