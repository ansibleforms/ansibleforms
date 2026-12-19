/******************************************************************/
/*                                                                */
/*  The messages that asked for an approval (approval_messages) : */
/*  one per channel and stage, kept as the request goes out       */
/*  (Job.sendApprovalNotification), so the channel hears what     */
/*  became of it.                                                 */
/*                                                                */
/*    telegram  its message edited on every vote (who, when, the  */
/*              count), and once more when the stage ends, its    */
/*              Approve and Reject links gone                     */
/*    slack app its message edited as Telegram's (chat.update),   */
/*              its Approve and Reject buttons gone at the end    */
/*    teams     a card cannot be changed once posted : one short  */
/*    slack     follow-up when the stage ends ("Job 42: approved  */
/*    (webhook) by maria at 10:42"), never one per vote           */
/*                                                                */
/*  changed(jobId) runs after every vote and every end of a       */
/*  stage (a vote, a timeout, an abort, a delete). It reads the   */
/*  job afresh, so the last run always says the latest state, and */
/*  runs one at a time per job on a node. A row's end is claimed  */
/*  in the database before its follow-up goes, so two nodes never */
/*  send it twice. It never throws : a channel never fails a vote.*/
/*                                                                */
/******************************************************************/
import mysql from "./db.model.js";
import logger from "../lib/logger.js";
import i18n from "../lib/i18n.js";
import { safeParse } from "../lib/safejson.js";
import { currentOf } from "../lib/approvalStages.js";
import { decideLinks } from "../lib/approvalLinks.js";
import { stripTrailingSlashes } from "../lib/url.js";
import NotificationChannel, { isSlackApp } from "./notificationChannel.model.js";
import Settings from "./settings.model.js";
import { sendToChannels, editTelegram, editSlack, slackAppBody, escapeHtml, escapeTruncated, telegramLinks } from "../lib/notifiers.js";

export const TABLE = "AnsibleForms.`approval_messages`";
// the channel types whose message is kept : edited (telegram) or followed up (teams, slack)
export const KEPT_TYPES = ["telegram", "teams", "slack"];
// Telegram's longest message (lib/notifiers.js), and room kept for the votes and the links
const TELEGRAM_MAX = 4000;
const TELEGRAM_TITLE_MAX = 256;
const TELEGRAM_ROOM = 1200;

// the run of each job on this node : changed() chains on it, one at a time per job
const queues = new Map();

/**
 * Whether a kept message is edited as votes come (Telegram's, a Slack app's : both kept with
 * where they are) rather than followed up once (Teams, a Slack incoming webhook).
 *
 * Args:
 *   row (object): the kept message.
 *
 * Returns:
 *   boolean: true when it is edited.
 */
export function isEditable(row) {
  return !!row?.message_id && (row.channel_type === "telegram" || row.channel_type === "slack");
}

// ─── texts (pure : the tests read them) ───────────────────────────────────────

/**
 * A time as the channels say it : hours and minutes in the app's time zone.
 *
 * Args:
 *   at (Date|string): the moment.
 *   zone (string|null): the app's time zone (settings.default_timezone) ; none : the server's.
 *
 * Returns:
 *   string: "10:42" ; '' for a moment that is not one.
 */
export function timeOf(at, zone = null) {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  try {
    return new Intl.DateTimeFormat("en-GB", zone ? { ...options, timeZone: zone } : options).format(date);
  } catch {
    // a time zone the runtime does not know : the server's
    return new Intl.DateTimeFormat("en-GB", options).format(date);
  }
}

/**
 * Who gave a vote, as the channels say it : the voter, and for whom when a delegate gave it.
 *
 * Args:
 *   vote (object): the vote (user, on_behalf_of, on_behalf_via).
 *
 * Returns:
 *   string: "maria", "john, for ldap/maria", or "john (ldap/DBAs), for ldap/maria" for a
 *     delegation to a group or a role.
 */
export function whoOf(vote) {
  const name = String(vote?.user || "");
  const who = vote?.on_behalf_of && vote?.on_behalf_via ? `${name} (${vote.on_behalf_via})` : name;
  return vote?.on_behalf_of ? i18n.t(null, "notifications.forWhom", { who, whom: vote.on_behalf_of }) : who;
}

/**
 * What became of a stage that no longer runs, from its votes and the job : rejected, timed out,
 * approved, aborted or deleted, with who and when.
 *
 * Args:
 *   round (string): the stage's round.
 *   votes (object[]): the votes of that round, oldest first.
 *   job (object|null): the job (status, abort_requested, approval parsed) ; null when it is gone.
 *   options (object): { deleted (the job is being deleted), zone (the app's time zone),
 *     now (Date) }.
 *
 * Returns:
 *   object: { key (the notifications key of the follow-up), who, time }.
 */
export function outcomeOf(round, votes, job, { deleted = false, zone = null, now = new Date() } = {}) {
  if (deleted || !job) return { key: "jobDeleted", who: "", time: timeOf(now, zone) };
  const approval = job.approval || {};
  const rejects = votes.filter((v) => v.vote === "reject");
  if (rejects.length) {
    const last = rejects[rejects.length - 1];
    return { key: "jobRejected", who: whoOf(last), time: timeOf(last.created_at, zone) };
  }
  // the approval's timeout decided it : the round running when it timed out (timedOut kept on it)
  if (approval.timedOut && currentOf(approval)?.round === round) {
    return { key: approval.timedOut === "approve" ? "jobTimedOutApproved" : "jobTimedOutRejected", who: "", time: timeOf(now, zone) };
  }
  // a stage of several that passed, by its votes or by its timeout (lib/approvalStages.js passed)
  const passed = (Array.isArray(approval.passed) ? approval.passed : []).find((p) => p?.round === round);
  if (passed?.how === "timeout") return { key: "jobTimedOutApproved", who: "", time: timeOf(passed.at || now, zone) };
  const approves = votes.filter((v) => v.vote === "approve");
  // aborted, or being aborted (a workflow waiting : its run ends it aborted a moment later)
  if ((job.status === "aborted" || Number(job.abort_requested) === 1) && !passed) return { key: "jobAborted", who: "", time: timeOf(now, zone) };
  if (approves.length) {
    const last = approves[approves.length - 1];
    return { key: "jobApproved", who: approves.map(whoOf).join(", "), time: timeOf(last.created_at, zone) };
  }
  return { key: "jobEnded", who: "", time: timeOf(now, zone) };
}

// the outcomes a stage's votes decided, which its vote lines already say
const VOTE_OUTCOMES = new Set(["jobApproved", "jobRejected"]);

/**
 * The lines a Telegram message gains under its text : each vote of the stage (who, when), and
 * how many approved of how many needed ; or what became of the stage once it ended.
 *
 * Args:
 *   jobId (number|string): the job.
 *   votes (object[]): the votes of the stage's round, oldest first.
 *   required (number): the approvals the stage needs.
 *   outcome (object|null): what became of it (outcomeOf), null while it runs.
 *   zone (string|null): the app's time zone.
 *
 * Returns:
 *   string[]: the lines, plain text (escaped by the caller).
 */
export function statusLines(jobId, votes, required, outcome, zone = null) {
  const lines = votes.map((v) =>
    i18n.t(null, v.vote === "reject" ? "notifications.rejectedBy" : "notifications.approvedBy", { who: whoOf(v), time: timeOf(v.created_at, zone) }),
  );
  // an approve or reject is already said by the votes' own lines : the outcome line only for what
  // no vote says (a timeout, an abort, a delete)
  const saidByVotes = outcome && VOTE_OUTCOMES.has(outcome.key) && lines.length;
  if (outcome && !saidByVotes) {
    lines.push(i18n.t(null, `notifications.${outcome.key}`, { id: jobId, who: outcome.who, time: outcome.time }));
  } else if (required > 1) {
    const approved = new Set(votes.filter((v) => v.vote === "approve").map((v) => v.on_behalf_of || `${v.user_type}/${v.user}`)).size;
    lines.push(i18n.t(null, "notifications.progress", { count: Math.min(approved, required), required }));
  }
  return lines;
}

/**
 * A Telegram message's text again : its title, its text, the status lines in italics, and its
 * links (Approve and Reject only while the stage runs, the job's while it exists), within
 * Telegram's length.
 *
 * Args:
 *   row (object): the kept message (title, text).
 *   lines (string[]): the status lines (statusLines).
 *   links (object): the message as notifiers reads its links ({ decide, link }).
 *   openLabel (string): the label of the link to the job.
 *
 * Returns:
 *   string: the HTML.
 */
export function telegramText(row, lines, links, openLabel) {
  const linkLine = telegramLinks(links, openLabel);
  const status = lines.length ? `\n<i>${escapeTruncated(lines.join("\n"), TELEGRAM_ROOM)}</i>` : "";
  const title = escapeTruncated(row.title, TELEGRAM_TITLE_MAX);
  const room = Math.max(0, TELEGRAM_MAX - title.length - status.length - linkLine.length - 10);
  return `<b>${title}</b>\n${escapeTruncated(row.text, room)}${status}${linkLine}`;
}

// ─── the store ────────────────────────────────────────────────────────────────

/**
 * The app's time zone (settings.default_timezone) ; null when none is set.
 *
 * Returns:
 *   Promise<string|null>: the zone.
 */
async function appZone() {
  return mysql
    .do("SELECT default_timezone FROM AnsibleForms.`settings` LIMIT 1")
    .then((rows) => rows?.[0]?.default_timezone || null)
    .catch(() => null);
}

/**
 * The app's address (Settings), without a trailing slash ; '' when none is set.
 *
 * Returns:
 *   Promise<string>: the address.
 */
async function appUrl() {
  const config = await Settings.findUrl().catch(() => ({}));
  return config?.url ? stripTrailingSlashes(config.url) : "";
}

const ApprovalMessage = {
  /**
   * Keeps the messages an approval's request was posted as, one per channel that got it and
   * whose message is followed (Telegram with where it is, Teams, Slack) : the others (mail, a
   * webhook) are not kept.
   *
   * Args:
   *   jobId (number|string): the job.
   *   round (string): the stage's round.
   *   results (object[]): what sendToChannels handed back ({ name, ok, type, ref }).
   *   said (object): { title, text } : what the message said.
   *
   * Returns:
   *   Promise<number>: the rows kept. Never throws.
   */
  async recordSent(jobId, round, results, said = {}) {
    let kept = 0;
    for (const r of Array.isArray(results) ? results : []) {
      if (!r?.ok || !KEPT_TYPES.includes(r.type)) continue;
      // a Telegram message is only worth keeping with its place, to edit it
      if (r.type === "telegram" && !r.ref?.message_id) continue;
      try {
        await mysql.do(
          `INSERT INTO ${TABLE} (job_id, round, channel, channel_type, chat_id, message_id, title, text) VALUES (?,?,?,?,?,?,?,?)`,
          [Number(jobId), String(round), r.name, r.type, r.ref?.chat_id ?? null, r.ref?.message_id ?? null, String(said.title ?? "").slice(0, 500), String(said.text ?? "")],
        );
        kept++;
      } catch (err) {
        logger.warning(`Job ${jobId}: the approval message to '${r.name}' could not be kept: ${err.message || err}`);
      }
    }
    return kept;
  },

  /**
   * Says what became of a job's approval in the channels that asked for it : runs after every
   * vote and every end of a stage, one at a time per job on this node. Never throws.
   *
   * Args:
   *   jobId (number|string): the job.
   *   options (object): { deleted (the job is about to be deleted : its messages say so) }.
   *
   * Returns:
   *   Promise<void>: resolves once this run is done.
   */
  changed(jobId, options = {}) {
    const key = String(jobId);
    const previous = queues.get(key) || Promise.resolve();
    const run = previous
      .then(() => ApprovalMessage._update(jobId, options))
      .catch((err) => logger.warning(`Job ${jobId}: its approval messages could not be updated: ${err.message || err}`));
    queues.set(key, run);
    // the last one forgets the job, so the map does not grow with every job ever asked
    run.finally(() => {
      if (queues.get(key) === run) queues.delete(key);
    });
    return run;
  },

  /**
   * changed() without waiting : what a vote's reply calls, so a slow channel never delays it.
   *
   * Args:
   *   jobId (number|string): the job.
   *   options (object): as changed().
   */
  later(jobId, options = {}) {
    ApprovalMessage.changed(jobId, options);
  },

  /**
   * One run of changed() : the job's open messages, the stage running, the votes ; Telegram's
   * edited, the ended ones claimed then followed up.
   *
   * Args:
   *   jobId (number|string): the job.
   *   options (object): { deleted }.
   *
   * Returns:
   *   Promise<void>
   */
  async _update(jobId, { deleted = false } = {}) {
    const rows = (await mysql.do(`SELECT * FROM ${TABLE} WHERE job_id = ? AND ended = 0 ORDER BY id`, [Number(jobId)])) || [];
    if (!rows.length) return;
    const found = deleted ? [] : (await mysql.do("SELECT id, status, approval, abort_requested FROM AnsibleForms.`jobs` WHERE id = ?", [Number(jobId)])) || [];
    const job = found[0] ? { ...found[0], approval: safeParse(found[0].approval, null, `job.approval id=${jobId}`) || {} } : null;
    const stage = job ? currentOf(job.approval) : null;
    // the round the job still waits on ; none once it no longer waits
    const running = job && job.status === "approve" ? stage?.round || null : null;
    const votes = (await mysql.do("SELECT `user`, user_type, vote, round, on_behalf_of, on_behalf_via, created_at FROM AnsibleForms.`approval_votes` WHERE job_id = ? ORDER BY created_at, id", [Number(jobId)])) || [];
    const zone = await appZone();
    const url = await appUrl();
    const openLabel = i18n.t(null, "notifications.openJob");
    const jobLink = url && !deleted && job ? `${url}/jobs/${jobId}` : "";
    for (const row of rows) {
      const roundVotes = votes.filter((v) => String(v.round) === String(row.round));
      const ended = deleted || !job || row.round !== running;
      if (!ended) {
        // the stage runs on : an editable message (Telegram's, a Slack app's) says the votes so
        // far, its Approve and Reject kept ; a stage with no vote yet : as it was posted
        if (!isEditable(row) || !roundVotes.length) continue;
        const lines = statusLines(jobId, roundVotes, stage?.required || 1, null, zone);
        const decide = decideLinks(url, jobId, row.round, { approve: i18n.t(null, "notifications.approve"), reject: i18n.t(null, "notifications.reject") });
        await ApprovalMessage._edit(row, lines, { decide, link: jobLink, approval: { jobId, round: row.round } }, openLabel);
        continue;
      }
      // the stage ended : claimed first, so another node's run never says it twice
      const claimed = await mysql.do(`UPDATE ${TABLE} SET ended = 1 WHERE id = ? AND ended = 0`, [row.id]);
      if (!claimed?.affectedRows) continue;
      const outcome = outcomeOf(row.round, roundVotes, job, { deleted, zone });
      if (isEditable(row)) {
        // edited once more : what became of it, its Approve and Reject gone
        const lines = statusLines(jobId, roundVotes, stage?.required || 1, outcome, zone);
        await ApprovalMessage._edit(row, lines, { link: jobLink }, openLabel);
      } else {
        await sendToChannels(
          [row.channel],
          {
            title: i18n.t(null, "notifications.followUpTitle", { id: jobId }),
            text: i18n.t(null, `notifications.${outcome.key}`, { id: jobId, who: outcome.who, time: outcome.time }),
            status: "decided",
            event: "approval",
            job: { id: Number(jobId) },
            link: jobLink,
            buttonLabel: openLabel,
          },
          [],
          "Approval follow-up",
        );
      }
    }
  },

  /**
   * Edits a kept message, Telegram's (editMessageText) or a Slack app's (chat.update) : its text
   * again, the status lines under it, its buttons ; a failure (the message deleted in the chat,
   * the channel gone or changed) is only logged.
   *
   * Args:
   *   row (object): the kept message.
   *   lines (string[]): the status lines (statusLines).
   *   links (object): { decide (Telegram's Approve and Reject links), link (the job's),
   *     approval ({ jobId, round } : a Slack app's Approve and Reject buttons) } ; neither
   *     decide nor approval once the stage ended.
   *   openLabel (string): the label of the button to the job.
   *
   * Returns:
   *   Promise<void>
   */
  async _edit(row, lines, links, openLabel) {
    const ref = { chat_id: row.chat_id, message_id: row.message_id };
    try {
      const channel = await NotificationChannel.findByName(row.channel);
      if (!channel || !channel.enabled || channel.type !== row.channel_type) return;
      if (row.channel_type === "telegram") {
        await editTelegram(channel, ref, telegramText(row, lines, links, openLabel));
      } else if (isSlackApp(channel)) {
        await editSlack(channel, ref, slackAppBody({ title: row.title, text: row.text, link: links.link, approval: links.approval || null }, openLabel, lines));
      }
    } catch (err) {
      // Telegram refuses an edit that changes nothing : not worth a warning
      if (/not modified/i.test(String(err?.cause?.response?.data?.description || ""))) return;
      logger.warning(`Job ${row.job_id}: the ${row.channel_type === "telegram" ? "Telegram" : "Slack"} message in '${row.channel}' could not be edited: ${err.message || err}`);
    }
  },

  /**
   * Forgets the messages of jobs that are deleted.
   *
   * Args:
   *   jobIds (number[]): the jobs.
   *
   * Returns:
   *   Promise<void>
   */
  async removeFor(jobIds) {
    const ids = (Array.isArray(jobIds) ? jobIds : [jobIds]).map(Number).filter(Number.isFinite);
    if (!ids.length) return;
    await mysql.do(`DELETE FROM ${TABLE} WHERE job_id IN (?)`, [ids]);
  },
};

export { escapeHtml };
export default ApprovalMessage;
