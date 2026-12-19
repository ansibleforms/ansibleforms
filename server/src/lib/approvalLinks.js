/******************************************************************/
/*                                                                */
/*  An approval's links, for its notifications (Teams, Slack,     */
/*  Telegram, mail, a webhook's approveLink and rejectLink) :     */
/*  the job's page with the choice and the stage's round,         */
/*                                                                */
/*    <url>/jobs/42?decide=approve&round=<round>                  */
/*                                                                */
/*  A link grants nothing : it opens the job's review dialog      */
/*  (client pages/jobs.vue), and the vote is still a sign-in and  */
/*  a click, checked as any other. Opening it changes nothing, so */
/*  a mail scanner or Teams' Safe Links fetching it is harmless.  */
/*  The round tells the page when the stage it asked for is over. */
/*                                                                */
/******************************************************************/

// the two choices a link opens
export const DECISIONS = ["approve", "reject"];

/**
 * The link of one choice : the job's page, the choice and the round in its query.
 *
 * Args:
 *   url (string): the app's address (Settings), without a trailing slash.
 *   jobId (number|string): the job.
 *   round (string): the stage's round (lib/approvalStages.js currentOf(...).round).
 *   decision (string): approve or reject.
 *
 * Returns:
 *   string: the link ; '' without an address, a job, a round or a known choice.
 */
export function decideLink(url, jobId, round, decision) {
  if (!url || !jobId || !round || !DECISIONS.includes(decision)) return "";
  const query = new URLSearchParams({ decide: decision, round: String(round) });
  return `${String(url).replace(/\/+$/, "")}/jobs/${encodeURIComponent(String(jobId))}?${query.toString()}`;
}

/**
 * An approval's two links, with their labels, as a notification carries them (message.decide,
 * lib/notifiers.js).
 *
 * Args:
 *   url (string): the app's address (Settings).
 *   jobId (number|string): the job.
 *   round (string): the stage's round.
 *   labels (object): { approve, reject } : the buttons' words.
 *
 * Returns:
 *   object|null: { approve, reject, approveLabel, rejectLabel } ; null when there are no links
 *     (no address set, no round).
 */
export function decideLinks(url, jobId, round, labels = {}) {
  const approve = decideLink(url, jobId, round, "approve");
  const reject = decideLink(url, jobId, round, "reject");
  if (!approve || !reject) return null;
  return { approve, reject, approveLabel: labels.approve || "Approve", rejectLabel: labels.reject || "Reject" };
}

export default { decideLink, decideLinks, DECISIONS };
