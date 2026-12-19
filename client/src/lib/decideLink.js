/******************************************************************/
/*                                                                */
/*  A notification's Approve or Reject link (server               */
/*  lib/approvalLinks.js) : the job's page with                   */
/*                                                                */
/*    ?decide=approve&round=<round>                               */
/*                                                                */
/*  The page opens its review dialog with that choice marked, or  */
/*  says in one line why not : the job no longer waits, the stage */
/*  the link asked for is over, or the user may not decide on it. */
/*  A link grants nothing : the vote is still a click, checked by */
/*  the server as any other. The query then leaves the address.   */
/*                                                                */
/******************************************************************/
import { mayDecide } from '@/lib/jobNotifications';

// the two choices a link opens
export const DECISIONS = ['approve', 'reject'];
// the query keys a link adds to the job's page
const KEYS = ['decide', 'round'];

/**
 * The choice a link asks for, read from the page's query.
 *
 * Args:
 *   query (object): the route's query.
 *
 * Returns:
 *   object|null: { decision (approve or reject), round } ; null without a known choice.
 */
export function decideFrom(query) {
  const decision = String(query?.decide || '');
  if (!DECISIONS.includes(decision)) return null;
  return { decision, round: String(query?.round || '') };
}

/**
 * The query without a link's keys : what the address keeps once the link was read.
 *
 * Args:
 *   query (object): the route's query.
 *
 * Returns:
 *   object: a copy without decide and round.
 */
export function withoutDecide(query) {
  const out = { ...(query || {}) };
  for (const key of KEYS) delete out[key];
  return out;
}

/**
 * The round a job waits on : its stage running's for an approval of several, else its own.
 *
 * Args:
 *   job (object): the job, its approval an object or a JSON string.
 *
 * Returns:
 *   string: the round ; '' when it has none.
 */
export function currentRound(job) {
  let approval = job?.approval;
  if (typeof approval === 'string') {
    try {
      approval = JSON.parse(approval);
    } catch {
      approval = null;
    }
  }
  if (!approval || typeof approval !== 'object') return '';
  const kept = approval.current && Array.isArray(approval.stages) ? approval.current : approval;
  return String(kept.round || '');
}

/**
 * What a link opens on a job : its review, or why not.
 *
 * Args:
 *   job (object): the job as its page reads it (status, approval, decisions).
 *   wanted (object): the link's choice ({ decision, round }, decideFrom).
 *   profile (object): the signed-in user.
 *
 * Returns:
 *   string: open ; decided (no longer waiting, or the link's stage is over) ; notApprover.
 */
export function decideOutcome(job, wanted, profile) {
  if (job?.status !== 'approve') return 'decided';
  if (wanted?.round && wanted.round !== currentRound(job)) return 'decided';
  // Approve on one's own job opens too : the dialog says Reject is theirs only
  if (!mayDecide(job, profile)) return 'notApprover';
  return 'open';
}

export default { DECISIONS, decideFrom, withoutDecide, currentRound, decideOutcome };
