// How a notification reaches a channel of Connections > Notifications, one sender per type,
// one interface : send(channel, message, recipients).
//
//   message : { title, text, html (mail only, else the text is used), status, event, link,
//               job: { id, form, user }, decide (an approval's : { approve, reject } links and
//               { approveLabel, rejectLabel }, lib/approvalLinks.js) }
//
//   mail      through the channel's SMTP server, to the recipients (the form's
//             notifications.recipients, or an approval's notifications)
//   slack     an incoming webhook : text, and blocks (a section, a button to the job ; Approve
//             and Reject first for an approval, links to the app). Or a Slack app (delivery
//             app) : its bot posts in the channel (chat.postMessage), an approval's Approve and
//             Reject are real buttons, each with Slack's own confirm dialog, whose clicks come
//             back over its Socket Mode connection (lib/slackSocket.js) ; its channel and ts
//             handed back, so the message can be edited (editSlack)
//   teams     a message with an Adaptive Card attachment, its buttons as Slack's : what Teams'
//             Workflows webhooks (the
//             "post to a channel when a webhook request is received" template) take, and what
//             the incoming webhooks of before take too - the older MessageCard is retired
//   telegram  the Bot API's sendMessage, HTML parse mode, every text escaped, the links in the
//             text (a URL button to a host Telegram deems invalid would drop the whole message) ;
//             its chat and message id handed back, so the message can be edited (editTelegram)
//   webhook   the channel's JSON template (renderPayload), with its headers and bearer token
//
// Every request has a timeout, a webhook's address and a bot token are never logged (both are
// secrets : the address is the key), and a failure is logged and handed back : it never fails
// a job or an approval.
import https from "https";
import axios from "axios";
import logger from "./logger.js";
import NotificationDelivery from "../models/notificationDelivery.model.js";
import NotificationChannel, { renderPayload, isSlackApp } from "../models/notificationChannel.model.js";
import Settings from "../models/settings.model.js";
import i18n from "./i18n.js";

// how long a channel may take to answer
const TIMEOUT_MS = 10000;
// Telegram's longest message ; Slack and Teams take more, a notification is short anyway
const TELEGRAM_MAX = 4000;
// the longest (escaped) title of a Telegram message
const TELEGRAM_TITLE_MAX = 256;
// Slack's Web API, unless a Slack app channel names another (its api_url : GovSlack, a test)
export const SLACK_API = "https://slack.com/api";
// the action ids of a Slack app message's buttons : what lib/slackSocket.js reads a click by
export const SLACK_ACTIONS = { approve: "af_approve", reject: "af_reject", open: "af_open" };
// Slack's longest text of a section block ; a notification is short anyway
const SLACK_SECTION_MAX = 2900;

/**
 * A text escaped for HTML (Telegram's parse mode, a mail built from a text).
 *
 * Args:
 *   value (string): the text.
 *
 * Returns:
 *   string: the text, & < > " escaped.
 */
export function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * A text escaped for HTML and cut so that the ESCAPED result fits a length.
 *
 * The raw text is cut, never the escaped one, so an entity (&amp; &lt; ...) is never
 * split ; a cut text ends in '...'. Characters are taken whole (a surrogate pair is
 * never split either).
 *
 * Args:
 *   value (string): the raw text.
 *   max (number): the longest escaped result allowed.
 *
 * Returns:
 *   string: the escaped text, at most `max` characters long.
 */
export function escapeTruncated(value, max) {
  const escaped = escapeHtml(value);
  if (escaped.length <= max) return escaped;
  const budget = Math.max(0, max - 3);
  let out = "";
  for (const ch of String(value ?? "")) {
    const piece = escapeHtml(ch);
    if (out.length + piece.length > budget) break;
    out += piece;
  }
  return max >= 3 ? `${out}...` : out;
}

/**
 * A text escaped for Slack's mrkdwn : & < > only, as Slack asks.
 *
 * Args:
 *   value (string): the text.
 *
 * Returns:
 *   string: the text escaped.
 */
export function escapeSlack(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * What a failed request is said as : its status, never its address (a webhook's address, a
 * bot's token in the path, is the secret).
 *
 * Args:
 *   err (Error): the error axios threw.
 *
 * Returns:
 *   string: the reason.
 */
function reasonOf(err) {
  if (err?.response) {
    const body = typeof err.response.data === "string" ? err.response.data : JSON.stringify(err.response.data ?? "");
    return `answered ${err.response.status}${body ? `: ${body.slice(0, 200)}` : ""}`;
  }
  if (err?.code === "ECONNABORTED") return `no answer within ${TIMEOUT_MS / 1000}s`;
  return err?.code || err?.message || String(err);
}

// ─── the bodies, one per type (pure : the tests read them) ────────────────────

/**
 * The buttons a message carries, in their order : an approval's Approve and Reject (its decide
 * links, lib/approvalLinks.js), then the one to the job.
 *
 * Args:
 *   message (object): the notification.
 *   buttonLabel (string): the label of the button to the job.
 *
 * Returns:
 *   object[]: { label, url, style (approve, reject or open) } per button ; none without links.
 */
export function buttonsOf(message, buttonLabel = "Open") {
  const out = [];
  const decide = message?.decide;
  if (decide?.approve && decide?.reject) {
    out.push({ label: String(decide.approveLabel || "Approve"), url: decide.approve, style: "approve" });
    out.push({ label: String(decide.rejectLabel || "Reject"), url: decide.reject, style: "reject" });
  }
  if (message?.link) out.push({ label: String(buttonLabel), url: message.link, style: "open" });
  return out;
}

/**
 * The links of a Telegram message, on a line of their own under its text : Approve, Reject and
 * the one to the job, escaped ; empty without any.
 *
 * Args:
 *   message (object): the notification.
 *   buttonLabel (string): the label of the link to the job.
 *
 * Returns:
 *   string: the line, with its leading newline, or ''.
 */
export function telegramLinks(message, buttonLabel = "Open") {
  const links = buttonsOf(message, buttonLabel).map((b) => `<a href="${escapeHtml(b.url)}">${escapeHtml(b.label)}</a>`);
  return links.length ? `\n${links.join(" · ")}` : "";
}

/**
 * The JSON a Slack incoming webhook takes : the text (its fallback, in notifications), and
 * blocks - the title in bold, the text, a button to the job.
 *
 * Args:
 *   message (object): the notification.
 *   buttonLabel (string): the button's label.
 *
 * Returns:
 *   object: the body.
 */
export function slackBody(message, buttonLabel = "Open") {
  const blocks = [
    { type: "section", text: { type: "mrkdwn", text: `*${escapeSlack(message.title)}*\n${escapeSlack(message.text)}` } },
  ];
  const buttons = buttonsOf(message, buttonLabel).map((b) => ({
    type: "button",
    text: { type: "plain_text", text: b.label },
    url: b.url,
    ...(b.style === "approve" ? { style: "primary" } : b.style === "reject" ? { style: "danger" } : {}),
  }));
  if (buttons.length) blocks.push({ type: "actions", elements: buttons });
  return { text: `${message.title}\n${message.text}`, blocks };
}

/**
 * The value a Slack app message's Approve or Reject button carries : the job, the stage's round
 * and the choice, as JSON (lib/slackSocket.js reads it back with readSlackValue).
 *
 * Args:
 *   jobId (number|string): the job.
 *   round (string): the stage's round.
 *   decision (string): approve or reject.
 *
 * Returns:
 *   string: the value.
 */
export function slackValue(jobId, round, decision) {
  return JSON.stringify({ job: Number(jobId), round: String(round), decision });
}

/**
 * A Slack app button's value read back : the job, the round and the choice ; null for one that
 * is not ours (another app's, a value cut or changed).
 *
 * Args:
 *   value (string): the button's value.
 *
 * Returns:
 *   object|null: { job, round, decision }.
 */
export function readSlackValue(value) {
  try {
    const v = JSON.parse(String(value ?? ""));
    if (!Number.isInteger(v?.job) || v.job < 1 || typeof v.round !== "string" || !v.round) return null;
    if (v.decision !== "approve" && v.decision !== "reject") return null;
    return { job: v.job, round: v.round, decision: v.decision };
  } catch {
    return null;
  }
}

/**
 * The blocks a Slack app posts or edits : the title in bold, the text, the status lines (the
 * votes so far, what became of the stage) in a context block, and its buttons - an approval's
 * Approve and Reject while its stage runs (real buttons, each with Slack's own confirm dialog,
 * their value naming the job and the round), then the one to the job (a link).
 *
 * Args:
 *   message (object): the notification ; message.approval { jobId, round } while the stage runs.
 *   buttonLabel (string): the label of the button to the job.
 *   lines (string[]): the status lines, plain text ; none on the first post.
 *
 * Returns:
 *   object: { text (the fallback, in notifications), blocks }.
 */
export function slackAppBody(message, buttonLabel = "Open", lines = []) {
  const title = escapeSlack(message.title);
  const body = escapeSlack(message.text);
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: `*${title}*\n${body}`.slice(0, SLACK_SECTION_MAX) } }];
  if (lines.length) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: escapeSlack(lines.join("\n")).slice(0, SLACK_SECTION_MAX) }] });
  }
  const buttons = [];
  const approval = message.approval;
  if (approval?.jobId && approval?.round) {
    const id = approval.jobId;
    const button = (decision, style) => ({
      type: "button",
      action_id: SLACK_ACTIONS[decision],
      text: { type: "plain_text", text: i18n.t(null, `notifications.${decision}`) },
      style,
      value: slackValue(id, approval.round, decision),
      confirm: {
        title: { type: "plain_text", text: i18n.t(null, decision === "approve" ? "notifications.confirmApproveTitle" : "notifications.confirmRejectTitle", { id }) },
        text: { type: "plain_text", text: i18n.t(null, "notifications.confirmText") },
        confirm: { type: "plain_text", text: i18n.t(null, `notifications.${decision}`) },
        deny: { type: "plain_text", text: i18n.t(null, "notifications.confirmCancel") },
        ...(decision === "reject" ? { style: "danger" } : { style: "primary" }),
      },
    });
    buttons.push(button("approve", "primary"), button("reject", "danger"));
  }
  if (message.link) buttons.push({ type: "button", action_id: SLACK_ACTIONS.open, text: { type: "plain_text", text: String(buttonLabel) }, url: message.link });
  if (buttons.length) blocks.push({ type: "actions", elements: buttons });
  return { text: `${message.title}\n${message.text}`, blocks };
}

/**
 * The JSON a Microsoft Teams webhook takes : a message with one Adaptive Card - the title, the
 * text, a button to the job.
 *
 * Args:
 *   message (object): the notification.
 *   buttonLabel (string): the button's label.
 *
 * Returns:
 *   object: the body.
 */
export function teamsBody(message, buttonLabel = "Open") {
  const card = {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    body: [
      { type: "TextBlock", text: String(message.title ?? ""), weight: "Bolder", size: "Medium", wrap: true },
      { type: "TextBlock", text: String(message.text ?? ""), wrap: true },
    ],
    actions: buttonsOf(message, buttonLabel).map((b) => ({
      type: "Action.OpenUrl",
      title: b.label,
      url: b.url,
      ...(b.style === "approve" ? { style: "positive" } : b.style === "reject" ? { style: "destructive" } : {}),
    })),
  };
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: card }] };
}

/**
 * The JSON Telegram's sendMessage takes : the chat, the title in bold, the text, a link to the
 * job - HTML, escaped, cut to Telegram's length.
 *
 * Args:
 *   message (object): the notification.
 *   chatId (string): the chat.
 *   buttonLabel (string): the link's label.
 *
 * Returns:
 *   object: the body.
 */
export function telegramBody(message, chatId, buttonLabel = "Open") {
  const link = telegramLinks(message, buttonLabel);
  // the title is limited too : a huge one left no room (or a negative one) for the text
  const title = escapeTruncated(message.title, TELEGRAM_TITLE_MAX);
  const room = TELEGRAM_MAX - link.length - title.length - 10;
  // cut the RAW text, then escape : cutting the escaped text could split an entity
  // ('&am...') and Telegram refuses the whole message as invalid HTML
  const text = escapeTruncated(message.text, room);
  return {
    chat_id: chatId,
    text: `<b>${title}</b>\n${text}${link}`,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
}

/**
 * The placeholders a webhook's template is filled with.
 *
 * Args:
 *   message (object): the notification.
 *
 * Returns:
 *   object: title, text, status, event, statusMessage, jobId, form, user, link, approveLink,
 *     rejectLink.
 */
export function payloadValues(message) {
  return {
    title: message.title,
    text: message.text,
    status: message.status,
    event: message.event,
    // why a job needs attention (status warning) ; empty otherwise
    statusMessage: message.statusMessage || "",
    jobId: message.job?.id,
    form: message.job?.form,
    user: message.job?.user,
    link: message.link,
    // an approval's links (lib/approvalLinks.js) ; empty for every other notification
    approveLink: message.decide?.approve || "",
    rejectLink: message.decide?.reject || "",
  };
}

// ─── sending ──────────────────────────────────────────────────────────────────

/**
 * Sends a notification to one channel, by its type.
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   message (object): the notification.
 *   recipients (string[]): a mail channel's addresses ; the others ignore them.
 *   sink (object): optional : given the posted message's place as sink.ref ({ chat_id,
 *     message_id }) when the channel says it (Telegram, a Slack app), for an edit later.
 *
 * Returns:
 *   Promise<string>: what was sent (the mail's id, or "sent").
 *
 * Raises:
 *   Error: it could not be sent (the reason, without secrets).
 */
export async function send(channel, message, recipients = [], sink = null) {
  const label = message.buttonLabel || "Open";
  const post = async (url, body, options = {}) => {
    let res;
    try {
      res = await axios({ url, method: options.method || "POST", data: body, timeout: TIMEOUT_MS, headers: { "Content-Type": "application/json", ...(options.headers || {}) }, httpsAgent: options.httpsAgent });
    } catch (err) {
      throw new Error(`${channel.type} channel '${channel.name}' ${reasonOf(err)}`, { cause: err });
    }
    if (sink && options.ref) sink.ref = options.ref(res?.data);
    return "sent";
  };
  switch (channel.type) {
    case "mail": {
      const to = (recipients || []).filter(Boolean);
      if (!to.length) throw new Error(`mail channel '${channel.name}': no address to send to`);
      const config = await NotificationChannel.toMailConfig(channel);
      const html = message.html || `<p><b>${escapeHtml(message.title)}</b></p><p>${escapeHtml(message.text).replace(/\n/g, "<br>")}</p>${message.link ? `<p><a href="${escapeHtml(message.link)}">${escapeHtml(label)}</a></p>` : ""}`;
      const id = await Settings.maildo(config, to.join(","), message.title, html);
      if (!id) throw new Error(`mail channel '${channel.name}' has no server`);
      return id;
    }
    case "slack":
      if (isSlackApp(channel)) {
        const posted = await slackApi(channel, "chat.postMessage", { channel: channel.chat_id, ...slackAppBody(message, label) });
        // Slack's reply names the message : its channel and its ts
        if (sink && posted?.ts) sink.ref = { chat_id: String(posted.channel || channel.chat_id), message_id: String(posted.ts) };
        return "sent";
      }
      return post(channel.webhook_url, slackBody(message, label));
    case "teams":
      return post(channel.webhook_url, teamsBody(message, label));
    case "telegram": {
      const cred = await NotificationChannel.resolveCredential(channel.token_credential);
      if (!cred?.password) throw new Error(`telegram channel '${channel.name}': its bot token credential '${channel.token_credential}' is not found`);
      const base = String(channel.api_url || "https://api.telegram.org").replace(/\/+$/, "");
      return post(`${base}/bot${cred.password}/sendMessage`, telegramBody(message, channel.chat_id, label), {
        // the Bot API's reply names the message : { ok, result: { message_id, chat: { id } } }
        ref: (data) => (data?.result?.message_id ? { chat_id: String(data.result.chat?.id ?? channel.chat_id), message_id: String(data.result.message_id) } : null),
      });
    }
    case "webhook": {
      let headers = {};
      if (String(channel.headers || "").trim()) headers = JSON.parse(channel.headers);
      if (channel.token_credential) {
        const cred = await NotificationChannel.resolveCredential(channel.token_credential);
        if (!cred?.password) throw new Error(`webhook channel '${channel.name}': its token credential '${channel.token_credential}' is not found`);
        headers.Authorization = `Bearer ${cred.password}`;
      }
      const body = renderPayload(channel.payload, payloadValues(message));
      // the certificate checked unless the channel turns it off (an endpoint with a self-signed
      // certificate), as a runner's ignore_certs does
      const verifyTls = !(channel.verify_tls === 0 || channel.verify_tls === false);
      const httpsAgent = new https.Agent({ rejectUnauthorized: verifyTls });
      return post(channel.url, body, { method: channel.method || "POST", headers, httpsAgent });
    }
    default:
      throw new Error(`channel '${channel.name}' has an unknown type '${channel.type}'`);
  }
}

/**
 * Sends a notification to channels named by a form (its notifications, its approval) : each
 * by its name, turned off ones and unknown ones skipped (said in the log), a failure logged.
 * Never throws : a notification never fails a job.
 *
 * Args:
 *   names (string[]): the channels' names.
 *   message (object): the notification.
 *   recipients (string[]): the addresses a mail channel sends to.
 *   context (string): what it is, for the log ("Status notification", "Approval").
 *
 * Returns:
 *   Promise<object[]>: { name, ok, error, type, ref (a Telegram message's chat_id and
 *     message_id) } per channel.
 */
export async function sendToChannels(names, message, recipients = [], context = "Notification") {
  const results = [];
  // each kept with what became of it (Observability > Insights > Deliveries)
  const keep = (channel, outcome, error = null) =>
    NotificationDelivery.record({
      channel: channel.name,
      type: channel.type,
      event: message.event,
      jobId: message.job?.id,
      recipients: channel.type === "mail" ? recipients : [],
      outcome,
      error,
    });
  for (const name of [...new Set((Array.isArray(names) ? names : [names]).filter(Boolean).map(String))]) {
    let channel = null;
    try {
      channel = await NotificationChannel.findByName(name);
      if (!channel) {
        logger.warning(`${context}: there is no notification channel named '${name}' (Connections > Notifications), skipped`);
        results.push({ name, ok: false, error: "no such channel" });
        await keep({ name }, "failed", "no such channel");
        continue;
      }
      if (!channel.enabled) {
        logger.notice(`${context}: the notification channel '${name}' is turned off, skipped`);
        results.push({ name, ok: false, error: "turned off" });
        await keep(channel, "skipped", "turned off");
        continue;
      }
      const sink = {};
      const id = await send(channel, message, recipients, sink);
      logger.notice(`${context} sent to the ${channel.type} channel '${name}'${channel.type === "mail" ? ` (${id})` : ""}`);
      // its type and, for Telegram, where the message is (an approval's, edited as it is decided)
      results.push({ name, ok: true, type: channel.type, ref: sink.ref || null });
      await keep(channel, "sent");
    } catch (err) {
      logger.error(`${context} could not be sent to the channel '${name}': ${err.message}`);
      results.push({ name, ok: false, error: err.message });
      await keep(channel || { name }, "failed", err.message);
    }
  }
  return results;
}

/**
 * The token a Slack app channel names : its bot token (token_credential) or its app-level token
 * (app_token_credential), the password of an api credential.
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   which (string): bot or app.
 *
 * Returns:
 *   Promise<string>: the token.
 *
 * Raises:
 *   Error: the credential is not found or holds no password.
 */
export async function slackToken(channel, which = "bot") {
  const key = which === "app" ? "app_token_credential" : "token_credential";
  const cred = channel[key] ? await NotificationChannel.resolveCredential(channel[key]) : null;
  if (!cred?.password) throw new Error(`slack channel '${channel.name}': its ${which === "app" ? "app-level" : "bot"} token credential '${channel[key] || ""}' is not found`);
  return cred.password;
}

/**
 * Calls a method of Slack's Web API for a Slack app channel : a POST with its bot token (or its
 * app-level token), JSON in and out. Slack answers 200 with { ok: false, error } for a refusal :
 * that is a failure too, its error kept (err.slackError : not_in_channel, invalid_auth...).
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   method (string): the method (chat.postMessage, chat.update, auth.test, users.info...).
 *   body (object): its arguments.
 *   options (object): { token : app for the app-level token (apps.connections.open) }.
 *
 * Returns:
 *   Promise<object>: Slack's reply.
 *
 * Raises:
 *   Error: it could not be called, or Slack refused it (the reason, without the token).
 */
export async function slackApi(channel, method, body = {}, { token = "bot" } = {}) {
  const secret = await slackToken(channel, token);
  const base = String(channel.api_url || SLACK_API).replace(/\/+$/, "");
  let res;
  try {
    res = await axios({
      url: `${base}/${method}`,
      method: "POST",
      data: body,
      timeout: TIMEOUT_MS,
      headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${secret}` },
    });
  } catch (err) {
    throw new Error(`slack channel '${channel.name}' ${method} ${reasonOf(err)}`, { cause: err });
  }
  if (!res?.data?.ok) {
    const error = res?.data?.error || "no answer";
    throw Object.assign(new Error(`slack channel '${channel.name}' ${method}: ${error}`), { slackError: error });
  }
  return res.data;
}

/**
 * Replaces a message a Slack app channel posted (chat.update) : an approval's, as votes come and
 * when its stage ends.
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   ref (object): { chat_id, message_id (its ts) }, as sendToChannels handed it back.
 *   body (object): { text, blocks } (slackAppBody).
 *
 * Returns:
 *   Promise<string>: "edited".
 *
 * Raises:
 *   Error: it could not be edited.
 */
export async function editSlack(channel, ref, body) {
  await slackApi(channel, "chat.update", { channel: ref.chat_id, ts: String(ref.message_id), ...body });
  return "edited";
}

/**
 * Replaces the text of a message a Telegram channel posted (the Bot API's editMessageText) : an
 * approval's, as votes come and when it is decided. The text is HTML, escaped by the caller, cut
 * to Telegram's length.
 *
 * Args:
 *   channel (object): the channel, as stored (decrypted).
 *   ref (object): { chat_id, message_id }, as sendToChannels handed it back.
 *   html (string): the new text.
 *
 * Returns:
 *   Promise<string>: "edited".
 *
 * Raises:
 *   Error: it could not be edited (the reason, without the bot token).
 */
export async function editTelegram(channel, ref, html) {
  const cred = await NotificationChannel.resolveCredential(channel.token_credential);
  if (!cred?.password) throw new Error(`telegram channel '${channel.name}': its bot token credential '${channel.token_credential}' is not found`);
  const base = String(channel.api_url || "https://api.telegram.org").replace(/\/+$/, "");
  try {
    await axios({
      url: `${base}/bot${cred.password}/editMessageText`,
      method: "POST",
      data: { chat_id: ref.chat_id, message_id: Number(ref.message_id), text: String(html).slice(0, TELEGRAM_MAX), parse_mode: "HTML", disable_web_page_preview: true },
      timeout: TIMEOUT_MS,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    throw new Error(`telegram channel '${channel.name}' ${reasonOf(err)}`, { cause: err });
  }
  return "edited";
}

export default { send, sendToChannels, editTelegram, editSlack, slackApi, slackToken, slackAppBody, slackValue, readSlackValue, slackBody, teamsBody, telegramBody, telegramLinks, buttonsOf, payloadValues, escapeHtml, escapeSlack };
