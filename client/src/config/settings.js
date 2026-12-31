// These settings define the gui admin pages
// Accepts a t() function from vue-i18n for translations
import { editorStyle } from './editorStyle';
import YAML from 'yaml';
import axios from 'axios';
import Helpers from '@/lib/Helpers';
import { scheduleCell } from '@/lib/scheduleCell';
import { cronValidationMessage } from './cron';
import { rruleValidationMessage, defaultRrule } from './rrule';
import {
  USAGE_FLAGS,
  confirmUsageChange,
  confirmUsageDelete,
  holdsObjects,
  usageToast,
  repositoryBadge,
} from '@/lib/repositoryUsage';
import { dayText, delegateCell, delegateField, delegateTypeChoices, delegateTypeOf } from '@/lib/delegations';
import { repositoryFolderError } from '@/lib/repositoryFolder';
import { isEnabled } from '@/lib/enabledRecords';
import { PILL, pill, esc } from '@/lib/tableCells';
import { defineAsyncComponent, h } from 'vue';
import { formPath } from '@/lib/formsPath';
import { ssoCallbackUrl, SSO_EXAMPLE_BASE } from '@/lib/ssoCallback';
import { credentialTypeOptions } from '@/lib/credentialTypeOptions';
import { endOf, endPayload } from '@/lib/scheduleEnd';
import { taskName, taskDescription, taskTimingCell } from '@/lib/systemTasks';

// A cron field is validated with the SAME check the editor uses (config/cron.js), which
// is the only thing that keeps the two from disagreeing.
//
// It used to be a hand written regex here. A regex cannot compare the two ends of a range,
// so `0 0 * * 5-1` passed the save validator and croner then refused it - cron.service.js
// logs 'Invalid cron expression' and returns, so the row saved and the job was never
// registered, with nothing on screen to say the repository had stopped syncing. The regex
// also rejected the month and weekday NAMES that croner accepts and that BsCron already
// previewed as valid, so the editor described a schedule the form then refused to save.
//
// The server refuses a bad expression too (lib/cronValidate.js, called from CrudModel), so
// this is the early, explanatory answer rather than the only line of defence.
const cronValidator = (t) => (value) => cronValidationMessage(t, value);

// a repository schedule's rrule, checked on its text (config/rrule.js) ; the server
// parses it and works out its runs
const rruleValidator = (t) => (value) => rruleValidationMessage(t, value);

// a runner's or a secret store's credential with its server : its TLS is asked for
const credentialServer = (r) => SERVER_CREDENTIAL_TYPES.includes(r?.credential_type) && !!String(r?.url || '').trim();

// The chat assistant's providers (server/src/chat/vendors.js has the same list and defaults) :
// choosing one fills in its base url, auth type and api version, which stay editable
export const CHAT_PROVIDERS = [
  { value: 'anthropic', label: 'Anthropic', base_url: 'https://api.anthropic.com' },
  { value: 'openai', label: 'OpenAI', base_url: 'https://api.openai.com/v1' },
  { value: 'azure', label: 'Azure OpenAI', base_url: '', auth_type: 'api-key', api_version: '2024-10-21' },
  { value: 'gemini', label: 'Google Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { value: 'grok', label: 'xAI Grok', base_url: 'https://api.x.ai/v1' },
  { value: 'mistral', label: 'Mistral', base_url: 'https://api.mistral.ai/v1' },
  { value: 'deepseek', label: 'DeepSeek', base_url: 'https://api.deepseek.com/v1' },
  { value: 'groq', label: 'Groq', base_url: 'https://api.groq.com/openai/v1' },
  { value: 'openrouter', label: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1' },
  { value: 'ollama', label: 'Ollama', base_url: 'http://localhost:11434/v1', auth_type: 'none' },
  { value: 'custom', base_url: '' },
];

// The secret store types (server/src/secrets/providers/index.js has the same list)
// for render() output, which goes to v-html : nothing reaches it unescaped, a locale string included
// the colours of a label beside the logo : the app's pill tones, as the server keeps them
// (models/settings.model.js LABEL_COLORS)
export const LABEL_COLORS = ['blue', 'green', 'amber', 'orange', 'red', 'grey'];

const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Where a user or a group comes from, in words : Local, LDAP, Entra ID, OIDC.
 *
 * Args:
 *   t (function): the vue-i18n translate function.
 *   source (string): local, ldap, azuread or oidc.
 *
 * Returns:
 *   string: its name ; the source itself when unknown.
 */
export function sourceLabel(t, source) {
  const key = { local: 'sourceLocal', ldap: 'sourceLdap', azuread: 'sourceAzuread', oidc: 'sourceOidc' }[source];
  return key ? t(`settings.directory.${key}`) : String(source ?? '');
}

/**
 * The page of a user or a group from a directory (LDAP, Entra ID, OIDC) : its source and name in
 * the address, the name url-encoded (an Entra ID upn holds an @).
 *
 * Args:
 *   kind (string): users or groups.
 *   item (object): the row, { source, username or name }.
 *
 * Returns:
 *   string: /settings/<kind>/<source>/<name>.
 */
export function directoryPath(kind, item) {
  return `/settings/${kind}/${item.source}/${encodeURIComponent(item.username ?? item.name)}`;
}

/**
 * The empty value of a pill column (a schedule that never ran) : an en dash in a pill with no
 * colour of its own - the text's - so it lines up with the other rows' pill text rather than
 * starting at their edge, without looking like a value.
 *
 * Returns:
 *   string: the pill's HTML.
 */
export function emptyPill() {
  return `<span class="badge rounded-pill af-pill af-pill-empty"><span class="af-pill-label">–</span></span>`;
}

/**
 * A status as a pill of the shared tables, the colors of the audit log's outcomes : running in
 * blue, success in green, failed in red, anything else grey ; none, an en dash.
 *
 * Args:
 *   t (function): the vue-i18n translate function.
 *   value (string): the status (running, success, failed...).
 *
 * Returns:
 *   string: the cell's HTML, escaped.
 */
export function statusPill(t, value) {
  if (!value) return emptyPill();
  const known = { running: PILL.blue, success: PILL.green, failed: PILL.red };
  const label = known[value] ? t(`jobs.menu.${value}`) : value;
  return pill(known[value], label);
}

/**
 * A repository's last pull as a pill : running blue, success green, failed red ; never pulled
 * (no pull_status yet) an en dash. Its clone and reset write the same pull_status ; a push
 * never does, so a repository being pushed keeps its last pull here (its status, the lock any
 * git operation takes, says running then). When it ended follows it, grey.
 *
 * Args:
 *   t (function): the translation function.
 *   repo (object): the repository, with pull_status (its last pull) and pulled_at.
 *   withDate (boolean): when it ended beside it (the repository's page ; not the list's table).
 *
 * Returns:
 *   string: the pill's markup.
 */
export function repositoryPullPill(t, repo, withDate = true) {
  return statusPill(t, repo?.pull_status) + (withDate ? pillDate(repo?.pulled_at) : '');
}

/**
 * When a repository's last pull or push ended, beside its pill : grey, in the user's zone and date
 * format ; nothing when it never ran.
 *
 * Args:
 *   value (string): the server's timestamp, or none.
 *
 * Returns:
 *   string: the date's markup, escaped, or ''.
 */
function pillDate(value) {
  const text = value ? Helpers.formatServerDate(value) : '';
  return text ? ` <span class="af-pill-date">${esc(text)}</span>` : '';
}

// the LDAP directory whose members keep their short names (server/src/lib/ldapDirectories.js)
const LDAP_DEFAULT = 'main';

/**
 * The "Default" badge after the type or the name of the record that is the default : a
 * runner the default of its type, the mail channel the app sends with, the SSO provider its type
 * signs in with, the main LDAP directory. A badge rather than a column of one tick : the shape
 * of the users' "Never signed in" and the roles' "Required", dark grey (af-default-badge).
 *
 * Args:
 *   t (function): the translation function.
 *   on (boolean): whether the record is the default.
 *
 * Returns:
 *   string: the badge's HTML (its label escaped), "" when not.
 */
export function defaultNote(t, on) {
  return on ? ` <span class="badge af-default-badge ms-2">${escapeHtml(t('settings.common.defaultNote'))}</span>` : '';
}

/**
 * A repository's push as a pill : a push running blue ; its last push failed red ; else changes
 * saved here and not pushed yet, pending changes in the designer's push orange (something
 * waits) ; else its last push worked, success green ; never pushed (or a repository the app does
 * not write to) an en dash, as a pull that never ran. When the last push ended follows it, grey.
 *
 * Args:
 *   t (function): the translation function.
 *   repo (object): the repository, with unpushed, push_status and pushed_at.
 *   withDate (boolean): when it ended beside it (the repository's page ; not the list's table).
 *
 * Returns:
 *   string: the pill's markup.
 */
export function repositoryPushPill(t, repo, withDate = true) {
  const date = withDate ? pillDate(repo?.pushed_at) : '';
  if (repo?.push_status === 'running' || repo?.push_status === 'failed') return statusPill(t, repo.push_status) + date;
  if (repo?.unpushed) {
    return pill(PILL.unpushed, t('settings.repositories.notPushed'), t('settings.repositories.notPushedHint')) + date;
  }
  return repo?.push_status === 'success' ? statusPill(t, 'success') + date : emptyPill();
}

/**
 * A runner's registration as a pill, as a repository's status : automatic (its RTE registered
 * it and writes its heartbeat) blue, unresponsive (the heartbeat stopped, removed after 10
 * minutes) amber, manual (added by hand, through the api or by the config seed) grey.
 *
 * Args:
 *   t (function): the translation function.
 *   state (string): automatic, unresponsive, or none (manual).
 *
 * Returns:
 *   string: the pill's HTML, escaped.
 */
/**
 * A schedule's last launch as a pill : its outcome as a job's status (success green, failed red),
 * or Starting... blue while the scheduler is launching it now (its state queued or running, a
 * second or so) ; never launched an en dash.
 *
 * Args:
 *   t (function): the translation function.
 *   schedule (object): the schedule, with status (its last launch) and state (idle, queued, running).
 *
 * Returns:
 *   string: the pill's HTML, escaped.
 */
export function schedulePill(t, schedule) {
  if (schedule?.state === 'queued' || schedule?.state === 'running')
    return pill(PILL.blue, t('settings.schedules.starting'));
  return statusPill(t, schedule?.status);
}

/**
 * How a schedule is timed, as its dialog and its page offer the choice : once (a one time run), on
 * an iCal rrule, or on a cron (a new schedule's, as before) - the same three for a schedule of the
 * app and one of a schedules repository.
 *
 * Args:
 *   item (object): the schedule ({ one_time_run (the moment of its one run), rrule }), or none
 *     for a new one.
 *
 * Returns:
 *   string: cron, rrule or once.
 */
export function timingKind(item) {
  if (String(item?.one_time_run ?? '').trim()) return 'once';
  if (String(item?.rrule ?? '').trim()) return 'rrule';
  return 'cron';
}

/**
 * The timing fields a schedule is saved with, from the kind chosen : that kind's own value, the
 * other two emptied (the server keeps the one given, for the app's schedule and in a repository's
 * entry alike).
 *
 * Args:
 *   kind (string): cron, rrule or once (timingKind).
 *   item (object): the schedule's values ({ cron, rrule, one_time_run (its moment), ... }).
 *
 * Returns:
 *   object: the values, with one_time_run, cron and rrule set for that kind.
 */
export function scheduleTiming(kind, item) {
  return {
    ...item,
    one_time_run: kind === 'once' ? item.one_time_run || null : null,
    cron: kind === 'cron' ? item.cron || '' : '',
    rrule: kind === 'rrule' ? String(item.rrule || '').trim() : '',
  };
}

// ─── SSO providers (Access > SSO) ────────────────────────────────────────────
// the types a provider can be, in the order the wizard offers them : the two sign-in ones, then
// JWT Authentication (#1619), which signs no one in : the API accepts its issuer's bearer tokens
export const SSO_TYPES = ['azuread', 'oidc', 'jwt'];
// the fields of a JWT Authentication provider, on its Credentials tab (no credential, no client) :
// [key, label, help, icon, placeholder] ; the issuer and the audience required
export const JWT_FIELDS = [
  [
    'issuer',
    'settings.oauth2.issuerUrl',
    'settings.oauth2.issuerUrlHelp',
    'globe',
    'https://idp.example.com/realms/main',
  ],
  ['audience', 'settings.oauth2.audience', 'settings.oauth2.audienceHelp', 'bullseye', 'ansibleforms'],
  ['username_claim', 'settings.oauth2.usernameClaim', 'settings.oauth2.usernameClaimHelp', 'user', 'email'],
  ['groups_claim', 'settings.oauth2.groupsClaim', 'settings.oauth2.groupsClaimHelp', 'users', 'groups'],
];
export const JWT_REQUIRED = ['issuer', 'audience'];

// ─── notification channels (Connections > Notifications) ─────────────────────
// the types a channel can be, in the order the wizard offers them, and each one's icon
export const CHANNEL_TYPES = ['mail', 'slack', 'teams', 'telegram', 'webhook'];
export const CHANNEL_ICONS = {
  mail: 'envelope',
  slack: 'fab,slack',
  teams: 'fab,microsoft',
  telegram: 'fab,telegram',
  webhook: 'globe',
};
// the placeholders a webhook's payload may use, as its help lists them (written out here : the
// translations cannot hold a brace)
export const PAYLOAD_PLACEHOLDERS = [
  'title',
  'text',
  'status',
  'statusMessage',
  'event',
  'jobId',
  'form',
  'user',
  'link',
  // an approval's (server lib/approvalLinks.js), empty for every other notification
  'approveLink',
  'rejectLink',
]
  .map((name) => `{{${name}}}`)
  .join(', ');
// the body a webhook channel sends when it has none of its own (models/notificationChannel.js)
export const DEFAULT_PAYLOAD = `{
  "title": "{{title}}",
  "text": "{{text}}",
  "status": "{{status}}",
  "event": "{{event}}",
  "job": { "id": "{{jobId}}", "form": "{{form}}", "user": "{{user}}" },
  "link": "{{link}}"
}`;

/**
 * A channel's type : one of CHANNEL_TYPES, mail when it has none yet.
 *
 * Args:
 *   item (object): the channel (or the one being made).
 *
 * Returns:
 *   string: its type.
 */
export function channelType(item) {
  return CHANNEL_TYPES.includes(item?.type) ? item.type : 'mail';
}

/**
 * Whether a channel is a mail one without a credential : it then sends through its own server,
 * port and TLS, without a login (a relay), and needs its server.
 *
 * Args:
 *   item (object): the channel (or the one being made).
 *
 * Returns:
 *   boolean: true for a mail channel that names no credential.
 */
export function mailWithoutCredential(item) {
  return channelType(item) === 'mail' && !String(item?.credential ?? '').trim();
}

/**
 * Whether a mail channel sends through its own server, port and TLS : without a credential (a
 * relay), or with an smtp credential that holds no server (one made before credentials held it),
 * whose login then signs in to the channel's own server. Its page shows and saves them only
 * then ; a credential with its server, or an Entra ID one, is where the mail goes, and a
 * credential not in the list (not loaded) leaves them as they are stored.
 *
 * Args:
 *   item (object): the channel (or the one being edited).
 *   credentials (object[]): the credentials, as the API lists them ({ name, credential_type,
 *     host }).
 *
 * Returns:
 *   boolean: true when the channel's own server is where it sends.
 */
export function mailOwnServer(item, credentials) {
  if (channelType(item) !== 'mail') return false;
  if (mailWithoutCredential(item)) return true;
  const cred = (credentials || []).find((c) => c?.name === item.credential);
  return !!cred && cred.credential_type === 'smtp' && !String(cred.host ?? '').trim();
}

// how a Slack channel posts : an incoming webhook (links to the app), or a Slack app whose bot posts
// with Approve and Reject buttons that vote from Slack itself
export const SLACK_DELIVERIES = ['webhook', 'app'];

/**
 * Whether a channel is a Slack app (its delivery app) rather than an incoming webhook.
 *
 * Args:
 *   row (object): the channel, or the wizard's item.
 *
 * Returns:
 *   boolean: true for a Slack channel delivered by a Slack app.
 */
export function isSlackApp(row) {
  return channelType(row) === 'slack' && row?.delivery === 'app';
}

/**
 * Whose token a channel's token credential is, for its label and help : a Telegram bot's, a Slack
 * app's bot, or a webhook's bearer token.
 *
 * Args:
 *   row (object): the channel, or the wizard's item.
 *
 * Returns:
 *   string: telegram, slack or webhook.
 */
export function tokenKind(row) {
  if (channelType(row) === 'telegram') return 'telegram';
  return isSlackApp(row) ? 'slack' : 'webhook';
}

/**
 * A Slack channel's deliveries as radio options, each its label and a few words.
 *
 * Args:
 *   t (function): the translation function.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per delivery.
 */
export function slackDeliveryOptionList(t) {
  return SLACK_DELIVERIES.map((value) => ({
    value,
    label: t(`settings.notificationChannels.delivery_${value}`),
    hint: t(`settings.notificationChannels.deliveryHint_${value}`),
  }));
}

/**
 * A Slack app's Socket Mode connection as a pill, as a runner's socket : connected green,
 * connecting blue, not connected red (why in its title), turned off grey.
 *
 * Args:
 *   t (function): the translation function.
 *   connection (object): the channel's connection, { state, message }, from the API.
 *
 * Returns:
 *   string: the pill's HTML, escaped ; a dash while it is not known.
 */
export function slackConnectionPill(t, connection) {
  const state = connection?.state;
  const nc = (key, params) => t(`settings.notificationChannels.${key}`, params);
  if (state === 'connected') return pill(PILL.green, nc('connection_connected'));
  if (state === 'connecting') return pill(PILL.blue, nc('connection_connecting'));
  if (state === 'off') return pill(PILL.grey, nc('connection_off'));
  if (state === 'error' || state === 'closed')
    return pill(
      PILL.red,
      nc('connection_closed'),
      connection.message ? nc('connection_error', { message: connection.message }) : '',
    );
  return '-';
}

/**
 * Where a channel sends, as the list shows it : a mail server's host and port, a webhook's host,
 * a Telegram chat ; a Slack or Teams webhook's address is a secret, so only its kind.
 *
 * Args:
 *   t (function): the translation function.
 *   row (object): the channel.
 *
 * Returns:
 *   string: the address.
 */
export function channelAddress(t, row) {
  const type = channelType(row);
  if (type === 'mail') return row?.server ? `${row.server}:${row.port || 25}` : '';
  if (type === 'slack' && isSlackApp(row))
    return row?.chat_id ? t('settings.notificationChannels.addressSlackApp', { chat: row.chat_id }) : '';
  if (type === 'slack' || type === 'teams') return t('settings.notificationChannels.addressWebhook');
  if (type === 'telegram')
    return row?.chat_id ? t('settings.notificationChannels.addressChat', { chat: row.chat_id }) : '';
  try {
    return new URL(row?.url).host;
  } catch {
    return row?.url || '';
  }
}

/**
 * What a syslog server gets, as text : the audit log, the server log, or both.
 *
 * Args:
 *   t (function): the translation function.
 *   value (string): log, audit or both.
 *
 * Returns:
 *   string: the label, escaped.
 */
export function syslogReceivesText(t, value) {
  const key = ['log', 'audit', 'both'].includes(value) ? value : 'both';
  return esc(t(`settings.syslogServers.receives_${key}`));
}

/**
 * Where a syslog server listens, as its table shows it : host:port, or the socket's path.
 *
 * Args:
 *   server (object): the server.
 *
 * Returns:
 *   string: the address.
 */
export function syslogAddress(server) {
  if (String(server?.protocol || '').startsWith('unix')) return server?.path || '';
  return server?.host ? `${server.host}:${server.port || 514}` : '';
}

/**
 * An RTE's mode as a pill : outbound blue, inbound cyan, database (deprecated) amber ; nothing
 * for another kind of runner.
 *
 * Args:
 *   t (function): the translation function.
 *   r (object): the runner.
 *
 * Returns:
 *   string: the pill's HTML, escaped.
 */
export function rteModePill(t, r) {
  if (r?.type !== 'rte') return '';
  const mode = r.rte_mode || 'database';
  const colour = { outbound: PILL.blue, inbound: PILL.cyan, database: PILL.amber }[mode] || PILL.grey;
  // the label without what follows in brackets ("Database (deprecated)") : the pill's colour and
  // its hint say it, the column stays narrow
  const label = t(`settings.runners.rteMode_${mode}`).replace(/\s*[(（].*[)）]\s*$/, '');
  return pill(colour, label, t(`settings.runners.rteMode_${mode}Hint`));
}

/**
 * A socket-mode RTE's socket as a pill : connected (its app node, version and load in its
 * tooltip) or not ; nothing for a runner without a socket.
 *
 * Args:
 *   t (function): the translation function.
 *   r (object): the runner, with the socket the api adds (runner.controller.js withSocket).
 *
 * Returns:
 *   string: the pill's HTML, escaped.
 */
export function socketPill(t, r) {
  if (!r?.socket) return '';
  if (!r.socket.connected)
    return pill(PILL.red, t('settings.runners.socketDisconnected'), t('settings.runners.socketDisconnectedHint'));
  const cap = r.socket.capacity || {};
  const title = t('settings.runners.socketHint', {
    node: r.socket.node || '?',
    version: r.socket.version || '?',
    running: cap.running ?? 0,
    max: cap.maxJobs || '∞',
  });
  return pill(PILL.green, t('settings.runners.socketConnected'), title);
}

/**
 * An announcement's type as a pill, in its colour : info blue, warning amber, danger red.
 *
 * Args:
 *   t (function): the translation function.
 *   level (string): info, warning or danger.
 *
 * Returns:
 *   string: the pill's HTML, escaped.
 */
export function announcementLevelPill(t, level) {
  const known = { info: PILL.blue, warning: PILL.amber, danger: PILL.red };
  const key = known[level] ? level : 'info';
  return pill(known[key], t(`settings.interface.banner_${key}`));
}

// how a user signed in, as the disclaimer's acceptances name it
export const SIGN_IN_TYPES = { local: 'Local', ldap: 'LDAP', azuread: 'Microsoft Entra ID', oidc: 'OpenID Connect' };

// what a credential is for (its type) ; the dialog and its page list them by name
// userpass : a user and a password for any login, the default ; ssh : one for SSH to a server ;
// then a secret store's and a runner's, each with its server
export const CREDENTIAL_TYPES = [
  'userpass',
  'ssh',
  'git',
  'api',
  'database',
  'smtp',
  'ldap',
  'entraid',
  'oidc',
  'vault',
  'cyberark',
  'rte',
  'awx',
  'aap',
  'ascender',
  'semaphore',
  'rundeck',
  'jenkins',
  // what a builder pushes an EE image with, and signs it with
  'registry',
  'signing_key',
  // the token of a trace collector (Connections > Tracing)
  'tracing',
  // one of the Designer's credential types : its fields are the type's
  'custom',
];
// the types that carry the server they log in to (server : models/credential.model.v2.js URL_TYPES)
export const SERVER_CREDENTIAL_TYPES = [
  'vault',
  'cyberark',
  'rte',
  'awx',
  'aap',
  'ascender',
  'semaphore',
  'rundeck',
  'jenkins',
];

/**
 * Whether a credential of a type needs its server's address : every one that has one but a
 * runner's token, as a runner or a builder that dials the controller has no address (the server
 * asks for it when the runner that names it is dialed).
 *
 * Args:
 *   type (string): the credential's type.
 *
 * Returns:
 *   boolean: true when the address is required.
 */
export const needsServer = (type) => SERVER_CREDENTIAL_TYPES.includes(type) && type !== 'rte';
// the types that may carry a host and an optional port : those that connect there (ssh, a
// database, a mail server, a directory) and those whose host and port are only handed to the
// playbook and the expressions with the credential (a user and password, an api one)
export const OPTIONAL_HOST_CREDENTIAL_TYPES = ['userpass', 'api'];
export const HOST_CREDENTIAL_TYPES = ['ssh', 'database', 'smtp', 'ldap', ...OPTIONAL_HOST_CREDENTIAL_TYPES];
// the types that log in with a token only : no user
export const TOKEN_CREDENTIAL_TYPES = ['vault', 'rte', 'semaphore', 'rundeck'];
// an example server of each : an awx one's with its API path (AAP 2.5+ behind its gateway)
export const CREDENTIAL_SERVER_EXAMPLE = {
  vault: 'https://vault.example.com:8200',
  cyberark: 'https://ccp.example.com',
  rte: 'https://rte-vmware:8000',
  awx: 'https://awx.example.com/api/v2',
  aap: 'https://aap.example.com/api/controller/v2',
  ascender: 'https://ascender.example.com/api/v2',
  semaphore: 'https://semaphore.example.com',
  rundeck: 'https://rundeck.example.com',
  jenkins: 'https://jenkins.example.com',
};

/**
 * What an empty credential dropdown says : no credential of the type it lists yet.
 *
 * Args:
 *   t (function): the translation.
 *   type (string): the credential type the dropdown lists.
 *
 * Returns:
 *   string: the message, the type by its name.
 */
export function noCredentialsText(t, type) {
  return t('settings.credentials.noneOfType', { type: t(`settings.credentials.type_${type}`) });
}

/**
 * What a credential's fields are called for its type, and what they say : a CyberArk's user is its
 * AppID, an RTE's password its RTE_TOKEN, an AWX's a token or a password, an smtp one's user and
 * password optional (none for a relay), a runner's server its address with what it ends with.
 *
 * Args:
 *   t (function): the translation.
 *   type (string): the credential type.
 *   awxAuth (string): an AWX, AAP or Ascender one's sign-in, token or password (awx_auth).
 *   gitAuth (string): a git one's sign-in, token or password (git_auth).
 *
 * Returns:
 *   object: { user, password, passwordHelp, serverHelp } ; null where the default fits.
 */
export function credentialLabels(t, type, awxAuth = 'token', gitAuth = 'token') {
  const awx = AWX_CREDENTIAL_TYPES.includes(type);
  // an AWX, AAP or Ascender one : a token, or a user and its password (awx_auth)
  const awxPassword = awx && awxAuth === 'password';
  // a git one : its user, and a token or that user's password (git_auth)
  const gitToken = type === 'git' && gitAuth !== 'password';
  return {
    user:
      {
        cyberark: t('settings.secretStores.appId'),
        ldap: t('settings.ldap.bindUserDn'),
        entraid: t('settings.oauth2.clientId'),
        oidc: t('settings.oauth2.clientId'),
      }[type] || null,
    password:
      {
        // its bind user's password
        ldap: t('settings.ldap.bindPassword'),
        entraid: t('settings.oauth2.clientSecret'),
        oidc: t('settings.oauth2.clientSecret'),
        vault: t('settings.fields.token'),
        rte: t('settings.fields.token'),
        tracing: t('settings.fields.token'),
        semaphore: t('settings.credentials.apiToken'),
        rundeck: t('settings.credentials.apiToken'),
        jenkins: t('settings.credentials.apiToken'),
        registry: t('settings.credentials.registryPassword'),
      }[type] ||
      (awx ? (awxPassword ? t('settings.fields.password') : t('settings.fields.token')) : null) ||
      (gitToken ? t('settings.fields.token') : null),
    // an smtp one : both left empty for a mail server that takes mail without a login (a relay)
    passwordHelp:
      {
        rte: t('settings.credentials.rteTokenHelp'),
      }[type] || null,
    serverHelp: SERVER_CREDENTIAL_TYPES.includes(type)
      ? ['vault', 'cyberark'].includes(type)
        ? t('settings.credentials.serverHelp')
        : t(`settings.runners.uriHelp_${type}`)
      : null,
  };
}

// The flavours of an awx runner (server/src/models/runner.model.js has the same list) : which
// product it is (its uri carries its API path)
export const RUNNER_FLAVOURS = [
  { value: null, label: 'AWX' },
  { value: 'aap', label: 'Ansible Automation Platform' },
  { value: 'ascender', label: 'Ascender' },
];

// the published EE images a runner's container may run (publish.yml), on the app's major
// the New runner dialog's Image dropdown : its last choice, an image typed in its own field
export const RTE_OTHER_IMAGE = '__other__';
export const RTE_PUBLISHED_IMAGES = {
  full: 'ghcr.io/ansibleforms/ansibleforms-rte-full:7',
  core: 'ghcr.io/ansibleforms/ansibleforms-rte-core:7',
};

// what a runner is, in the dialog : an RTE, an awx runner of one of its flavours (none is
// AWX), a Semaphore UI, a Rundeck or a Jenkins - stored as its type and flavour
// (the RTE first, the others alphabetically)
export const RUNNER_KINDS = ['rte', 'aap', 'ascender', 'awx', 'jenkins', 'rundeck', 'semaphore'];
// the kinds that are a type of their own, signed in with a token and launching in one project (a
// Jenkins : in a folder, if any, and with its user as well)
export const PROJECT_RUNNER_KINDS = ['semaphore', 'rundeck', 'jenkins'];
// the kinds of an awx runner : a token, or a user and password
export const AWX_RUNNER_KINDS = ['awx', 'aap', 'ascender'];

/**
 * A runner's kind, from its type and flavour.
 *
 * Args:
 *   r (object): the runner (type, flavour) ; none for a new one.
 *
 * Returns:
 *   string: rte, awx, aap, ascender, semaphore, rundeck or jenkins.
 */
export function runnerKind(r) {
  if (!r?.type || r.type === 'rte') return 'rte';
  if (PROJECT_RUNNER_KINDS.includes(r.type)) return r.type;
  return ['aap', 'ascender'].includes(r.flavour) ? r.flavour : 'awx';
}

export const SECRET_STORE_TYPES = [
  { value: 'vault', label: 'HashiCorp Vault' },
  { value: 'cyberark_ccp', label: 'CyberArk Central Credential Provider', short: 'CyberArk CCP' },
];

// ─── row actions several lists share ─────────────────────────────────────────
/**
 * The Enable and Disable of a list whose records are on or off (schedules, runners, channels,
 * syslog servers, announcements, labels) : only the one that changes it is in a row's menu,
 * Enable on a record turned off, Disable on one turned on, each saving its enabled field at once
 * (action.update, AppAdminMulti), apart from the actions before them.
 *
 * Args:
 *   enableTitle (string): the Enable item's title.
 *   disableTitle (string): the Disable item's title.
 *
 * Returns:
 *   object[]: the two actions.
 */
export function enableActions(enableTitle, disableTitle, { field = 'enabled', extra = () => ({}) } = {}) {
  return [
    {
      name: 'enable',
      title: enableTitle,
      icon: 'toggle-on',
      color: 'edit',
      dividerBefore: true,
      shownWhen: (m) => !m[field],
      update: (m) => ({ [field]: 1, ...extra(m) }),
    },
    {
      name: 'disable',
      title: disableTitle,
      icon: 'toggle-off',
      color: 'edit',
      dividerBefore: true,
      shownWhen: (m) => !!m[field],
      update: (m) => ({ [field]: 0, ...extra(m) }),
    },
  ];
}

/**
 * A connection's Enabled column (a repository, a database, a secret store, a credential, a
 * registry), first in its list as the runners' : a yes or no, the row menu's Enable or Disable
 * (enableActions) and its page's switch turning it on or off ; not in the dialog, a new one is on.
 *
 * Args:
 *   t (Function): the translator.
 *
 * Returns:
 *   object: the field.
 */
export function enabledColumn(t) {
  return { key: 'enabled', label: t('settings.common.enabled'), type: 'checkbox', noInput: true };
}

/**
 * A connection's Enabled on its record page (AppAdminSingle, togglesLast) : the switch at the end
 * of its Details, its title above, On or Off beside it, written by Save.
 *
 * Args:
 *   t (Function): the translator.
 *   help (string): what turning it off does, one line.
 *
 * Returns:
 *   object: the field.
 */
export function enabledToggle(t, help) {
  return {
    key: 'enabled',
    tab: 'details',
    label: t('settings.common.enabled'),
    help,
    type: 'checkbox',
    isToggle: true,
  };
}

/**
 * The Move up and Move down of a list kept in an order of its own (the labels in the header, the
 * LDAP directories' lookup order) : one place up or down through the api's move, then the list
 * read again (action.run, AppAdminMulti), without a toast : the row moving says it.
 *
 * Args:
 *   type (string): the api's record type (label, ldapdirectory).
 *   upTitle (string): the Move up item's title.
 *   downTitle (string): the Move down item's title.
 *
 * Returns:
 *   object[]: the two actions, off on the first and the last record (its isFirst, isLast).
 */
export function moveActions(type, upTitle, downTitle) {
  const move = (direction) => async (ids) => {
    await axios.post(`/api/v2/${type}/${encodeURIComponent(ids[0])}/move`, { direction });
    return 1;
  };
  return [
    {
      name: 'move_up',
      title: upTitle,
      icon: 'arrow-up',
      color: 'change',
      dividerBefore: true,
      enabledWhen: (r) => !r.isFirst,
      done: false,
      run: move('up'),
    },
    {
      name: 'move_down',
      title: downTitle,
      icon: 'arrow-down',
      color: 'change',
      enabledWhen: (r) => !r.isLast,
      done: false,
      run: move('down'),
    },
  ];
}

export default function getSettings(t) {
  // the types of a credential, in the order of their names in the language shown
  const credentialTypes = CREDENTIAL_TYPES.map((value) => ({
    value,
    label: t(`settings.credentials.type_${value}`),
    hint: t(`settings.credentials.type_${value}Hint`),
  })).sort((a, b) => a.label.localeCompare(b.label));
  const all = {
    users: {
      type: 'user',
      route: 'users',
      label: t('settings.users.label'),
      titleKey: 'users',
      description: t('settings.users.description'),
      icon: 'user',
      selectable: false,
      // the LDAP and SSO users beside the local ones (seen at sign-in, or named by a role)
      listQuery: '?directory=1',
      // a user has its own page (pages/admin/user.vue ; an LDAP or SSO user's
      // pages/admin/directory-user.vue) : its row and Edit open it, New the wizard
      openPage: (item) =>
        !item.source || item.source === 'local' ? `/settings/users/${item.id}` : directoryPath('users', item),
      // the dialog in steps : who the user is, the password (editing : left empty, it stays), the
      // group that gives the roles, then the roles given to the user itself (pages/admin/users.vue
      // gives the roles to pick from, and gives those picked once the user is created)
      steps: [
        { key: 'user', label: t('settings.users.stepUser') },
        { key: 'password', label: t('settings.users.stepPassword') },
        { key: 'group', label: t('settings.users.stepGroup') },
        { key: 'roles', label: t('settings.settingsPage.roles'), count: (item) => (item.role_names || []).length },
      ],
      // the roles picked are not the user's own field : given after it is created
      beforeSave: ({ role_names: _roles, password_repeat: _repeat, ...user }) => user,
      // in the row menu : editing, the groups, the password, then Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        // the user's Groups tab, its Add group dialog open
        {
          name: 'add_group',
          title: t('settings.users.addToGroup'),
          icon: 'users',
          color: 'edit',
          dividerBefore: true,
          to: (u) => ({ path: `/settings/users/${u.id}/groups`, query: { add: '1' } }),
          // a local user's : an LDAP or SSO user's groups come from its directory
          shownWhen: (u) => !u.source || u.source === 'local',
        },
        {
          name: 'change_password',
          title: t('settings.common.changePassword'),
          icon: 'lock',
          color: 'change',
          dividerBefore: true,
          // a local user's : an LDAP or SSO user's password is its directory's
          shownWhen: (u) => !u.source || u.source === 'local',
        },
        // its sign-in, for every user : blocked (asked first, users.vue) or allowed again ; never
        // the admin user, the way back in
        {
          name: 'block_sign_in',
          title: t('settings.directory.blockSignIn'),
          icon: 'ban',
          color: 'change',
          dividerBefore: true,
          shownWhen: (u) => !u.blocked && !(u.username === 'admin' && (!u.source || u.source === 'local')),
        },
        {
          name: 'allow_sign_in',
          title: t('settings.directory.allowSignIn'),
          icon: 'circle-check',
          color: 'change',
          dividerBefore: true,
          shownWhen: (u) => !!u.blocked,
        },
        {
          name: 'delete',
          title: t('common.delete'),
          icon: 'trash',
          color: 'delete',
          // the admin user is the way back in : never deleted (the server refuses it too) ; an
          // LDAP or SSO user is forgotten from its page, never deleted here
          enabledWhen: (u) => u.username !== 'admin' && (!u.source || u.source === 'local'),
          shownWhen: (u) => !u.source || u.source === 'local',
        },
      ],
      fields: [
        {
          key: 'id',
          label: t('settings.fields.id'),
          sortable: false,
          required: false,
          noInput: true,
          hidden: true,
          icon: 'key',
        },
        {
          key: 'username',
          label: t('settings.fields.username'),
          sortable: true,
          required: true,
          icon: 'user',
        },
        // where the user comes from : local, or its directory (LDAP, Entra ID, OIDC) ; an LDAP or
        // SSO user's sign-in blocked, or never signed in, said beside it
        {
          key: 'source',
          label: t('settings.directory.source'),
          noInput: true,
          sortable: true,
          render: (v, row) =>
            escapeHtml(sourceLabel(t, v || 'local')) +
            (row?.blocked
              ? ` <span class="badge af-blocked-badge ms-2">${escapeHtml(t('settings.directory.blockedShort'))}</span>`
              : v && v !== 'local' && !row?.seen
                ? ` <span class="badge af-required-badge ms-2">${escapeHtml(t('settings.directory.neverSignedIn'))}</span>`
                : ''),
        },
        // who the user is, or what the account is for (a service account)
        {
          key: 'description',
          label: t('settings.fields.description'),
          sortable: true,
          required: false,
          icon: 'info-circle',
        },
        {
          key: 'password',
          step: 'password',
          // shown when editing too, as ******** : left empty, the stored one stays
          onEdit: true,
          label: t('settings.fields.password'),
          type: 'password',
          sortable: false,
          required: true,
          hidden: true,
          icon: 'lock',
        },
        {
          // typed twice when the user is made : the dialog's only, never sent (beforeSave)
          key: 'password_repeat',
          step: 'password',
          label: t('settings.common.repeatPassword'),
          type: 'password',
          required: true,
          noTable: true,
          hidden: true,
          icon: 'lock',
          validator: (value, item) => (value === item.password ? '' : t('settings.common.passwordsDiffer')),
        },
        {
          key: 'email',
          label: t('settings.fields.email'),
          type: 'email',
          sortable: false,
          required: false,
          icon: 'envelope',
        },
        {
          key: 'group_id',
          // in the dialog, not in the table : the user's page has a Groups tab
          noTable: true,
          step: 'group',
          label: t('settings.fields.group'),
          type: 'select',
          sortable: false,
          required: true,
          icon: 'users',
          parent: 'group',
          values: 'group',
          valueKey: 'id',
          labelKey: 'name',
        },
        // the New wizard's Roles step : the roles to give the user, each in its dropdown
        // (AppPickList) ; the dialog only, given once the user is created
        {
          key: 'role_names',
          step: 'roles',
          label: t('settings.settingsPage.roles'),
          type: 'component',
          component: defineAsyncComponent(() => import('@/components/AppPickList.vue')),
          initial: () => [],
          props: (item) => ({
            modelValue: item.role_names || [],
            icon: 'user-shield',
            addLabel: t('settings.settingsPage.addRole'),
            emptyText: t('settings.users.noRole'),
            'onUpdate:modelValue': (v) => {
              item.role_names = v;
            },
          }),
          hidden: true,
          noTable: true,
        },
        // its latest sign-in, local or LDAP or SSO, in the user's zone : an account no one uses
        // stands out ; none recorded yet, an en dash
        {
          key: 'last_login',
          label: t('settings.directory.lastLogin'),
          noInput: true,
          sortable: true,
          type: 'datetime',
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        // how many groups the user is in : a column, last, to the right ; not in the dialog
        {
          key: 'group_ids',
          label: t('sidebar.groups'),
          noInput: true,
          align: 'end',
          sortValue: (row) => (row.group_ids || []).length,
          render: (v) => String((v || []).length),
        },
        // how many roles the user has, default included (the server counts them, lib/roleCounts.js)
        {
          key: 'role_count',
          label: t('settings.settingsPage.roles'),
          noInput: true,
          align: 'end',
          render: (v) => (v ? String(v) : '–'),
        },
        // how many stored jobs it keeps, and how many jobs it planned with Run later (the server
        // counts them, lib/jobCounts.js) : off by default, the Columns menu shows them
        {
          key: 'stored_job_count',
          label: t('settings.storedJobs.labelPlural'),
          noInput: true,
          hidden: true,
          align: 'end',
          render: (v) => (v ? String(v) : '–'),
        },
        {
          key: 'schedule_count',
          label: t('settings.schedules.labelPlural'),
          noInput: true,
          hidden: true,
          align: 'end',
          render: (v) => (v ? String(v) : '–'),
        },
      ],
    },
    groups: {
      type: 'group',
      label: t('settings.groups.label'),
      titleKey: 'groups',
      description: t('settings.groups.description'),
      icon: 'users',
      selectable: false,
      children: [
        {
          type: 'user',
          label: t('settings.users.label'),
          labelPlural: t('settings.users.labelPlural'),
          icon: 'user',
          // every group of a user (its first one and the others), not its first only
          key: 'group_ids',
        },
      ],
      // the LDAP and SSO groups beside the local ones (seen at a sign-in, or named by a role)
      listQuery: '?directory=1',
      // New in steps : what the group is, its users, its roles (pages/admin/groups.vue gives the
      // users and roles to pick from, and adds those picked once the group is created)
      steps: [
        { key: 'details', label: t('settings.common.tabDetails') },
        { key: 'users', label: t('settings.settingsPage.users'), count: (item) => (item.user_ids || []).length },
        { key: 'roles', label: t('settings.settingsPage.roles'), count: (item) => (item.role_names || []).length },
      ],
      // the users and roles picked are not the group's own fields : added after it is created
      beforeSave: ({ user_ids: _users, role_names: _roles, ...group }) => group,
      // a group has its own page (pages/admin/group.vue ; an LDAP or SSO group's
      // pages/admin/directory-group.vue) : its row and Edit open it, New the dialog
      openPage: (item) =>
        !item.source || item.source === 'local' ? `/settings/groups/${item.id}` : directoryPath('groups', item),
      // in the row menu : editing, its users, then Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        // the group's Users tab, its Add user dialog open
        {
          name: 'add_user',
          title: t('settings.groups.addUserToGroup'),
          icon: 'user',
          color: 'edit',
          dividerBefore: true,
          to: (g) => ({ path: `/settings/groups/${g.id}/users`, query: { add: '1' } }),
          // its users come from its directory
          enabledWhen: (g) => !g.source || g.source === 'local',
        },
        {
          name: 'delete',
          title: t('common.delete'),
          icon: 'trash',
          color: 'delete',
          // the admins group is never deleted (the server refuses it too) ; an LDAP or SSO group
          // lives in its directory
          enabledWhen: (g) => g.name !== 'admins' && (!g.source || g.source === 'local'),
        },
      ],
      fields: [
        {
          key: 'id',
          label: t('settings.fields.id'),
          sortable: false,
          required: false,
          noInput: true,
          hidden: true,
          icon: 'key',
        },
        {
          key: 'name',
          // as wide as the longest name (v-fit-columns), the spacer after the counts
          label: t('settings.fields.name'),
          sortable: true,
          required: true,
          icon: 'heading',
        },
        // where the group comes from : local, or its directory (LDAP, Entra ID, OIDC)
        {
          key: 'source',
          label: t('settings.directory.source'),
          noInput: true,
          sortable: true,
          render: (v) => escapeHtml(sourceLabel(t, v || 'local')),
        },
        // what the group is for, or who owns it
        {
          key: 'description',
          label: t('settings.fields.description'),
          sortable: true,
          required: false,
          icon: 'info-circle',
        },
        // the New wizard's Users step : the local users to put in the group, each in its dropdown
        // (AppPickList) ; the dialog only, added once the group is created
        {
          key: 'user_ids',
          step: 'users',
          label: t('settings.settingsPage.users'),
          type: 'component',
          component: defineAsyncComponent(() => import('@/components/AppPickList.vue')),
          initial: () => [],
          props: (item) => ({
            modelValue: item.user_ids || [],
            icon: 'user',
            addLabel: t('settings.settingsPage.addUser'),
            emptyText: t('settings.groups.noUsers'),
            'onUpdate:modelValue': (v) => {
              item.user_ids = v;
            },
          }),
          hidden: true,
          noTable: true,
        },
        // the New wizard's Roles step : the roles to give the group, as its users
        {
          key: 'role_names',
          step: 'roles',
          label: t('settings.settingsPage.roles'),
          type: 'component',
          component: defineAsyncComponent(() => import('@/components/AppPickList.vue')),
          initial: () => [],
          props: (item) => ({
            modelValue: item.role_names || [],
            icon: 'user-shield',
            addLabel: t('settings.settingsPage.addRole'),
            emptyText: t('settings.groups.noRole'),
            'onUpdate:modelValue': (v) => {
              item.role_names = v;
            },
          }),
          hidden: true,
          noTable: true,
        },
        // how many users are in the group (the server counts them) : a column, last, to the right
        {
          key: 'user_count',
          label: t('settings.users.labelPlural'),
          noInput: true,
          align: 'end',
          // none : an en dash, as the other empty cells
          render: (v) => (v ? String(v) : '–'),
        },
        // how many roles name the group (the server counts them, lib/roleCounts.js)
        {
          key: 'role_count',
          label: t('settings.settingsPage.roles'),
          noInput: true,
          align: 'end',
          render: (v) => (v ? String(v) : '–'),
        },
      ],
      childFields: {
        user: [
          { key: 'username', label: t('settings.fields.username') },
          { key: 'email', label: t('settings.fields.email') },
          { key: 'group_id', label: t('settings.fields.group'), hidden: true },
        ],
      },
    },
    repositories: {
      type: 'repository',
      label: t('settings.repositories.label'),
      titleKey: 'repositories',
      labelPlural: t('settings.repositories.labelPlural'),
      description: t('settings.repositories.description'),
      // reloadSeconds: 7,
      icon: 'fab,git',
      idKey: 'name',
      selectable: false,
      // the list's Branch and Head right after the name, before the description ; the dialog and
      // the page keep the fields' order
      columnOrder: ['name', 'branch', 'path', 'head', 'description'],
      // a row opens the repository's page
      openPage: (item) => `/settings/repositories/${item.id}`,
      // Scheduled pull off : no schedule ; the switch itself is not stored, nor the Usage column
      beforeSave: ({ pull_scheduled, usage: _usage, ...item }) => (pull_scheduled ? item : { ...item, cron: '' }),
      // its object usages (schedules, credentials, runners ...) turned on or off ask first, one
      // question for all of them (what each will take, or let go), and say after what they did ;
      // deleting a repository that holds objects asks the same
      confirmSave: (body, original) => confirmUsageChange(t, body.name, original, body),
      afterSave: (answer) => usageToast(t, answer),
      confirmDelete: (item) => confirmUsageDelete(t, item),
      // the rows ticked are deleted at once, as every list's, but for those holding objects : each
      // of them asks its own question, from its row
      bulkDeletable: (item) => !holdsObjects(item),
      // the dialog in steps : what the repository is, the credentials to reach it, what it is used
      // for, when it syncs
      steps: [
        { key: 'repository', label: t('settings.repositories.stepRepository') },
        { key: 'credentials', label: t('settings.repositories.stepCredentials') },
        // wider : its categories, each type with its description on one line
        { key: 'usage', label: t('settings.repositories.stepUsage'), dialogSize: 'xl' },
        { key: 'schedule', label: t('settings.repositories.stepSchedule') },
      ],
      actions: [
        // in the row menu : editing, then git (Pull, Push, Reset), then its credentials, then its
        // output (both on its page), then Delete last, each apart ; the same icons as its page's buttons
        { name: 'edit', icon: 'pencil', title: t('common.edit'), color: 'edit' },
        {
          name: 'trigger',
          icon: 'download',
          title: t('settings.repositories.pull'),
          color: 'test',
          dividerBefore: true,
          // a repository turned off is neither pulled, pushed nor reset until it is on again
          enabledWhen: (r) => isEnabled(r),
        },
        {
          // only a repository the app writes to (forms, config, playbooks, workflows, inventories,
          // the objects it holds) is pushed back, and only when it has changes not pushed yet
          name: 'sync',
          enabledWhen: (r) => !!r.unpushed && isEnabled(r),
          icon: 'upload',
          title: t('settings.repositories.push'),
          color: 'test',
          dependency: USAGE_FLAGS,
        },
        {
          name: 'reset',
          icon: 'redo',
          title: t('settings.repositories.reset'),
          color: 'refresh',
          enabledWhen: (r) => isEnabled(r),
        },
        {
          // the credential git uses : its page's Credentials tab
          name: 'change_credentials',
          icon: 'key',
          title: t('settings.repositories.changeCredentials'),
          color: 'change',
          dividerBefore: true,
          to: (r) => `/settings/repositories/${r.id}/credentials`,
        },
        {
          // what git said on the last pull : its page's Last pull output tab
          name: 'preview',
          icon: 'terminal',
          title: t('settings.repositories.showPullOutput'),
          color: 'preview',
          dividerBefore: true,
          to: (r) => `/settings/repositories/${r.id}/pull-output`,
        },
        {
          // and on the last push : its page's Last push output tab
          name: 'preview_push',
          icon: 'terminal',
          title: t('settings.repositories.showPushOutput'),
          color: 'preview',
          to: (r) => `/settings/repositories/${r.id}/push-output`,
        },
        // on or off, as every list with an Enabled column (its page's switch too)
        ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
        { name: 'delete', icon: 'trash', title: t('common.delete'), color: 'delete' },
      ],
      fields: [
        // no columns : the id, and git's output (on the repository's page)
        { key: 'id', hidden: true, noInput: true, noTable: true },
        // on or off : first, as the runners' Enabled ; a new one is on
        enabledColumn(t),
        { key: 'pull_output', hidden: true, noInput: true, noTable: true },
        { key: 'push_output', hidden: true, noInput: true, noTable: true },
        {
          key: 'name',
          icon: 'heading',
          // on a narrow table the head, then the branch, are left out (hideBelow) so the name and
          // the description keep their room
          label: t('settings.fields.name'),
          placeholder: 'my_repo_name',
          readonly: false,
          required: true,
          help: t('settings.repositories.helpName'),
        },
        {
          key: 'description',
          icon: 'info-circle',
          label: t('settings.fields.description'),
          placeholder: t('settings.fields.description'),
        },
        {
          key: 'branch',
          icon: 'code-branch',
          // left out on a narrow table, after the head
          hideBelow: 740,
          label: t('settings.fields.branch'),
          placeholder: 'main',
          readonly: false,
          required: true,
          help: t('settings.repositories.helpBranch'),
        },
        {
          // the folder of it read as its root (dev, envs/prod) : empty, the whole repository ;
          // checked as it is typed, as the server checks it (lib/repositoryFolder.js)
          key: 'path',
          icon: 'folder',
          label: t('settings.repositories.folder'),
          // a column right of the branch (columnOrder), left out on a narrow table as it
          hideBelow: 740,
          help: t('settings.repositories.helpFolder'),
          validator: (value) => repositoryFolderError(t, value),
        },
        // a commit's 7 characters
        { key: 'head', label: t('settings.fields.head'), noInput: true, hideBelow: 900 },
        // its last pull (clone or reset) : running, success or failed (pull_status ; the column
        // keeps its key, status, so the columns a user chose stay as they were)
        {
          key: 'status',
          label: t('settings.fields.pull'),
          noInput: true,
          render: (v, row) => repositoryPullPill(t, row, false),
          sortValue: (r) => ({ failed: 0, running: 1, success: 2 })[r.pull_status] ?? 3,
        },
        // its push : running, failed, changes saved here (the designer's Save) and not pushed yet,
        // pushed, or none
        {
          key: 'unpushed',
          label: t('settings.fields.push'),
          noInput: true,
          render: (v, row) => repositoryPushPill(t, row, false),
          sortValue: (r) =>
            ({ failed: 0, running: 1 })[r.push_status] ?? (r.unpushed ? 2 : r.push_status === 'success' ? 3 : 4),
        },
        {
          // a credential of Connections > Credentials, or a New one : the user and password git
          // uses
          key: 'credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.repositories.credential'),
          help: t('settings.repositories.helpCredential'),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          hidden: true,
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          // a credential for git
          createDefaults: { credential_type: 'git' },
        },
        {
          key: 'user',
          // in the credential now ; kept on the record for the repositories that still have one,
          // no column
          noInput: true,
          noTable: true,
          icon: 'user',
          label: t('settings.fields.username'),
          placeholder: 'my-user',
          hidden: true,
        },
        {
          key: 'password',
          // in the credential now : on no step of the dialog, only behind Change password for the
          // repositories that still have their own
          step: 'own',
          icon: 'lock',
          label: t('settings.fields.password'),
          type: 'password',
          placeholder: t('settings.repositories.placeholderPassword'),
          hidden: true,
        },
        {
          key: 'uri',
          icon: 'fab,git',
          label: t('settings.fields.uri'),
          placeholder: 'https://github.com/account/repo.git',
          required: true,
          hidden: true,
          help: t('settings.repositories.helpUri'),
        },
        {
          // pulled on a schedule or not : not stored, read from the schedule (beforeSave clears
          // the schedule when off)
          key: 'pull_scheduled',
          step: 'schedule',
          type: 'checkbox',
          label: t('settings.repositories.scheduledPull'),
          help: t('settings.repositories.helpScheduledPull'),
          hidden: true,
          noTable: true,
          initial: (r) => !!(r?.cron && String(r.cron).trim()),
        },
        {
          key: 'cron',
          step: 'schedule',
          icon: 'stopwatch',
          // under Scheduled Pull : what it schedules is said there
          label: t('settings.repositories.stepSchedule'),
          type: 'cron',
          hidden: true,
          // only with Scheduled pull on, and then needed : the switch on with no schedule
          // would save as off
          dependency: 'pull_scheduled',
          required: true,
          validator: cronValidator(t),
        },
        {
          key: 'rebase_on_start',
          step: 'schedule',
          type: 'checkbox',
          label: t('settings.repositories.cloneOnStart'),
          columnLabel: t('settings.repositories.cloneOnStartShort'),
          help: t('settings.repositories.helpCloneOnStart'),
          hidden: true,
        },
        {
          // what the app reads from it : its usage types under their five headings, ticked one by one
          // or a heading at once (AppRepositoryUsage) ; no column in the list, its page says it
          key: 'usage',
          step: 'usage',
          type: 'usage',
          noTable: true,
        },
      ],
    },
    oauth2_providers: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.oauth2'),
      type: 'oauth2',
      route: 'oauth2',
      label: t('settings.oauth2.label'),
      titleKey: 'sso',
      labelPlural: t('settings.oauth2.labelPlural'),
      description: t('settings.oauth2.description'),
      icon: 'right-to-bracket',
      selectable: false,
      // a provider has its own page (pages/admin/sso-provider.vue) : its row and Edit open it, Add the wizard
      openPage: (item) => `/settings/sso/${item.id}`,
      // the dialog in steps, as its page's tabs : its details, its type, as whom and where it signs
      // in (a credential of its type : the app registration, its redirect URL too), its groups. The help a provider
      // needs (the permissions of an Entra ID app, what Open ID was tested with) is in the step it
      // is for
      steps: [
        { key: 'provider', label: t('settings.common.tabDetails') },
        {
          key: 'type',
          label: t('settings.oauth2.stepType'),
          notes: (item) => [item.provider === 'oidc' && { text: t('admin.oauth2.openIdTestedWith') }],
        },
        {
          // as whom and where : a credential of its type (an entraid one with its tenant, an oidc
          // one with its issuer) ; the permissions the Entra ID app needs
          key: 'credentials',
          label: t('settings.common.tabCredentials'),
          notes: (item) => [
            item.provider === 'azuread' && {
              title: t('admin.oauth2.requiredPermissions'),
              items: [t('admin.oauth2.delegatedUserRead'), t('admin.oauth2.delegatedGroupRead')],
            },
          ],
        },
        {
          key: 'groups',
          label: t('settings.oauth2.stepGroups'),
          notes: (item) => [
            item.provider === 'azuread' && {
              title: t('admin.oauth2.groupMembership'),
              items: [t('admin.oauth2.groupsFromGraph'), t('admin.oauth2.groupsRoleMapping')],
            },
            // the groups of its tokens' groups claim, named as an Open ID sign-in's
            item.provider === 'jwt' && { text: t('admin.oauth2.jwtGroupsRoleMapping') },
          ],
        },
      ],
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        // on or off, as every list with an Enabled column : turned on, the others of its type stop
        // being the one its type signs in with (oauth2.model), so its type goes along
        ...enableActions(t('settings.common.enable'), t('settings.common.disable'), {
          field: 'enable',
          extra: (p) => ({ provider: p.provider }),
        }),
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        // the provider its type's login button signs in with (one per type) : a yes / no column,
        // not in the dialog ; a new one is it when its type has none, another is chosen with Use for
        // sign-in
        {
          // on or off : one per type at most is on (turning one on turns the others of its type
          // off), the one its login button signs in with - an Enabled column, as every list's
          key: 'enable',
          label: t('settings.oauth2.active'),
          type: 'checkbox',
          noInput: true,
        },
        { key: 'name', label: t('settings.fields.name'), required: true, icon: 'heading' },
        {
          // its type : radios, each its label and a few words ; set when it is made, it stays
          key: 'provider',
          step: 'type',
          label: t('settings.oauth2.provider'),
          // in the table : Type, as every list's
          columnLabel: t('settings.oauth2.stepType'),
          type: 'radio',
          required: true,
          options: SSO_TYPES.map((value) => ({
            value,
            label: t(`settings.oauth2.type_${value}`),
            hint: t(`settings.oauth2.typeHint_${value}`),
          })),
          initial: (r) => r?.provider || 'azuread',
          render: (v) => esc(t(`settings.oauth2.type_${SSO_TYPES.includes(v) ? v : 'oidc'}`)),
        },
        { key: 'description', label: t('settings.fields.description'), required: false, icon: 'info-circle' },
        {
          // in its credential now (an entraid one) ; kept on the record for the providers that still
          // have one
          key: 'tenant_id',
          noInput: true,
          hidden: true,
          noTable: true,
        },
        {
          // in its credential now ; kept on the record for the providers that still have one
          key: 'client_id',
          noInput: true,
          hidden: true,
          noTable: true,
        },
        // a JWT Authentication provider's : its tokens' issuer and audience, the claims of its user
        // and groups (JWT_FIELDS) ; an Open ID provider's issuer is in its credential now, kept on
        // the record for the providers that still have one
        ...JWT_FIELDS.map(([key, label, help, icon, placeholder]) => ({
          key,
          step: 'credentials',
          label: t(label),
          help: t(help),
          icon,
          placeholder,
          required: JWT_REQUIRED.includes(key),
          dependency: 'provider',
          dependencyValues: ['jwt'],
          hidden: true,
          noTable: true,
        })),
        {
          // in its credential now ; kept on the record for the providers that still have one
          key: 'client_secret',
          noInput: true,
          hidden: true,
          noTable: true,
        },
        {
          // an sso credential of Connections > Credentials instead : its user the client id, its
          // password the client secret (which can then come from a secret store)
          key: 'credential',
          step: 'credentials',
          label: t('settings.oauth2.credential'),
          help: t('settings.oauth2.credentialHelp'),
          required: true,
          type: 'select',
          icon: 'key',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          // the credentials of its type : an Entra ID provider's entraid ones, an Open ID one's oidc
          choicesWhen: (c, item) =>
            !c?.name || c.credential_type === (item.provider === 'azuread' ? 'entraid' : 'oidc'),
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: (item) => ({ credential_type: item.provider === 'azuread' ? 'entraid' : 'oidc' }),
          dependency: 'provider',
          dependencyValues: ['azuread', 'oidc'],
          hidden: true,
          noTable: true,
        },
        {
          // in its credential now (its redirect URL) ; kept on the record for the providers that
          // still have one
          key: 'redirect_uri',
          noInput: true,
          hidden: true,
          noTable: true,
        },
        {
          key: 'groupfilter',
          step: 'groups',
          label: t('settings.oauth2.groupFilter'),
          required: false,
          icon: 'filter',
          hidden: true,
        },
        {
          key: 'scope',
          step: 'provider',
          label: t('settings.oauth2.scope'),
          required: false,
          icon: 'list',
          dependency: 'provider',
          dependencyValues: [''],
          hidden: true,
        },
        {
          key: 'auth_url',
          step: 'provider',
          label: t('settings.oauth2.authUrl'),
          required: false,
          icon: 'globe',
          dependency: 'provider',
          dependencyValues: [''],
          hidden: true,
        },
        {
          key: 'token_url',
          step: 'provider',
          label: t('settings.oauth2.tokenUrl'),
          required: false,
          icon: 'globe',
          dependency: 'provider',
          dependencyValues: [''],
          hidden: true,
        },
        {
          key: 'userinfo_url',
          step: 'provider',
          label: t('settings.oauth2.userinfoUrl'),
          required: false,
          icon: 'globe',
          dependency: 'provider',
          dependencyValues: [''],
          hidden: true,
        },
        {
          key: 'extra',
          step: 'provider',
          label: t('settings.oauth2.extra'),
          type: 'textarea',
          required: false,
          icon: 'code',
          dependency: 'provider',
          dependencyValues: [''],
          hidden: true,
        },
      ],
    },
    schedules: {
      type: 'schedule',
      label: t('settings.schedules.label'),
      titleKey: 'schedules',
      labelPlural: t('settings.schedules.labelPlural'),
      // the page's title : the jobs menu's entry (a job state, as the jobs list's titles)
      pageTitle: t('jobs.menu.scheduled'),
      description: t('settings.schedules.description'),
      // reloadSeconds: 7,
      icon: 'clock',
      selectable: false,
      // a schedule has its own page (pages/schedule.vue) : its row and Edit open it, New the
      // wizard
      openPage: (item) => `/jobs/scheduled/${item.id}`,
      // the timing chosen sent, the other two emptied : a cron, a rrule, or a one time run - for a
      // schedule of the app and one the server writes to the schedules repository alike ; and how
      // it ends, for that timing (a one time run : whether it is removed after its run)
      beforeSave: ({ timing, end, ...item }) => ({
        ...scheduleTiming(timing, item),
        ...endPayload(end || endOf(), timing === 'once'),
      }),
      // the dialog in steps : what runs (its name, the form), when (once at a time, or on a cron
      // schedule), the extra vars it sends to the form
      steps: [
        // as its page's tabs : Details, then Schedule (once at a time, or a cron)
        { key: 'schedule', label: t('settings.common.tabDetails') },
        { key: 'when', label: t('settings.schedules.stepSchedule') },
        { key: 'extra-vars', label: t('settings.schedules.stepExtraVars') },
      ],
      actions: [
        // in the row menu, as every list's : editing, running it now, then Delete last, each
        // apart
        { name: 'edit', icon: 'pencil', title: t('common.edit'), color: 'edit' },
        {
          name: 'trigger',
          icon: 'play',
          title: t('settings.schedules.runSchedule'),
          color: 'refresh',
          dividerBefore: true,
        },
        ...enableActions(t('settings.schedules.enable'), t('settings.schedules.disable')),
        { name: 'delete', icon: 'trash', title: t('common.delete'), color: 'delete' },
      ],
      // the short columns as wide as their headers, a date as wide as its text, the name and
      // the form share the rest
      fields: [
        { key: 'id', hidden: true, noInput: true },
        { key: 'output', hidden: true, noInput: true },
        {
          // firing or paused : a yes / no column, first as every list's Enabled ; a new schedule is
          // on, the row menu turns it on or off
          key: 'enabled',
          label: t('settings.schedules.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        {
          key: 'name',
          icon: 'heading',
          label: t('settings.fields.name'),
          placeholder: t('settings.schedules.placeholderName'),
          readonly: false,
          required: true,
          help: t('settings.repositories.helpName'),
        },
        {
          // what it is for, in a few words : on its page, not a column (still in Columns)
          key: 'description',
          icon: 'info-circle',
          label: t('settings.fields.description'),
          hidden: true,
        },
        {
          // the form it runs
          key: 'form',
          icon: 'pen-to-square',
          label: t('settings.fields.form'),
          type: 'select',
          parent: 'formnames',
          values: 'config/formnames',
          valueKey: 'name',
          labelKey: 'name',
          readonly: false,
          required: true,
        },
        {
          // where it comes from (set by the server, never chosen) : no column in the list, the
          // schedule's page says it for one kept in the schedules repository
          key: 'repository',
          label: t('settings.repositories.source'),
          noInput: true,
          noTable: true,
        },
        {
          // how it is timed (the dialog only : beforeSave sends it as its fields) : a cron, the
          // default as before, an iCal rrule, or one run ; the same three wherever it is kept
          key: 'timing',
          step: 'when',
          label: t('settings.schedules.timing'),
          type: 'radio',
          options: [
            { value: 'cron', label: t('settings.schedules.timingCron'), hint: t('settings.schedules.timingCronHint') },
            { value: 'rrule', label: t('settings.schedules.rrule'), hint: t('settings.schedules.timingRruleHint') },
            { value: 'once', label: t('settings.schedules.oneTimeRun'), hint: t('settings.schedules.timingOnceHint') },
          ],
          initial: (item) => timingKind(item),
          hidden: true,
          noTable: true,
        },
        {
          key: 'cron',
          // the column : how it runs, its cron or once ; the dialog keeps the full title
          columnLabel: t('settings.schedules.stepSchedule'),
          step: 'when',
          icon: 'stopwatch',
          label: t('settings.fields.schedule'),
          type: 'cron',
          // a recurring schedule needs its cron ; hidden (one time run), it is not checked
          required: true,
          // in the table : the cron said in words, the cron itself on hover, in the app's language
          // (as Jobs > System's Schedule column) ; a one-time run has none, it runs once ; a
          // repository's schedule shows its rrule
          render: (v, row) =>
            row?.one_time_run ? escapeHtml(t('settings.schedules.oneTimeRun')) : scheduleCell(row?.rrule || v),
          validator: cronValidator(t),
          // timed by a cron
          showWhen: (item) => item.timing === 'cron',
        },
        {
          // timed by its iCal rrule, its next runs under it
          key: 'rrule',
          step: 'when',
          label: t('settings.schedules.rrule'),
          type: 'rrule',
          icon: 'repeat',
          help: t('settings.schedules.rruleHelp'),
          hidden: true,
          noTable: true,
          required: true,
          initial: (item) => item?.rrule || defaultRrule(Intl.DateTimeFormat().resolvedOptions().timeZone),
          validator: rruleValidator(t),
          showWhen: (item) => item.timing === 'rrule',
        },
        {
          // its one run : the moment it runs at
          key: 'one_time_run',
          step: 'when',
          icon: 'calendar',
          label: t('settings.schedules.oneTimeRun'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.schedules.oneTimeRunColumn'),
          type: 'datetime',
          convertToUtc: true,
          help: t('settings.schedules.runAtHelp'),
          // in the table, Next run says it (and a cron schedule's next run too) : this column is
          // there to pick in Columns
          hidden: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
          // a one time run needs its time ; hidden (a recurring schedule), it is not checked
          required: true,
          showWhen: (item) => item.timing === 'once',
        },
        {
          // how it ends, under its timing, as the schedule's page asks it (AppScheduleEnd) : never,
          // on a date or after some runs, then disabled or removed ; a one time run, whether it
          // is removed after its run. The dialog only : beforeSave sends it as its fields
          key: 'end',
          step: 'when',
          label: '',
          type: 'component',
          flush: true,
          component: defineAsyncComponent(() => import('@/components/AppScheduleEnd.vue')),
          initial: (item) => endOf(item),
          props: (item) => ({
            modelValue: item.end || endOf(),
            once: item.timing === 'once',
            'onUpdate:modelValue': (v) => {
              item.end = v;
            },
          }),
          hidden: true,
          noTable: true,
        },
        // when it last ran, then when it runs next
        {
          key: 'last_run',
          // left out on a narrow table, so the name and the form keep their room (Next run says
          // more ; the Columns menu still shows it)
          hideBelow: 1200,
          label: t('settings.fields.lastRun'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.fields.lastRunColumn'),
          type: 'datetime',
          noInput: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        // when it runs next : its cron's next occurrence, or its one time run while ahead (the
        // server computes it, schedule.model.js)
        {
          key: 'next_run',
          // a date with its time and zone, in full
          label: t('settings.schedules.nextRun'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.schedules.nextRunColumn'),
          type: 'datetime',
          noInput: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        // how the last run ended, between it and the next one ; none yet (a schedule that never
        // ran) : an en dash rather than an empty cell
        {
          key: 'status',
          label: t('settings.fields.status'),
          noInput: true,
          // the last launch's outcome as a pill, as a job's status ; Starting... while it launches
          render: (v, row) => schedulePill(t, row),
        },
        {
          key: 'extra_vars',
          step: 'extra-vars',
          type: 'editor',
          label: t('settings.fields.extraVars'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.fields.extraVarsColumn'),
          hidden: true,
          lang: 'yaml',
          style: editorStyle('40vh'),
          help: t('settings.schedules.extraVarsHelp'),
        },
      ],
    },
    stored_jobs: {
      type: 'stored-jobs',
      label: t('settings.storedJobs.label'),
      titleKey: 'storedJobs',
      labelPlural: t('settings.storedJobs.labelPlural'),
      // the page's title : the jobs menu's entry (a job state, as the jobs list's titles)
      pageTitle: t('jobs.menu.stored'),
      description: t('settings.storedJobs.description'),
      icon: 'floppy-disk',
      reloadSeconds: false, // Disable auto-reload
      // a row opens its page (its name in the link blue), as every list's ; ticked by its box
      selectable: false,
      // a stored job has its own page (pages/stored-job.vue) : its row and Edit open it ; Add the
      // wizard, as a form's Store button makes one too
      openPage: (item) => `/jobs/stored/${item.id}`,
      // the wizard in steps : what it is and for which form, then the form's values
      steps: [
        { key: 'details', label: t('settings.common.tabDetails') },
        { key: 'values', label: t('settings.storedJobs.tabValues') },
      ],
      // the values are typed as YAML and stored as the JSON the form's Load reads ; no expiry,
      // never
      beforeSave: ({ form_data, never_expires, ...item }) => ({
        ...item,
        form_data: JSON.stringify(YAML.parse(form_data || '') || {}),
        expires_at: never_expires ? null : item.expires_at || null,
      }),
      // in the row menu, as every list's : editing, opening its form with its values, then
      // Delete last, each apart
      actions: [
        { name: 'edit', icon: 'pencil', title: t('common.edit'), color: 'edit' },
        {
          name: 'open_form',
          icon: 'play',
          title: t('settings.storedJobs.openInForm'),
          color: 'test',
          dividerBefore: true,
          to: (j) => ({ path: formPath(j.form_name), query: { storedJob: j.id } }),
        },
        { name: 'delete', icon: 'trash', title: t('common.delete'), color: 'delete' },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true },
        { key: 'name', step: 'details', icon: 'heading', label: t('settings.fields.name'), required: true },
        // on the page, not a column : it squeezed the name and the form (still in Columns)
        {
          key: 'description',
          step: 'details',
          icon: 'info-circle',
          label: t('settings.fields.description'),
          hidden: true,
        },
        {
          // the form its values are for : chosen once, here ; its page shows it greyed out
          key: 'form_name',
          step: 'details',
          icon: 'pen-to-square',
          label: t('settings.fields.form'),
          type: 'select',
          parent: 'formnames',
          values: 'config/formnames',
          valueKey: 'name',
          labelKey: 'name',
          required: true,
        },
        // whose it is : titled User, as on its page
        {
          key: 'username',
          // the user who stores it : the server's to set
          noInput: true,
          icon: 'user',
          label: t('settings.storedJobs.userTypeName'),
          columnLabel: t('settings.storedJobs.owner'),
        },
        {
          // private or shared : set with Store on the form, or on its page
          key: 'visibility',
          noInput: true,
          icon: 'share-nodes',
          label: t('settings.storedJobs.visibility'),
          render: (v) => escapeHtml(v === 'shared' ? t('form.storedJobShared') : t('settings.storedJobs.private')),
        },
        {
          // the form's values, as YAML : a map of field names and values
          key: 'form_data',
          step: 'values',
          type: 'editor',
          lang: 'yaml',
          label: t('settings.storedJobs.valuesLabel'),
          help: t('settings.storedJobs.valuesHelpNew'),
          style: editorStyle('30vh'),
          hidden: true,
          noTable: true,
          validator: (v) => {
            const parsed = YAML.parse(v || '');
            return parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))
              ? t('settings.storedJobs.valuesNotMap')
              : '';
          },
        },
        {
          key: 'created_at',
          // set by the database
          noInput: true,
          icon: 'calendar',
          label: t('settings.fields.createdAt'),
          type: 'datetime',
          // in the user's zone, with its name : the raw value is a UTC ISO string
          render: (v) => Helpers.formatServerDate(v),
        },
        {
          // never expires, or a date (not stored : expires_at is, none for never) ; on for a new one
          key: 'never_expires',
          step: 'details',
          type: 'checkbox',
          label: t('settings.storedJobs.neverExpires'),
          initial: (r) => !r?.expires_at,
          hidden: true,
          noTable: true,
        },
        {
          key: 'expires_at',
          step: 'details',
          // only when it expires, and then needed
          dependency: 'never_expires',
          negateDependency: true,
          required: true,
          convertToUtc: true,
          icon: 'calendar',
          label: t('settings.fields.expiresAt'),
          type: 'datetime',
          // in the user's zone, with its name : the raw value is a UTC ISO string ; none, never
          render: (v) => (v ? Helpers.formatServerDate(v) : escapeHtml(t('admin.storedJobs.never'))),
        },
        {
          // when a job was last launched from it (set by the server) : sorted on, the ones no one
          // uses stand out ; none yet, an en dash
          key: 'last_used_at',
          noInput: true,
          sortable: true,
          icon: 'clock-rotate-left',
          label: t('settings.storedJobs.lastUsed'),
          type: 'datetime',
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
      ],
    },
    system_tasks: {
      // the app's own maintenance tasks (server/src/lib/systemTasks.js) : read only, a row opens its
      // page (pages/system-task.vue) ; no Add, no row menu, no Edit or Delete
      type: 'system/tasks',
      idKey: 'key',
      label: t('jobs.menu.system'),
      labelPlural: t('jobs.menu.system'),
      // the page's title : the jobs menu's entry, as the scheduled and the stored jobs
      pageTitle: t('jobs.menu.system'),
      description: t('jobs.system.description'),
      icon: 'gears',
      // their last runs change on their own : read again every minute, as the schedules
      reloadSeconds: 60,
      selectable: false,
      noCreate: true,
      openPage: (item) => `/jobs/system/${item.key}`,
      // A to Z by their name, in the user's language
      rowOrder: (a, b) => taskName(t, a).localeCompare(taskName(t, b)),
      actions: [],
      // as the scheduled jobs : the name, when it runs, its last run and how it went, its next run
      fields: [
        { key: 'key', hidden: true, noInput: true },
        {
          // first, as the scheduled jobs' : whether it runs on its schedule, as its page's Enabled
          // switch says (the setting, else on)
          key: 'switched_on',
          label: t('settings.schedules.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        {
          // in the user's language, from its key (the server's English for a task it does not know)
          key: 'name',
          icon: 'heading',
          label: t('settings.fields.name'),
          noInput: true,
          render: (v, row) => escapeHtml(taskName(t, row)),
          sortValue: (row) => taskName(t, row),
        },
        {
          // what it does : on its page, not a column (still in Columns)
          key: 'description',
          label: t('settings.fields.description'),
          noInput: true,
          hidden: true,
          render: (v, row) => escapeHtml(taskDescription(t, row)),
        },
        {
          // when it runs, in words ; hovering says its cron
          key: 'cron',
          label: t('jobs.system.timing'),
          noInput: true,
          render: (v, row) => taskTimingCell(t, row),
        },
        {
          key: 'last_run',
          hideBelow: 1200,
          label: t('settings.fields.lastRun'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.fields.lastRunColumn'),
          type: 'datetime',
          noInput: true,
          render: (v) => (v?.started_at ? escapeHtml(Helpers.formatServerDate(v.started_at)) : '–'),
          sortValue: (row) => row.last_run?.started_at || '',
        },
        {
          key: 'next_run',
          label: t('settings.schedules.nextRun'),
          // its column's header, in Title Case in English
          columnLabel: t('settings.schedules.nextRunColumn'),
          type: 'datetime',
          noInput: true,
          render: (v) => (v ? escapeHtml(Helpers.formatServerDate(v)) : '–'),
        },
        {
          // how the last run went, as a schedule's last launch : success green, failed red, none a dash
          key: 'status',
          label: t('settings.fields.status'),
          noInput: true,
          render: (v, row) => statusPill(t, row?.last_run?.outcome),
          sortValue: (row) => row.last_run?.outcome || '',
        },
      ],
    },
    knownhosts: {
      type: 'knownhosts',
      label: t('settings.knownhosts.label'),
      titleKey: 'knownHosts',
      description: t('settings.knownhosts.description'),
      removeDoubles: true, // remove double entries
      flat: true, // flat data structure,
      icon: 'server',
      actions: [
        { name: 'preview', title: t('settings.knownhosts.showEntry'), icon: 'copy', color: 'change' },
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        { key: 'id', label: t('settings.knownhosts.hostEntry'), hidden: true, noInput: true },
        { key: 'name', label: t('settings.knownhosts.hostEntry'), required: false, noInput: true },
        {
          key: 'host',
          label: t('settings.fields.host'),
          required: true,
          hidden: true,
          icon: 'server',
        },
      ],
    },
    credentials: {
      type: 'credential',
      label: t('settings.credentials.label'),
      titleKey: 'credentials',
      description: t('settings.credentials.description'),
      icon: 'lock',
      selectable: false,
      // the dialog in steps : what the credential is, what it is for, where its user and password
      // are kept, then its login (where an ssh or a database one connects, and its user and
      // password when they are kept here ; git and an api have their address where they are used).
      // Where they are kept comes before them : read from a secret store, nothing is typed (#1314)
      steps: [
        { key: 'credential', label: t('settings.credentials.stepCredential') },
        { key: 'type', label: t('settings.credentials.stepType') },
        {
          // a cyberark credential is how a CyberArk store logs in : never read from a store
          key: 'store',
          label: t('settings.credentials.stepStore'),
          // a secret store's never is (it would read a store to find its own login) ; a custom one
          // keeps its own values
          when: (item) => !STORE_LOGIN_TYPES.includes(item.credential_type),
        },
        { key: 'login', label: t('settings.credentials.stepLogin') },
      ],
      // where the user and password are kept is not stored : a secret store (then the user and
      // password typed are not kept) or MySQL, the app's database (then no secret store)
      // the Login step's notes are something to read, never fields of the record
      // a method, not an arrow : the dialog calls it on these settings, whose fields (this.fields)
      // say what the final type shows
      beforeSave(values) {
        // Step 1 : a field the final type does not show is not saved - a host and port typed for
        // an SSH one, then Git chosen ; a client key typed for a CyberArk one, then User and
        // password. The same rules as the dialog's (credentialFieldShown)
        const shown = { ...values };
        for (const field of this?.fields || []) {
          if (field.key in shown && !credentialFieldShown(field, values)) delete shown[field.key];
        }
        // the secrets typed for a custom one, then another type chosen
        if (values.credential_type !== 'custom') delete shown.secret_inputs;
        return credentialSaved(shown);
      },
      // the dialog's values kept consistent as they change (AppAdminMulti settings.adjust) :
      // written to a secret store, a sign-in with no password (a private key, an smtp relay, a
      // certificate) is set back to its password, and a store that does not allow writing is
      // replaced by the only one that does, or cleared
      adjust: (item, lists) => {
        const writing = writesToStore(item);
        keepSignInWritable(item, writing);
        keepWritableStore(item, lists?.secretstores, writing);
      },
      // a credential has its own page (pages/admin/credential.vue) : its row and Edit open it, New
      // the wizard
      openPage: (item) => `/settings/credentials/${item.id}`,
      // in the row menu, as the runners' : editing, the test (a database's), then Delete last, each
      // apart (its password is changed on its page)
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        {
          name: 'test',
          title: t('settings.common.testConnection'),
          icon: 'plug',
          color: 'test',
          dependency: 'is_database',
          dividerBefore: true,
        },
        // on or off, as every list with an Enabled column (its page's switch too)
        ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        {
          key: 'id',
          label: t('settings.fields.id'),
          sortable: false,
          required: false,
          noInput: true,
          hidden: true,
          icon: 'key',
        },
        // on or off : first, as the runners' Enabled ; a new one is on
        enabledColumn(t),
        {
          // where the user and password are kept : MySQL (the app's database, encrypted) or a
          // secret store (not stored, read from the record ; beforeSave clears the other side)
          key: 'secret_source',
          step: 'store',
          label: t('settings.credentials.stepStore'),
          type: 'radio',
          options: [
            {
              value: 'local',
              label: t('settings.credentials.secretLocal'),
              hint: t('settings.credentials.secretLocalHint'),
            },
            {
              value: 'store',
              label: t('settings.credentials.secretFromStore'),
              hint: t('settings.credentials.secretFromStoreHint'),
            },
          ],
          initial: (r) => (r?.secret_store ? 'store' : 'local'),
          hidden: true,
          noTable: true,
        },
        {
          // in a secret store : a secret there already pointed to, or one typed in the Login step
          // and written to a store that allows writing (its Options) on Save
          key: 'secret_action',
          step: 'store',
          label: '',
          type: 'radio',
          // under Secret store, indented with a line joining it to that choice
          nested: true,
          options: secretActionOptionList(t),
          initial: () => 'point',
          showWhen: (r) => r?.secret_source === 'store',
          hidden: true,
          noTable: true,
        },
        {
          key: 'name',
          label: t('settings.fields.name'),
          sortable: true,
          required: true,
          icon: 'heading',
          isKey: true,
        },
        {
          // what it is for : radio buttons ; a host for ssh or a database, its type and name for
          // a database
          key: 'credential_type',
          step: 'type',
          label: t('settings.credentials.type'),
          type: 'radio',
          // in the order of their names, in the language shown
          options: credentialTypes,
          // and the Designer's credential types among them, each by its name
          optionsFrom: (lists) =>
            credentialTypeOptions(credentialTypes, lists?.credentialtypes, t('settings.credentials.type_customHint')),
          // a type the record does not have (none yet, an unknown one) : from its is_database flag
          initial: (r) =>
            CREDENTIAL_TYPES.includes(r?.credential_type)
              ? r.credential_type
              : r?.id && r?.is_database
                ? 'database'
                : 'userpass',
          // a custom one : the credential type it is made from
          render: (v, r) =>
            escapeHtml(
              v === 'custom' && r?.custom_type
                ? r.custom_type
                : t(
                    `settings.credentials.type_${CREDENTIAL_TYPES.includes(v) ? v : r?.is_database ? 'database' : 'userpass'}`,
                  ),
            ),
          sortable: true,
        },
        {
          // a custom one : which of the Designer's credential types it is made from
          key: 'custom_type',
          // chosen with the type, by its name ; shown when there is none yet, to say where to make one
          step: 'login',
          label: t('settings.credentials.customType'),
          help: t('settings.credentials.customTypeHelp'),
          type: 'select',
          icon: 'id-card',
          parent: 'credentialtypes',
          values: 'credential-types',
          valueKey: 'name',
          labelKey: 'name',
          // one whose definition is not valid is not offered (the Designer says why)
          choicesWhen: (c) => !c.error,
          emptyText: () => t('settings.credentials.noCustomTypes'),
          showWhen: (r, lists) =>
            r.credential_type === 'custom' && !(lists?.credentialtypes || []).some((c) => c.name && !c.error),
          requiredWhen: (r) => r.credential_type === 'custom',
          hidden: true,
          noTable: true,
        },
        {
          // a custom one : the fields its type asks (AppCredentialInputs), the secret ones kept apart
          key: 'inputs',
          step: 'login',
          label: '',
          type: 'component',
          hidden: true,
          noTable: true,
          showWhen: (r) => r.credential_type === 'custom',
          component: defineAsyncComponent(() => import('@/components/AppCredentialInputs.vue')),
          props: (item) => ({
            typeName: item.custom_type || '',
            inputs: item.inputs || {},
            secrets: item.secret_inputs || {},
            'onUpdate:inputs': (v) => {
              item.inputs = v;
            },
            'onUpdate:secrets': (v) => {
              item.secret_inputs = v;
            },
            // another type chosen : the values typed for a field it does not have go
            onFields: (fields) => {
              if (!fields.length) return;
              const ids = fields.map((f) => f.id);
              for (const key of ['inputs', 'secret_inputs']) {
                const kept = Object.entries(item[key] || {}).filter(([id]) => ids.includes(id));
                if (kept.length !== Object.keys(item[key] || {}).length) item[key] = Object.fromEntries(kept);
              }
            },
          }),
        },
        {
          key: 'description',
          label: t('settings.fields.description'),
          sortable: false,
          icon: 'info-circle',
        },
        {
          // how many records use it (the server counts them, as its Used by tab lists them) : a
          // column, to the right
          key: 'used_by_count',
          label: t('settings.linked.usedBy'),
          noInput: true,
          align: 'end',
          // none : an en dash, as the other empty cells
          render: (v) => (v ? String(v) : '–'),
        },
        {
          key: 'db_type',
          step: 'login',
          label: t('settings.credentials.databaseType'),
          // in the dialog : its engine (MySQL, PostgreSQL ...) ; the database's name is the Database
          dialogLabel: t('settings.credentials.databaseEngine'),
          type: 'select',
          sortable: false,
          hidden: true,
          required: true,
          parent: 'databases',
          values: DATABASE_TYPES,
          labelKey: 'label',
          valueKey: 'value',
          icon: 'database',
          dependency: 'credential_type',
          dependencyValues: ['database'],
        },
        {
          key: 'host',
          step: 'login',
          // where it connects : an ssh, a database, an smtp or an ldap one ; a user and password or
          // an api one has its own, after its password, behind a switch (optional_host)
          showWhen: (r) => HOST_CREDENTIAL_TYPES.includes(r.credential_type) && !hasOptionalHost(r),
          label: t('settings.fields.host'),
          // an smtp one's host is its mail server, an ldap one's its directory's servers (one per
          // input, tried in order) : both need it
          dialogLabel: (r) =>
            ({ smtp: t('settings.mail.mailServer'), ldap: t('settings.ldap.servers') })[r.credential_type] || null,
          help: (r) =>
            ({ smtp: t('settings.mail.mailServerHelp'), ldap: t('settings.ldap.serversHelp') })[r.credential_type] ||
            (OPTIONAL_HOST_CREDENTIAL_TYPES.includes(r.credential_type)
              ? t('settings.credentials.optionalHostHelp')
              : null),
          placeholder: (r) => ({ smtp: 'smtp.example.com', ldap: 'dc1.corp.example' })[r.credential_type] || '',
          listWhen: (r) => r.credential_type === 'ldap',
          addLabel: t('settings.ldap.addServer'),
          requiredWhen: (r) => ['smtp', 'ldap'].includes(r.credential_type),
          // no column : most credentials connect to nothing, an ssh, a database or an smtp one
          // shows it on its page
          noTable: true,
          sortable: true,
          required: false,
          icon: 'server',
        },
        {
          key: 'port',
          step: 'login',
          showWhen: (r) => HOST_CREDENTIAL_TYPES.includes(r.credential_type) && !hasOptionalHost(r),
          label: t('settings.fields.port'),
          dialogLabel: (r) => (r.credential_type === 'smtp' ? t('settings.mail.mailPort') : null),
          help: (r) =>
            r.credential_type === 'smtp'
              ? t('settings.mail.mailPortHelp')
              : OPTIONAL_HOST_CREDENTIAL_TYPES.includes(r.credential_type)
                ? t('settings.credentials.optionalPortHelp')
                : null,
          noTable: true,
          type: 'number',
          sortable: true,
          required: false,
          icon: 'arrows-alt-v',
        },
        {
          // an smtp or an ldap one : TLS to its servers
          key: 'secure',
          step: 'login',
          dependency: 'credential_type',
          dependencyValues: ['smtp', 'ldap'],
          label: t('settings.mail.useTls'),
          dialogLabel: (r) => (r.credential_type === 'ldap' ? t('settings.ldap.enableTls') : null),
          help: (r) =>
            r.credential_type === 'ldap' ? t('settings.ldap.enableTlsDesc') : t('settings.mail.useTlsHelp'),
          type: 'checkbox',
          noTable: true,
          hidden: true,
          required: false,
        },
        {
          key: 'db_name',
          step: 'login',
          label: t('settings.credentials.database'),
          sortable: false,
          hidden: true,
          required: false,
          icon: 'database',
          dependency: 'credential_type',
          dependencyValues: ['database'],
        },
        {
          // an oidc credential's issuer : the provider's address, first as an entraid one's tenant
          key: 'issuer',
          step: 'login',
          icon: 'globe',
          label: t('settings.oauth2.issuer'),
          placeholder: 'https://id.example.com/realms/main',
          required: true,
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['oidc'],
        },
        {
          // an entraid credential's tenant : the tenant id the Entra ID app is in, first
          // as in the Entra admin center (tenant, client id, secret) ; the sign-in needs it
          key: 'tenant_id',
          step: 'login',
          icon: 'building',
          label: t('settings.oauth2.tenantId'),
          required: true,
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['entraid'],
        },
        {
          // a secret store's or a runner's : the one server it logs in to ; that record then
          // connects there
          key: 'url',
          step: 'login',
          icon: 'globe',
          label: t('settings.credentials.server'),
          help: (r) => credentialLabels(t, r.credential_type).serverHelp,
          placeholder: (r) => CREDENTIAL_SERVER_EXAMPLE[r.credential_type] || '',
          hidden: true,
          noTable: true,
          required: false,
          requiredWhen: (r) => needsServer(r.credential_type),
          dependency: 'credential_type',
          dependencyValues: SERVER_CREDENTIAL_TYPES,
        },
        {
          // an entraid or oidc credential's redirect URL, as registered with the client : empty, the
          // app's address and the type's callback path (shown as its placeholder) ; before its
          // client id (the user) and what it signs in with
          key: 'redirect_uri',
          step: 'login',
          icon: 'link',
          label: t('settings.oauth2.redirectUrl'),
          help: t('settings.oauth2.redirectHelp'),
          placeholder: (r, config) =>
            ssoCallbackUrl(r.credential_type, config?.url) || ssoCallbackUrl(r.credential_type, SSO_EXAMPLE_BASE),
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['entraid', 'oidc'],
        },
        {
          // the header a tracing one's token is sent in
          key: 'token_header',
          step: 'login',
          icon: 'tag',
          label: t('settings.credentials.tokenHeader'),
          help: t('settings.credentials.tokenHeaderHelp'),
          placeholder: 'Authorization',
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['tracing'],
        },
        {
          // an AWX, AAP or Ascender one : what it signs in with, a token or a user and its
          // password. Not stored : a user kept is the choice
          key: 'awx_auth',
          step: 'login',
          // among the Login step's fields : its label above it, as theirs
          titled: true,
          label: t('settings.credentials.awxSignIn'),
          type: 'radio',
          options: awxAuthOptionList(t),
          initial: (r) => (r?.user ? 'password' : 'token'),
          hidden: true,
          noTable: true,
          // nothing to choose when the user and password are read from a secret store
          showWhen: (r) => AWX_CREDENTIAL_TYPES.includes(r.credential_type) && !readFromStore(r),
          dependencyValues: AWX_CREDENTIAL_TYPES,
        },
        {
          // a git one : a token without a user (git sends one for it, the server's GIT_TOKEN_USER)
          // or a user and its password. Not stored : a user kept is the choice
          key: 'git_auth',
          step: 'login',
          // among the Login step's fields : its label above it, as theirs
          titled: true,
          label: t('settings.credentials.gitSignIn'),
          type: 'radio',
          options: gitAuthOptionList(t),
          initial: (r) => (r?.user ? 'password' : 'token'),
          hidden: true,
          noTable: true,
          // nothing to choose when the user and password are read from a secret store
          showWhen: (r) => ['git'].includes(r.credential_type) && !readFromStore(r),
          dependencyValues: ['git'],
        },
        {
          // an smtp one : a mail server that takes mail without a login (a relay), or a user and
          // its password. Not stored : a user kept is the choice
          key: 'smtp_auth',
          step: 'login',
          // among the Login step's fields : its label above it, as theirs
          titled: true,
          label: t('settings.credentials.smtpSignIn'),
          type: 'radio',
          options: smtpAuthOptionList(t),
          // written to a secret store, only the choice with a password (keepSignInWritable)
          optionShown: (opt, r) => signInOffered('smtp_auth', opt.value, writesToStore(r)),
          initial: (r) => (r?.user ? 'password' : 'none'),
          hidden: true,
          noTable: true,
          // nothing to choose when the user and password are read from a secret store
          showWhen: (r) => r.credential_type === 'smtp' && !readFromStore(r),
          dependencyValues: ['smtp'],
        },
        {
          key: 'user',
          step: 'login',
          label: t('settings.fields.user'),
          // a cyberark credential's user is its AppID, an ldap one's the bind DN, an entraid or oidc
          // one's the client id, an AWX's optional (a token without one)
          dialogLabel: (r) => credentialLabels(t, r.credential_type, r.awx_auth).user,
          help: (r) =>
            r.credential_type === 'cyberark'
              ? t('settings.secretStores.appIdHelp')
              : r.credential_type === 'tracing'
                ? t('settings.credentials.tracingUserHelp')
                : null,
          // a Vault, an RTE, a Semaphore and a Rundeck log in with a token only ; none typed when
          // the user and password are read from a secret store
          // an AWX, AAP or Ascender one signing in with a token has none
          showWhen: (r) =>
            !TOKEN_CREDENTIAL_TYPES.includes(r.credential_type) &&
            !['signing_key', 'custom'].includes(r.credential_type) &&
            !(AWX_CREDENTIAL_TYPES.includes(r.credential_type) && !awxUsesPassword(r)) &&
            !smtpRelay(r) &&
            !(r.credential_type === 'git' && r.git_auth !== 'password') &&
            // a tracing one's stays on the credential, wherever its token is
            (r.credential_type === 'tracing' || !readFromStore(r)),
          // an AWX, AAP, Ascender, smtp or git one signing in with a password : the user it signs
          // in as
          requiredWhen: (r) =>
            (awxUsesPassword(r) ||
              smtpUsesPassword(r) ||
              (r.credential_type === 'git' && r.git_auth === 'password') ||
              r.credential_type === 'registry') &&
            !readFromStore(r),
          // no column : what it is depends on the type (a user, a bind DN, a client id), its page
          // shows it
          noTable: true,
          sortable: true,
          required: false,
          icon: 'user',
        },
        {
          // an Entra ID one : what it signs in with, its client secret or a certificate (mail
          // through Microsoft 365 ; the SSO sign-in needs the secret). Not stored : a certificate
          // kept is the choice
          key: 'entra_auth',
          step: 'login',
          // among the Login step's fields : its label above it, as theirs
          titled: true,
          label: t('settings.credentials.entraSignIn'),
          type: 'radio',
          options: entraAuthOptionList(t),
          // written to a secret store, only the choice with a password (keepSignInWritable)
          optionShown: (opt, r) => signInOffered('entra_auth', opt.value, writesToStore(r)),
          initial: (r) => (r?.client_cert ? 'certificate' : 'secret'),
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['entraid'],
        },
        {
          // an SSH one : what it logs in with, its password or a private key (with an optional
          // passphrase). Not stored : a private key kept is the choice
          key: 'ssh_auth',
          step: 'login',
          // among the Login step's fields : its label above it, as theirs
          titled: true,
          label: t('settings.credentials.sshSignIn'),
          type: 'radio',
          options: sshAuthOptionList(t),
          // written to a secret store, only the choice with a password (keepSignInWritable)
          optionShown: (opt, r) => signInOffered('ssh_auth', opt.value, writesToStore(r)),
          initial: (r) => (r?.client_key ? 'key' : 'password'),
          hidden: true,
          noTable: true,
          dependency: 'credential_type',
          dependencyValues: ['ssh'],
        },
        {
          key: 'password',
          step: 'login',
          // shown when editing too, as ******** : left empty, the stored one stays
          onEdit: true,
          label: t('settings.fields.password'),
          type: 'password',
          sortable: false,
          required: false,
          icon: 'lock',
          hidden: true,
          // an ldap credential's password is the bind password, an entraid or oidc one's the client
          // secret, a runner's and a Vault's a token (an AWX's a token or its user's password)
          dialogLabel: (r) => credentialLabels(t, r.credential_type, r.awx_auth, r.git_auth).password,
          // an entraid one with a certificate : its client secret optional, only for the SSO sign-in
          help: (r) =>
            entraCertificate(r)
              ? t('settings.credentials.entraCertSecretHelp')
              : credentialLabels(t, r.credential_type, r.awx_auth, r.git_auth).passwordHelp,
          // a cyberark credential has a client key instead (an entraid one signing in with a
          // certificate keeps its client secret, optional, for the SSO sign-in) ; none typed when the user and password are read from a secret store
          showWhen: (r) =>
            !['cyberark', 'signing_key', 'custom'].includes(r.credential_type) &&
            !sshUsesKey(r) &&
            !smtpRelay(r) &&
            !readFromStore(r),
          // a new one that signs in with what is typed here : an AWX, AAP or Ascender one (its
          // token or its user's password), an smtp one with a login, a git one (its token or
          // password), an ssh one with its password ; an existing one keeps its stored one when
          // left empty
          requiredWhen: (r) =>
            !r.id &&
            !readFromStore(r) &&
            (AWX_CREDENTIAL_TYPES.includes(r.credential_type) ||
              smtpUsesPassword(r) ||
              r.credential_type === 'git' ||
              (r.credential_type === 'ssh' && !sshUsesKey(r))),
        },
        {
          // read from a secret store : said where the user and password would be, so the step
          // never reads as if they were forgotten
          key: 'login_from_store',
          step: 'login',
          label: '',
          type: 'component',
          noTable: true,
          hidden: true,
          showWhen: (r) => readFromStore(r),
          component: (props) => h('p', { class: 'form-text mt-2 mb-0' }, props.text),
          // a tracing one's user is typed all the same
          props: (r) => ({
            text: t(
              r?.credential_type === 'tracing'
                ? 'settings.credentials.tokenFromStore'
                : 'settings.credentials.loginFromStoreNew',
            ),
          }),
        },
        {
          // written to a store on Save : said where, under the user and password typed
          key: 'login_written_note',
          step: 'login',
          label: '',
          type: 'component',
          noTable: true,
          hidden: true,
          showWhen: (r) => writesToStore(r),
          component: (props) => h('p', { class: 'form-text mt-2 mb-0' }, props.text),
          props: (r) => ({
            text: t('settings.credentials.loginWriteNew', { store: r?.secret_store || '', ref: r?.secret_ref || '' }),
          }),
        },
        {
          // a user and password or an api one : a host and a port handed to the playbook and the
          // expressions with the credential (issue #1326), asked once this is on
          key: 'with_host',
          step: 'login',
          type: 'checkbox',
          label: t('settings.credentials.addHostPort'),
          help: t('settings.credentials.addHostPortHelp'),
          initial: (r) => !!String(r?.host ?? '').trim(),
          hidden: true,
          noTable: true,
          showWhen: (r) => hasOptionalHost(r),
        },
        {
          // its host, saved as host (beforeSave)
          key: 'optional_host',
          step: 'login',
          icon: 'server',
          label: t('settings.fields.host'),
          initial: (r) => r?.host ?? '',
          hidden: true,
          noTable: true,
          showWhen: (r) => hasOptionalHost(r) && !!r.with_host,
        },
        {
          // its port, saved as port (beforeSave)
          key: 'optional_port',
          step: 'login',
          type: 'number',
          icon: 'arrows-alt-v',
          label: t('settings.fields.port'),
          initial: (r) => r?.port ?? '',
          hidden: true,
          noTable: true,
          showWhen: (r) => hasOptionalHost(r) && !!r.with_host,
        },
        {
          // an ldap one with TLS : its servers' certificates not checked ; a server's (an api,
          // userpass or cyberark one with an address) : its certificate not checked
          key: 'ignore_certs',
          step: 'login',
          // an ldap one's : right after its Use TLS, before its bind user
          placeBefore: (r) => (r.credential_type === 'ldap' ? 'user' : null),
          label: t('settings.ldap.ignoreCerts'),
          dialogLabel: (r) => (credentialServer(r) ? t('settings.runners.skipVerify') : null),
          help: (r) => (credentialServer(r) ? null : t('settings.ldap.ignoreCertsDesc')),
          type: 'checkbox',
          noTable: true,
          hidden: true,
          required: false,
          showWhen: (r) => (r.credential_type === 'ldap' && !!r.secure) || credentialServer(r),
        },
        {
          // a cyberark credential : the client certificate and key its AppID may be restricted to ;
          // an ldap one with its certificates checked : the client certificate its servers check ;
          // an entraid one signing in with a certificate : the one uploaded to its app registration
          key: 'client_cert',
          step: 'login',
          // an ldap one's : right after its Use TLS, before its bind user
          placeBefore: (r) => (r.credential_type === 'ldap' ? 'user' : null),
          icon: 'certificate',
          type: 'textarea',
          label: t('settings.secretStores.clientCert'),
          dialogLabel: (r) =>
            ['ldap', 'entraid'].includes(r.credential_type) ? t('settings.fields.certificate') : null,
          help: (r) =>
            ({
              cyberark: t('settings.secretStores.clientCertHelp'),
              entraid: t('settings.credentials.entraCertHelp'),
            })[r.credential_type] || null,
          placeholder: '-----BEGIN CERTIFICATE-----',
          hidden: true,
          noTable: true,
          showWhen: (r) =>
            r.credential_type === 'cyberark' ||
            entraCertificate(r) ||
            (r.credential_type === 'ldap' && !!r.secure && !r.ignore_certs),
        },
        {
          // an ldap one with its certificates checked, or a server's : the CA bundle they are
          // checked against
          key: 'ca_bundle',
          step: 'login',
          // an ldap one's : right after its Use TLS, before its bind user
          placeBefore: (r) => (r.credential_type === 'ldap' ? 'user' : null),
          icon: 'certificate',
          type: 'textarea',
          label: t('settings.fields.caBundle'),
          help: (r) => (credentialServer(r) ? t('settings.secretStores.caBundleHelp') : null),
          placeholder: '-----BEGIN CERTIFICATE-----',
          hidden: true,
          noTable: true,
          showWhen: (r) => ((r.credential_type === 'ldap' && !!r.secure) || credentialServer(r)) && !r.ignore_certs,
        },
        {
          // a cyberark credential's client key ; an ssh one's private key, which it logs in with
          // (its password then optional)
          key: 'client_key',
          step: 'login',
          icon: 'key',
          type: 'textarea',
          label: t('settings.secretStores.clientKey'),
          dialogLabel: (r) =>
            r.credential_type === 'ssh'
              ? t('settings.credentials.privateKey')
              : r.credential_type === 'signing_key'
                ? t('settings.credentials.signingKey')
                : null,
          help: (r) =>
            r.credential_type === 'signing_key'
              ? r.id
                ? t('settings.credentials.privateKeyKeep')
                : t('settings.credentials.signingKeyHelp')
              : r.credential_type === 'ssh'
                ? r.id
                  ? t('settings.credentials.privateKeyKeep')
                  : t('settings.credentials.privateKeyHelp')
                : r.id
                  ? t('settings.credentials.clientKeyKeep')
                  : t('settings.secretStores.clientKeyHelp'),
          placeholder: (r) =>
            r.credential_type === 'ssh'
              ? '-----BEGIN OPENSSH PRIVATE KEY-----'
              : r.credential_type === 'signing_key'
                ? '-----BEGIN ENCRYPTED SIGSTORE PRIVATE KEY-----'
                : '-----BEGIN PRIVATE KEY-----',
          hidden: true,
          noTable: true,
          // shown empty : the stored key is never sent back ; left empty, it stays
          initial: () => '',
          // a cyberark one's, an entraid one's signing in with a certificate, or an ssh one's
          // private key when it logs in with one
          showWhen: (r) =>
            r.credential_type === 'cyberark' ||
            r.credential_type === 'signing_key' ||
            sshUsesKey(r) ||
            entraCertificate(r),
          // a new ssh one logging in with a key : the key it logs in with ; a new signing key : its key
          requiredWhen: (r) => (sshUsesKey(r) || r.credential_type === 'signing_key') && !r.id,
        },
        {
          // an ssh one's private key's passphrase : loaded into an ssh-agent for the job on the RTE
          key: 'key_passphrase',
          step: 'login',
          icon: 'lock',
          type: 'password',
          label: t('settings.credentials.keyPassphrase'),
          help: (r) =>
            r.id
              ? t('settings.credentials.keyPassphraseKeep')
              : r.credential_type === 'signing_key'
                ? t('settings.credentials.signingKeyPassphraseHelp')
                : t('settings.credentials.keyPassphraseHelp'),
          hidden: true,
          noTable: true,
          required: false,
          // shown empty : the stored one is never sent back ; left empty, it stays
          initial: () => '',
          // only for an ssh one logging in with a private key, and a signing key (cosign's password)
          showWhen: (r) => sshUsesKey(r) || r.credential_type === 'signing_key',
        },
        {
          key: 'secret_store',
          step: 'store',
          // none yet : only a New secret store button
          createWith: 'secretStores',
          createLabel: t('settings.credentials.newSecretStore'),
          // pointed to or written to ; written to : only the stores that allow writing
          showWhen: (r) => r?.secret_source === 'store',
          choicesWhen: (store, r) => !writesToStore(r) || !store?.name || !!Number(store.write_enabled),
          // a New one while writing : writing already on, so it is offered once made
          createDefaults: (r) => (writesToStore(r) ? { write_enabled: true } : {}),
          // none to choose : the dropdown still shown, saying so, over its button (written to : none
          // allows writing yet ; read from : no store yet)
          emptyText: (r) =>
            writesToStore(r) ? t('settings.credentials.noWritableStore') : t('settings.credentials.noSecretStore'),
          label: t('settings.credentials.secretStore'),
          help: t('settings.credentials.secretStoreHelp'),
          type: 'select',
          parent: 'secretstores',
          values: 'secretstore',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          sortable: false,
          required: false,
          icon: 'vault',
          hidden: true,
        },
        {
          key: 'secret_ref',
          // no secret store yet : nothing to refer to
          needsChoicesOf: 'secret_store',
          label: t('settings.credentials.secretRef'),
          // as the store chosen names a secret : a Vault path, or a CyberArk account
          placeholder: (r, _config, lists) => secretRefText(t, storeTypeOf(r, lists), 'placeholder'),
          help: (r, _config, lists) => secretRefText(t, storeTypeOf(r, lists), 'help'),
          sortable: false,
          required: false,
          icon: 'shield-alt',
          hidden: true,
          step: 'store',
          // pointed to, once a store is chosen : what to read in it means nothing before ; written
          // to, always : where the login typed next is written
          showWhen: (r) => r?.secret_source === 'store' && (writesToStore(r) || !!r?.secret_store),
        },
        {
          // written to a place the store has a secret at already : replaced only when ticked
          key: 'secret_overwrite',
          step: 'store',
          type: 'checkbox',
          label: t('settings.credentials.secretOverwrite'),
          help: t('settings.credentials.secretOverwriteHelp'),
          showWhen: (r) => writesToStore(r) && !!r?.secret_store,
          hidden: true,
          noTable: true,
        },
      ],
    },
    ssh: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.ssh'),
      label: t('settings.ssh.label'),
      description: t('settings.ssh.description'),
      type: 'sshkey',
      icon: 'key',
      fields: [
        { key: 'art', label: t('settings.ssh.privateKeyArt'), type: 'sshPrivateKeyArt', line: 0 },
        {
          key: 'key',
          label: t('settings.ssh.privateKey'),
          help: t('settings.ssh.privateKeyHelp'),
          type: 'textarea',
          placeholder: '-----BEGIN RSA PRIVATE KEY-----',
          line: 1,
          required: true,
        },
        {
          key: 'publicKey',
          label: t('settings.ssh.publicKey'),
          help: t('settings.ssh.publicKeyHelp'),
          type: 'sshPublicKey',
          line: 2,
        },
      ],
    },
    ldap: {
      type: 'ldap',
      // Show every field even when LDAP is off, greyed rather than hidden: an admin
      // deciding whether to enable it needs to see what it will ask for.
      showDisabledFields: true,
      label: t('settings.ldap.label'),
      titleKey: 'ldap',
      description: t('settings.ldap.description'),
      icon: 'address-book',
      // Enabled under the name, as an SSO provider's Active
      togglesLast: true,
      // the tabs of long values (search bases, DNs, attributes) : their fields wider
      wideTabs: ['users', 'groups'],
      // a directory's page (pages/admin/ldap-directory.vue) : its test, and Delete but on the default
      // one, which is turned off instead
      actions: [
        { name: 'test', title: t('settings.common.testConnection'), icon: 'plug', dependency: 'enable' },
        { name: 'delete', title: t('common.delete'), icon: 'trash', showWhen: (item) => item.name !== LDAP_DEFAULT },
      ],
      fields: [
        // the directory : its name prefixes its members (but the default one's) ; its place in the
        // lookup order is its place in the list (Move up, Move down)
        {
          key: 'name',
          tab: 'details',
          icon: 'tag',
          line: 0,
          label: t('settings.fields.name'),
          help: t('settings.ldap.nameHelp'),
          placeholder: 'corp',
          required: true,
          disabledWhen: (item, saved) => saved.name === LDAP_DEFAULT,
        },
        {
          // what it is, for the list and its page
          key: 'description',
          tab: 'details',
          icon: 'info-circle',
          line: 1,
          label: t('settings.fields.description'),
        },
        // on or off : a switch after its name and description, as on every record page
        {
          key: 'enable',
          tab: 'details',
          line: 2,
          label: t('settings.ldap.enabled'),
          help: t('settings.ldap.enableLdapHelp'),
          type: 'checkbox',
          isToggle: true,
        },
        {
          key: 'search_base',
          tab: 'users',
          icon: 'search',
          line: 100,
          label: t('settings.ldap.searchBase'),
          help: t('settings.ldap.searchBaseDesc'),
          required: true,
          dependency: 'enable',
        },
        {
          key: 'mail_attribute',
          tab: 'users',
          icon: 'envelope',
          line: 102,
          label: t('settings.ldap.mailAttribute'),
          help: t('settings.ldap.mailAttributeDesc'),
          required: true,
          dependency: 'enable',
        },
        {
          // where it connects and as whom : an ldap credential of Connections > Credentials (its
          // servers, port, TLS and certificates, and the bind DN and password)
          key: 'credential',
          tab: 'credentials',
          icon: 'key',
          line: 50,
          type: 'select',
          label: t('settings.ldap.credential'),
          help: t('settings.ldap.credentialHelp'),
          // its page's dropdown (AppAdminSingle) and the New dialog's (AppAdminMulti) : the ldap
          // credentials only
          valuesFrom: { url: '/api/v2/credential/', filter: (c) => c.credential_type === 'ldap' },
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          choicesWhen: (c) => !c?.name || c.credential_type === 'ldap',
          // the New dialog's : a new ldap credential
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: { credential_type: 'ldap' },
          required: true,
          dependency: 'enable',
        },
        {
          key: 'domains',
          tab: 'users',
          icon: 'at',
          // one per input, stored comma separated
          type: 'list',
          addLabel: t('settings.ldap.addDomain'),
          line: 103,
          label: t('settings.ldap.domains'),
          help: t('settings.ldap.domainsHelp'),
          placeholder: 'corp.example',
          dependency: 'enable',
        },
        {
          key: 'username_attribute',
          tab: 'users',
          icon: 'image-portrait',
          line: 101,
          label: t('settings.ldap.usernameAttribute'),
          help: t('settings.ldap.usernameAttributeDesc'),
          required: true,
          dependency: 'enable',
        },
        {
          key: 'groups_attribute',
          tab: 'groups',
          icon: 'users',
          line: 13,
          label: t('settings.ldap.groupsAttribute'),
          help: t('settings.ldap.groupsAttributeDesc'),
          required: true,
          dependency: 'enable',
        },
        {
          key: 'groups_search_base',
          tab: 'groups',
          icon: 'users-viewfinder',
          line: 14,
          label: t('settings.ldap.groupsSearchBase'),
          help: t('settings.ldap.groupsSearchBaseDesc'),
          required: false,
          dependency: 'enable',
        },
        {
          key: 'group_class',
          tab: 'groups',
          icon: 'users-rectangle',
          line: 15,
          label: t('settings.ldap.groupClass'),
          help: t('settings.ldap.groupClassDesc'),
          required: false,
          dependency: 'enable',
        },
        {
          key: 'group_member_attribute',
          tab: 'groups',
          icon: 'users-line',
          line: 16,
          label: t('settings.ldap.groupMemberAttribute'),
          help: t('settings.ldap.groupMemberAttributeDesc'),
          required: false,
          dependency: 'enable',
        },
        {
          key: 'group_member_user_attribute',
          tab: 'groups',
          icon: 'user-group',
          line: 17,
          label: t('settings.ldap.groupMemberUserAttribute'),
          help: t('settings.ldap.groupMemberUserAttributeDesc'),
          required: false,
          dependency: 'enable',
        },
        {
          key: 'groupfilter',
          tab: 'groups',
          icon: 'filter',
          line: 18,
          label: t('settings.ldap.groupFilter'),
          help: t('settings.ldap.groupFilterDesc'),
          required: false,
          dependency: 'enable',
        },
      ],
    },
    chat: {
      // the chat assistant's model provider ; the api key never comes back from the server
      type: 'chatsettings',
      showDisabledFields: true,
      label: t('settings.chat.label'),
      description: t('settings.chat.description'),
      icon: 'comments',
      actions: [{ name: 'test', title: t('settings.common.testConnection'), icon: 'plug', dependency: 'provider' }],
      fields: [
        {
          key: 'provider',
          tab: 'model-provider',
          icon: 'robot',
          line: 0,
          type: 'select',
          label: t('settings.chat.provider'),
          help: t('settings.chat.providerHelp'),
          values: [
            { value: '', label: t('settings.chat.providerNone') },
            ...CHAT_PROVIDERS.map((p) => ({ value: p.value, label: p.label || t('settings.chat.providerCustom') })),
          ],
          onChange: (val, item) => {
            const p = CHAT_PROVIDERS.find((x) => x.value === val);
            if (!p) return;
            item.base_url = p.base_url;
            item.auth_type = p.auth_type || '';
            item.api_version = p.api_version || '';
          },
        },
        {
          key: 'model',
          tab: 'model-provider',
          icon: 'microchip',
          line: 1,
          label: t('settings.chat.model'),
          help: t('settings.chat.modelHelp'),
          placeholder: 'claude-sonnet-5-5 / gpt-5 / llama3.3',
          required: true,
          dependency: 'provider',
        },
        {
          key: 'base_url',
          tab: 'model-provider',
          icon: 'link',
          line: 2,
          label: t('settings.chat.baseUrl'),
          help: t('settings.chat.baseUrlHelp'),
          placeholder: 'https://<proxy>/v1',
          dependency: 'provider',
        },
        {
          // the key : the password of an api credential of Connections > Credentials (a key
          // saved before credentials keeps working while none is chosen)
          key: 'credential',
          tab: 'credentials',
          icon: 'key',
          line: 3,
          type: 'select',
          label: t('settings.chat.credential'),
          help: t('settings.chat.credentialHelp'),
          valuesFrom: { url: '/api/v2/credential/', filter: (c) => c.credential_type === 'api' },
          // Add credential under it : a new api credential
          createWith: 'credentials',
          createDefaults: { credential_type: 'api' },
          dependency: 'provider',
        },
        {
          key: 'auth_type',
          tab: 'model-provider',
          icon: 'id-card',
          line: 20,
          type: 'select',
          label: t('settings.chat.authType'),
          help: t('settings.chat.authTypeHelp'),
          dependency: 'provider',
          values: [
            { value: '', label: t('settings.chat.authDefault') },
            { value: 'bearer', label: 'Authorization: Bearer' },
            { value: 'api-key', label: 'api-key' },
            { value: 'x-api-key', label: 'x-api-key' },
            { value: 'none', label: t('settings.chat.authNone') },
          ],
        },
        {
          key: 'api_version',
          tab: 'model-provider',
          icon: 'code-branch',
          line: 5,
          label: t('settings.chat.apiVersion'),
          help: t('settings.chat.apiVersionHelp'),
          placeholder: '2024-10-21',
          dependency: 'provider',
        },
        {
          key: 'request_user',
          tab: 'model-provider',
          icon: 'user',
          line: 6,
          label: t('settings.chat.user'),
          help: t('settings.chat.userHelp'),
          dependency: 'provider',
        },
        {
          key: 'extra_headers',
          tab: 'model-provider',
          icon: 'list',
          line: 7,
          type: 'textarea',
          label: t('settings.chat.extraHeaders'),
          help: t('settings.chat.extraHeadersHelp'),
          placeholder: '{"X-Org": "ops"}',
          dependency: 'provider',
        },
        {
          key: 'max_turns',
          tab: 'limits',
          icon: 'comments',
          line: 8,
          type: 'number',
          label: t('settings.chat.maxTurns'),
          help: t('settings.chat.maxTurnsHelp'),
          dependency: 'provider',
        },
        {
          key: 'max_tool_rounds',
          tab: 'limits',
          icon: 'arrows-rotate',
          line: 9,
          type: 'number',
          label: t('settings.chat.maxToolRounds'),
          help: t('settings.chat.maxToolRoundsHelp'),
          dependency: 'provider',
        },
        {
          key: 'timeout_seconds',
          tab: 'limits',
          icon: 'clock',
          line: 10,
          type: 'number',
          label: t('settings.chat.timeout'),
          help: t('settings.chat.timeoutHelp'),
          dependency: 'provider',
        },
        {
          key: 'ignore_certs',
          tab: 'model-provider',
          line: 11,
          type: 'checkbox',
          label: t('settings.chat.ignoreCerts'),
          help: t('settings.chat.ignoreCertsHelp'),
          dependency: 'provider',
        },
        // a switch with its title and help, as the chat's own switch above it
        {
          key: 'allow_job_status',
          tab: 'general',
          type: 'checkbox',
          isToggle: true,
          label: t('settings.chat.allowJobStatus'),
          help: t('settings.chat.allowJobStatusHelp'),
        },
      ],
    },
    // External secret managers. The types mirror SECRET_STORE_TYPES in
    // server/src/secrets/providers/index.js ; which fields a type shows follows its provider.
    // Where a job runs : an RTE container (this image with AF_ROLE=rte) for playbooks,
    // AWX / AAP / Ascender for templates
    runners: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.runners'),
      type: 'runner',
      label: t('settings.runners.label'),
      titleKey: 'runners',
      // Runner is written with its capital, in a sentence too (Add Runner)
      properNoun: true,
      description: t('settings.runners.description'),
      icon: 'rocket',
      selectable: false,
      // the dialog in steps : what the runner is, its kind, an RTE's mode (a step of its own, for
      // an RTE only), how the app logs in and where (its credential's server), a project under it
      steps: [
        { key: 'runner', label: t('settings.runners.stepRunner') },
        { key: 'type', label: t('settings.runners.stepType') },
        { key: 'mode', label: t('settings.runners.stepMode'), when: (i) => (i.kind || runnerKind(i)) === 'rte' },
        // the image its container runs : a published one, or one the Designer built
        { key: 'image', label: t('settings.runners.stepImage'), when: (i) => (i.kind || runnerKind(i)) === 'rte' },
        { key: 'credentials', label: t('settings.runners.stepAuth') },
      ],
      // the kind chosen is stored as a type and a flavour : an RTE, or an awx runner that is an
      // AWX, an AAP or an Ascender. What the api adds or the RTE writes (state, node_id) is
      // never sent.
      // Where it connects is its credential's : the address and TLS the API shows are never sent.
      beforeSave: ({
        kind,
        uri: _uri,
        ignore_certs: _ignoreCerts,
        ca_bundle: _caBundle,
        state: _state,
        node_id: _nodeId,
        socket: _socket,
        rte_image_choice: imageChoice,
        rte_add_environment: _addEnvironment,
        ...item
      }) => ({
        ...item,
        // the image its container runs : a published one, or the one typed ; none for the other kinds
        rte_image:
          kind === 'rte'
            ? imageChoice === RTE_OTHER_IMAGE
              ? String(item.rte_image || '').trim() || null
              : imageChoice || null
            : null,
        // an RTE's mode ; none for the other kinds
        rte_mode: kind === 'rte' ? item.rte_mode || 'outbound' : null,
        type: kind === 'rte' || PROJECT_RUNNER_KINDS.includes(kind) ? kind : 'awx',
        flavour: ['aap', 'ascender'].includes(kind) ? kind : null,
        // the project : a Semaphore's, a Rundeck's or a Jenkins' (its folder) only
        project: PROJECT_RUNNER_KINDS.includes(kind) ? String(item.project || '').trim() : null,
      }),
      // a runner has its own page (pages/admin/runner.vue) : its row and Edit open it, New the wizard
      openPage: (item) => `/settings/runners/${item.id}`,
      // the runners waiting for approval are in a table of their own above the list (runners.vue)
      rowFilter: (item) => !Number(item?.pending),
      // in the row menu : editing, the test, turning it on or off, its token or password (on its
      // page), then Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        {
          name: 'test',
          title: t('settings.common.testConnection'),
          icon: 'plug',
          color: 'test',
          dividerBefore: true,
        },
        ...enableActions(t('settings.runners.enable'), t('settings.runners.disable')),
        {
          // the credential it signs in with : its page's Credentials tab
          name: 'change_credentials',
          title: t('settings.repositories.changeCredentials'),
          icon: 'key',
          color: 'change',
          dividerBefore: true,
          to: (r) => `/settings/runners/${r.id}/credentials`,
        },
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        {
          key: 'id',
          label: t('settings.fields.id'),
          sortable: false,
          required: false,
          noInput: true,
          hidden: true,
          icon: 'key',
        },
        {
          key: 'is_default',
          label: t('settings.runners.isDefault'),
          help: t('settings.runners.isDefaultHelp'),
          type: 'checkbox',
          // turned on on its page (the one before stops being it) ; shown as "(default)" after its
          // type in the list (defaultNote), not a column
          noInput: true,
          noTable: true,
        },
        {
          // taking jobs or not : a yes / no column ; a new runner is on, the row menu and its page
          // turn it on or off
          key: 'enabled',
          label: t('settings.runners.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        {
          key: 'name',
          icon: 'heading',
          line: 0,
          label: t('settings.fields.name'),
          required: true,
          help: t('settings.runners.nameHelp'),
        },
        {
          // RTE, AWX, AAP or Ascender : one choice, radio buttons (not stored : the type and the
          // flavour are, see beforeSave)
          key: 'kind',
          step: 'type',
          label: t('settings.runners.type'),
          type: 'radio',
          // in the order of their names, in the language shown
          options: RUNNER_KINDS.map((value) => ({
            value,
            label: t(`settings.runners.type_${value}`),
            hint: t(`settings.runners.type_${value}Hint`),
          })).sort((a, b) => a.label.localeCompare(b.label)),
          initial: runnerKind,
          noTable: true,
        },
        {
          // a runner's mode (RTE_MODE on it) : outbound or inbound, in the order of their names ; the
          // wizard only makes new runners, so not database (deprecated, removed in 8.0.0), which a
          // runner from before 7.3 keeps and its page still shows
          key: 'rte_mode',
          step: 'mode',
          label: t('settings.runners.rteMode'),
          help: t('settings.runners.rteModeHelp'),
          type: 'radio',
          options: ['outbound', 'inbound']
            .map((value) => ({
              value,
              label: t(`settings.runners.rteMode_${value}`),
              hint: t(`settings.runners.rteMode_${value}Hint`),
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
          // a new one outbound ; one from before 7.3, without a mode, database
          initial: (r) => (r && r.id ? r.rte_mode || 'database' : 'outbound'),
          dependency: 'kind',
          dependencyValues: ['rte'],
          noTable: true,
        },
        {
          // the image its container runs (informational : the container decides) : the published
          // rte-full and rte-core, every execution environment the Designer built (its last good
          // build's image ; one never built is not listed), or Other, typed below
          key: 'rte_image_choice',
          step: 'image',
          // the icon of the Designer's EE images
          icon: 'cubes',
          label: t('settings.runners.rteImage'),
          help: t('settings.runners.rteImageHelp'),
          type: 'select',
          parent: 'rteImages',
          values: 'runner/images',
          valueKey: 'image',
          labelKey: 'label',
          appendValues: () => [{ image: RTE_OTHER_IMAGE, label: t('settings.runners.rteImageOther') }],
          initial: (r) => r?.rte_image || RTE_PUBLISHED_IMAGES.full,
          dependency: 'kind',
          dependencyValues: ['rte'],
          noTable: true,
          hidden: true,
        },
        {
          // Add execution environment, under the dropdown : the Designer in a new tab
          key: 'rte_add_environment',
          step: 'image',
          label: '',
          type: 'component',
          component: defineAsyncComponent(() => import('@/components/AppAddRuntimeEnvironment.vue')),
          dependency: 'kind',
          dependencyValues: ['rte'],
          noTable: true,
          hidden: true,
        },
        {
          key: 'rte_image',
          step: 'image',
          icon: 'cubes',
          label: t('settings.runners.rteImage'),
          placeholder: 'registry.example.com/af/rte-vmware:7.8.0',
          showWhen: (r) => r.rte_image_choice === RTE_OTHER_IMAGE,
          requiredWhen: (r) => r.rte_image_choice === RTE_OTHER_IMAGE,
          hidden: true,
          noTable: true,
        },
        {
          // the list's Mode column : an RTE's, as a pill
          key: 'rte_mode_column',
          label: t('settings.runners.rteMode'),
          noInput: true,
          // in Columns, off at first : the list shows default, enabled, name, type and description
          hidden: true,
          render: (_, r) => rteModePill(t, r),
          sortValue: (r) => (r?.type === 'rte' ? r.rte_mode || 'database' : ''),
        },
        {
          // a socket-mode RTE's socket : connected or not, as a pill
          key: 'socket',
          label: t('settings.runners.socket'),
          noInput: true,
          hidden: true,
          render: (_, r) => socketPill(t, r),
          sortValue: (r) => (r?.socket ? (r.socket.connected ? 1 : 0) : -1),
        },
        {
          // the list's Type column : the kind's full name
          key: 'type',
          label: t('settings.runners.type'),
          noInput: true,
          render: (_, r) => escapeHtml(t(`settings.runners.kind_${runnerKind(r)}`)) + defaultNote(t, !!r?.is_default),
          sortValue: (r) => runnerKind(r),
        },
        {
          key: 'flavour',
          label: t('settings.runners.flavour'),
          noInput: true,
          noTable: true,
          render: (v) => escapeHtml(RUNNER_FLAVOURS.find((x) => x.value === (v || null))?.label || ''),
        },
        {
          key: 'description',
          icon: 'info-circle',
          line: 0,
          label: t('settings.fields.description'),
          required: false,
        },
        {
          // a column only : its credential's server (an RTE that registered itself : its own)
          key: 'uri',
          icon: 'globe',
          label: t('settings.fields.uri'),
          noInput: true,
          noTable: true,
        },
        {
          // as whom and where : a credential of Connections > Credentials of its kind (an RTE's
          // RTE_TOKEN, a Semaphore's or a Rundeck's API token, an AWX's token or user and password,
          // a Jenkins user and its API token), with its server
          key: 'credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.runners.credential'),
          help: (r) => t(`settings.runners.credentialHelp_${r.kind || 'rte'}`),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          required: true,
          // the credentials of its kind
          choicesWhen: (c, item) => !c?.name || c.credential_type === (item.kind || 'rte'),
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: (item) => ({ credential_type: item.kind || 'rte' }),
          hidden: true,
          noTable: true,
        },
        {
          // a Semaphore's project id, a Rundeck's project name, a Jenkins' folder : under its
          // credential, where on that server it launches
          key: 'project',
          step: 'credentials',
          icon: 'folder',
          line: 1,
          label: t('settings.runners.project'),
          required: false,
          noTable: true,
          help: (r) =>
            t(`settings.runners.projectHelp_${PROJECT_RUNNER_KINDS.includes(r.kind) ? r.kind : 'semaphore'}`),
          dependency: 'kind',
          dependencyValues: PROJECT_RUNNER_KINDS,
        },
        {
          // a column only : its credential's TLS
          key: 'ignore_certs',
          label: t('settings.ldap.ignoreCerts'),
          type: 'checkbox',
          noInput: true,
          noTable: true,
        },
      ],
    },
    notificationChannels: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.notifications'),
      type: 'notificationchannel',
      label: t('settings.notificationChannels.label'),
      titleKey: 'notificationChannels',
      labelPlural: t('settings.notificationChannels.labelPlural'),
      description: t('settings.notificationChannels.description'),
      icon: 'bell',
      selectable: false,
      // a channel has its own page (pages/admin/notification-channel.vue) : its row and Edit open
      // it, Add the wizard
      openPage: (item) => `/settings/notifications/${item.id}`,
      // the dialog in steps : the channel, its type, then its type's own (one at a time : a step's
      // when follows the type chosen)
      steps: [
        { key: 'channel', label: t('settings.notificationChannels.stepChannel') },
        { key: 'type', label: t('settings.notificationChannels.stepType') },
        // its credential first, as on every page : mail's smtp one (the mail server, its port and
        // TLS, the login ; none : its own server, port and TLS, no login), a Telegram bot's or a
        // webhook's token ; then mail's from address
        // a Slack channel : how it posts first, an incoming webhook or a Slack app
        {
          key: 'delivery',
          label: t('settings.notificationChannels.stepDelivery'),
          when: (i) => channelType(i) === 'slack',
        },
        {
          key: 'credentials',
          label: t('settings.common.tabCredentials'),
          when: (i) => ['mail', 'telegram', 'webhook'].includes(channelType(i)) || isSlackApp(i),
        },
        { key: 'sender', label: t('settings.notificationChannels.stepSender'), when: (i) => channelType(i) === 'mail' },
        {
          key: 'connection',
          label: t('settings.notificationChannels.stepWebhook'),
          when: (i) => ['slack', 'teams'].includes(channelType(i)) && !isSlackApp(i),
        },
        {
          key: 'connection',
          label: t('settings.notificationChannels.stepSlackApp'),
          when: (i) => isSlackApp(i),
        },
        {
          key: 'connection',
          label: t('settings.notificationChannels.stepBot'),
          when: (i) => channelType(i) === 'telegram',
        },
        {
          key: 'connection',
          label: t('settings.notificationChannels.stepEndpoint'),
          when: (i) => channelType(i) === 'webhook',
        },
        {
          key: 'payload',
          label: t('settings.notificationChannels.stepPayload'),
          when: (i) => channelType(i) === 'webhook',
        },
      ],
      // in the row menu : editing, turning it on or off, for mail making it the active one, a test
      // (on its page, its dialog open), then Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        ...enableActions(t('settings.notificationChannels.enable'), t('settings.notificationChannels.disable')),
        {
          // a mail channel only : the one the app sends its mail with ; the others stop being it
          name: 'use',
          title: t('settings.notificationChannels.useForMail'),
          icon: 'check',
          color: 'edit',
          shownWhen: (m) => m.type === 'mail',
          enabledWhen: (m) => !m.is_active,
          update: () => ({ is_active: 1 }),
        },
        {
          name: 'send_test',
          title: t('settings.notificationChannels.sendTest'),
          icon: 'paper-plane',
          color: 'test',
          dividerBefore: true,
          to: (m) => ({ path: `/settings/notifications/${m.id}`, query: { test: '1' } }),
        },
        {
          name: 'delete',
          title: t('common.delete'),
          icon: 'trash',
          color: 'delete',
        },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          // a mail channel the app sends its mail with : "(default)" after its type (defaultNote)
          key: 'is_active',
          label: t('settings.notificationChannels.active'),
          type: 'checkbox',
          noInput: true,
          noTable: true,
        },
        {
          // sending or not : a yes / no column ; a new channel is on, the row menu turns it on or off
          key: 'enabled',
          label: t('settings.notificationChannels.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        { key: 'name', step: 'channel', label: t('settings.fields.name'), required: true, icon: 'heading' },
        {
          // its type : radios, each its label and a few words ; set when it is made, it stays
          key: 'type',
          step: 'type',
          label: t('settings.notificationChannels.type'),
          type: 'radio',
          required: true,
          options: CHANNEL_TYPES.map((value) => ({
            value,
            label: t(`settings.notificationChannels.type_${value}`),
            hint: t(`settings.notificationChannels.typeHint_${value}`),
          })),
          initial: (r) => r?.type || 'mail',
          render: (v, r) =>
            esc(t(`settings.notificationChannels.type_${CHANNEL_TYPES.includes(v) ? v : 'mail'}`)) +
            defaultNote(t, !!r?.is_active),
        },
        {
          // what it is for : a column after the type
          key: 'description',
          step: 'channel',
          label: t('settings.fields.description'),
          icon: 'info-circle',
        },
        // ─── mail ───
        {
          key: 'from_address',
          step: 'sender',
          type: 'email',
          label: t('settings.mail.mailFrom'),
          help: t('settings.mail.mailFromHelp'),
          placeholder: 'noreply@example.com',
          required: true,
          icon: 'envelope',
          hidden: true,
          showWhen: (i) => channelType(i) === 'mail',
        },
        {
          // where it sends and as whom : an smtp credential of Connections > Credentials (the mail
          // server, its port and TLS, the login, or No login for a relay) or an entraid one, or a
          // New one. A new mail channel always names one ; one without (from before, or the
          // upgrade's relay) keeps its own server, on its page
          key: 'credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.notificationChannels.credential'),
          help: t('settings.notificationChannels.helpCredential'),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: { credential_type: 'smtp' },
          // the smtp credentials, and the entraid ones (Microsoft 365 with OAuth2)
          choicesWhen: (c) => !c?.name || ['smtp', 'entraid'].includes(c.credential_type),
          hidden: true,
          showWhen: (i) => channelType(i) === 'mail',
          requiredWhen: (i) => channelType(i) === 'mail',
        },
        {
          // an entraid credential : how it sends, Microsoft Graph (the default) or SMTP with OAuth2
          key: 'send_through',
          step: 'credentials',
          label: t('settings.notificationChannels.sendThrough'),
          type: 'radio',
          options: sendThroughOptionList(t),
          initial: (r) => (SEND_THROUGH.includes(r?.send_through) ? r.send_through : 'graph'),
          hidden: true,
          noTable: true,
          showWhen: (i, lists) =>
            channelType(i) === 'mail' && credentialTypeOf(lists?.credentials, i?.credential) === 'entraid',
        },
        // ─── slack, teams ───
        {
          // a Slack channel : an incoming webhook (the default), or a Slack app whose buttons vote
          key: 'delivery',
          step: 'delivery',
          label: t('settings.notificationChannels.delivery'),
          type: 'radio',
          options: slackDeliveryOptionList(t),
          initial: (r) => (SLACK_DELIVERIES.includes(r?.delivery) ? r.delivery : 'webhook'),
          hidden: true,
          noTable: true,
          showWhen: (i) => channelType(i) === 'slack',
        },
        {
          // the webhook's address : a secret, never shown again once saved
          key: 'webhook_url',
          step: 'connection',
          type: 'password',
          label: t('settings.notificationChannels.webhookUrl'),
          help: (i) =>
            t(`settings.notificationChannels.webhookUrlHelp_${channelType(i) === 'teams' ? 'teams' : 'slack'}`),
          placeholder: 'https://',
          required: true,
          icon: 'link',
          hidden: true,
          showWhen: (i) => ['slack', 'teams'].includes(channelType(i)) && !isSlackApp(i),
        },
        // ─── webhook ───
        {
          key: 'url',
          step: 'connection',
          label: t('settings.notificationChannels.url'),
          help: t('settings.notificationChannels.urlHelp'),
          placeholder: 'https://hooks.example.com/ansibleforms',
          required: true,
          icon: 'globe',
          hidden: true,
          showWhen: (i) => channelType(i) === 'webhook',
        },
        {
          key: 'method',
          step: 'connection',
          label: t('settings.notificationChannels.method'),
          icon: 'arrow-right',
          type: 'select',
          parent: 'webhookMethods',
          values: ['POST', 'PUT'].map((value) => ({ value, label: value })),
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.method || 'POST',
          hidden: true,
          showWhen: (i) => channelType(i) === 'webhook',
        },
        {
          // telegram : its bot token ; a Slack app : its bot token (xoxb-) ; webhook : a bearer
          // token - each the password of an api credential of Connections > Credentials, or a New one
          key: 'token_credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.notificationChannels.tokenCredential_webhook'),
          dialogLabel: (i) => t(`settings.notificationChannels.tokenCredential_${tokenKind(i)}`),
          help: (i) => t(`settings.notificationChannels.tokenCredentialHelp_${tokenKind(i)}`),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: { credential_type: 'api' },
          // the api credentials only : a token is their password
          choicesWhen: (c) => !c?.name || c.credential_type === 'api',
          hidden: true,
          showWhen: (i) => ['telegram', 'webhook'].includes(channelType(i)) || isSlackApp(i),
          requiredWhen: (i) => channelType(i) === 'telegram' || isSlackApp(i),
        },
        {
          // a Slack app : its app-level token (xapp-, connections:write), the password of an api
          // credential : the Socket Mode connection its button clicks come through
          key: 'app_token_credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.notificationChannels.appTokenCredential'),
          help: t('settings.notificationChannels.appTokenCredentialHelp'),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          createDefaults: { credential_type: 'api' },
          choicesWhen: (c) => !c?.name || c.credential_type === 'api',
          hidden: true,
          noTable: true,
          showWhen: (i) => isSlackApp(i),
          requiredWhen: (i) => isSlackApp(i),
        },
        // ─── telegram, a Slack app : its chat or channel, after its bot token ───
        {
          key: 'chat_id',
          step: 'connection',
          label: t('settings.notificationChannels.chatId'),
          dialogLabel: (i) => t(`settings.notificationChannels.${isSlackApp(i) ? 'chatId_slack' : 'chatId'}`),
          help: (i) => t(`settings.notificationChannels.${isSlackApp(i) ? 'chatIdHelp_slack' : 'chatIdHelp'}`),
          placeholder: (i) => (isSlackApp(i) ? 'C0123456789' : '-1001234567890'),
          required: true,
          icon: 'comments',
          hidden: true,
          showWhen: (i) => channelType(i) === 'telegram' || isSlackApp(i),
        },
        {
          // a Bot API of its own (a local Bot API server) ; empty : api.telegram.org
          key: 'api_url',
          step: 'connection',
          label: t('settings.notificationChannels.apiUrl'),
          help: t('settings.notificationChannels.apiUrlHelp'),
          placeholder: 'https://api.telegram.org',
          icon: 'globe',
          hidden: true,
          showWhen: (i) => channelType(i) === 'telegram',
        },
        {
          key: 'verify_tls',
          step: 'connection',
          type: 'checkbox',
          label: t('settings.notificationChannels.verifyTls'),
          help: t('settings.notificationChannels.verifyTlsHelp'),
          initial: (r) => (r?.id ? !!r.verify_tls : true),
          hidden: true,
          showWhen: (i) => channelType(i) === 'webhook',
        },
        {
          key: 'headers',
          step: 'payload',
          type: 'textarea',
          rows: 3,
          label: t('settings.notificationChannels.headers'),
          help: t('settings.notificationChannels.headersHelp'),
          icon: 'list',
          placeholder: '{ "X-Source": "ansibleforms" }',
          hidden: true,
          showWhen: (i) => channelType(i) === 'webhook',
        },
        {
          key: 'payload',
          step: 'payload',
          type: 'textarea',
          rows: 9,
          label: t('settings.notificationChannels.payload'),
          help: t('settings.notificationChannels.payloadHelp', { placeholders: PAYLOAD_PLACEHOLDERS }),
          icon: 'code',
          placeholder: DEFAULT_PAYLOAD,
          hidden: true,
          showWhen: (i) => channelType(i) === 'webhook',
        },
      ],
    },
    syslogServers: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.syslog'),
      type: 'syslogserver',
      label: t('settings.syslogServers.label'),
      titleKey: 'syslogServers',
      labelPlural: t('settings.syslogServers.labelPlural'),
      description: t('settings.syslogServers.description'),
      icon: 'tower-broadcast',
      selectable: false,
      // a server has its own page (pages/admin/syslog-server.vue) : its row and Edit open it, Add
      // the wizard
      openPage: (item) => `/settings/syslog/${item.id}`,
      // the dialog in steps : the server, where it listens, what it gets and how it is written
      steps: [
        { key: 'server', label: t('settings.syslogServers.stepServer') },
        { key: 'connection', label: t('settings.syslogServers.stepConnection') },
        { key: 'messages', label: t('settings.syslogServers.stepMessages') },
      ],
      // in the row menu : editing, turning it on or off, a test message (on its page), then
      // Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        ...enableActions(t('settings.syslogServers.enable'), t('settings.syslogServers.disable')),
        {
          name: 'send_test',
          title: t('settings.syslogServers.sendTest'),
          icon: 'paper-plane',
          color: 'test',
          dividerBefore: true,
          // its page, the message sent there once it is open (a tab of its own no more)
          to: (m) => ({ path: `/settings/syslog/${m.id}`, query: { test: '1' } }),
        },
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          // sending or not : a yes / no column ; a new server is enabled, the row menu turns it
          // on or off
          key: 'enabled',
          label: t('settings.syslogServers.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        { key: 'name', label: t('settings.fields.name'), required: true, icon: 'heading' },
        { key: 'description', label: t('settings.fields.description'), icon: 'info-circle' },
        {
          // where it listens, as the table shows it : not a field of the dialog
          key: 'address',
          label: t('settings.syslogServers.address'),
          noInput: true,
          render: (v, row) => esc(syslogAddress(row)),
          sortValue: (r) => syslogAddress(r),
          // in Columns : the description shows instead
          hidden: true,
        },
        {
          key: 'protocol',
          step: 'connection',
          label: t('settings.syslogServers.protocol'),
          help: t('settings.syslogServers.protocolHelp'),
          icon: 'network-wired',
          type: 'select',
          parent: 'syslogProtocols',
          values: ['udp4', 'tcp4', 'tls4', 'udp6', 'tcp6', 'tls6', 'unix', 'unix-connect'].map((value) => ({
            value,
            label: value,
          })),
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.protocol || 'udp4',
          hideBelow: 740,
        },
        {
          key: 'host',
          step: 'connection',
          label: t('settings.syslogServers.host'),
          help: t('settings.syslogServers.hostHelp'),
          placeholder: 'syslog.example.com',
          icon: 'server',
          hidden: true,
          showWhen: (i) => !String(i?.protocol || 'udp4').startsWith('unix'),
        },
        {
          key: 'port',
          step: 'connection',
          type: 'number',
          label: t('settings.syslogServers.port'),
          help: t('settings.syslogServers.portHelp'),
          initial: (r) => r?.port ?? 514,
          icon: 'arrows-alt-v',
          hidden: true,
          showWhen: (i) => !String(i?.protocol || 'udp4').startsWith('unix'),
        },
        {
          key: 'path',
          step: 'connection',
          label: t('settings.syslogServers.path'),
          help: t('settings.syslogServers.pathHelp'),
          placeholder: '/dev/log',
          icon: 'folder',
          hidden: true,
          showWhen: (i) => String(i?.protocol || '').startsWith('unix'),
        },
        {
          // the server log, the audit entries, or both
          key: 'receives',
          step: 'messages',
          label: t('settings.syslogServers.receives'),
          help: t('settings.syslogServers.receivesHelp'),
          icon: 'inbox',
          type: 'select',
          parent: 'syslogReceives',
          values: ['both', 'audit', 'log'].map((value) => ({
            value,
            label: t(`settings.syslogServers.receives_${value}`),
          })),
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.receives || 'both',
          render: (v) => syslogReceivesText(t, v),
        },
        {
          key: 'level',
          step: 'messages',
          label: t('settings.syslogServers.level'),
          help: t('settings.syslogServers.levelHelp'),
          icon: 'signal',
          type: 'select',
          parent: 'syslogLevels',
          values: ['error', 'warning', 'notice', 'info', 'debug'].map((value) => ({ value, label: value })),
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.level || 'info',
          hideBelow: 900,
        },
        {
          key: 'type',
          step: 'messages',
          label: t('settings.syslogServers.type'),
          help: t('settings.syslogServers.typeHelp'),
          icon: 'file-lines',
          type: 'select',
          parent: 'syslogTypes',
          values: [
            { value: 'BSD', label: 'BSD (RFC 3164)' },
            { value: '5424', label: 'RFC 5424' },
          ],
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.type || 'BSD',
          hidden: true,
        },
        {
          key: 'app_name',
          step: 'messages',
          label: t('settings.syslogServers.appName'),
          help: t('settings.syslogServers.appNameHelp'),
          placeholder: 'AnsibleForms',
          icon: 'tag',
          hidden: true,
        },
        {
          key: 'source',
          step: 'messages',
          label: t('settings.syslogServers.source'),
          help: t('settings.syslogServers.sourceHelp'),
          placeholder: 'localhost',
          icon: 'desktop',
          hidden: true,
        },
      ],
    },
    announcements: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.announcement'),
      type: 'announcement',
      label: t('settings.interface.announcementLabel'),
      titleKey: 'announcements',
      labelPlural: t('settings.interface.announcementPlural'),
      description: t('settings.interface.announcementDescription'),
      icon: 'bullhorn',
      selectable: false,
      // an announcement has its own page (pages/admin/announcement.vue) : its row and Edit open it,
      // Add announcement the wizard (a new one, enabled)
      openPage: (item) => `/settings/announcements/${item.id}`,
      // New opens the wizard : what it says, then when it shows
      steps: [
        { key: 'message', label: t('settings.interface.announcementStepMessage') },
        { key: 'when', label: t('settings.interface.announcementStepWhen') },
      ],
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        ...enableActions(t('settings.interface.announcementEnable'), t('settings.interface.announcementDisable')),
        {
          name: 'delete',
          title: t('common.delete'),
          icon: 'trash',
          color: 'delete',
        },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          // shown under the header or not, first as every list's Enabled ; a new one is
          key: 'enabled',
          label: t('settings.interface.announcementEnabled'),
          type: 'checkbox',
          noInput: true,
        },
        {
          key: 'message',
          label: t('settings.interface.banner'),
          help: t('settings.interface.bannerHelp'),
          required: true,
          icon: 'bullhorn',
        },
        {
          // its colour and icon under the header
          key: 'level',
          label: t('settings.interface.bannerLevel'),
          help: t('settings.interface.bannerLevelHelp'),
          icon: 'circle-info',
          type: 'select',
          // its choices (a select reads them from a parent list)
          parent: 'announcementLevels',
          values: ['info', 'warning', 'danger'].map((value) => ({
            value,
            label: t(`settings.interface.banner_${value}`),
          })),
          valueKey: 'value',
          labelKey: 'label',
          initial: (r) => r?.level || 'info',
          render: (v) => announcementLevelPill(t, v),
        },
        {
          key: 'start_at',
          step: 'when',
          icon: 'calendar',
          label: t('settings.interface.bannerStart'),
          help: t('settings.interface.bannerStartHelp'),
          type: 'datetime',
          convertToUtc: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        {
          key: 'end_at',
          step: 'when',
          icon: 'calendar',
          label: t('settings.interface.bannerEnd'),
          help: t('settings.interface.bannerEndHelp'),
          type: 'datetime',
          convertToUtc: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        {
          key: 'created_by',
          label: t('settings.interface.announcementCreatedBy'),
          noInput: true,
          hideBelow: 1200,
          render: (v) => (v ? escapeHtml(v) : '–'),
        },
      ],
    },
    delegations: {
      // Settings > Access > Delegations : every approval delegation (models/approvalDelegation.model.js
      // on the server), a user away handing their approvals to another. No page of its own : a
      // delegation has no name, New and Edit open the dialog. One of the delegations repository is
      // written to its file too ; one of the config seed is read only (its managed)
      pageTitle: t('sidebar.delegations'),
      type: 'approvaldelegation',
      label: t('delegations.label'),
      titleKey: 'delegations',
      labelPlural: t('sidebar.delegations'),
      description: t('delegations.description'),
      icon: 'user-clock',
      selectable: false,
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          key: 'user',
          label: t('delegations.user'),
          help: t('delegations.userHelp'),
          required: true,
          icon: 'user',
          placeholder: 'ldap/maria',
          render: (v, r) => `${escapeHtml(v || '–')} ${repositoryBadge(t, r)}`.trim(),
        },
        {
          // what it goes to : a user by name, the members of a group, the holders of a role ; the
          // list shows it as the icon before Delegated to
          key: 'delegate_type',
          label: t('delegations.delegateTo'),
          help: t('delegations.delegateTypeHelp'),
          required: true,
          icon: 'user-check',
          type: 'select',
          parent: 'delegateTypes',
          values: delegateTypeChoices(t),
          // a new one goes to a user, as one kept before the types
          initial: (item) => delegateTypeOf(item.delegate_type),
          noTable: true,
        },
        {
          key: 'delegate_to',
          // its label, icon, example and help as the type chosen has them
          label: t('delegations.delegatedTo'),
          dialogLabel: (item) => delegateField(t, item.delegate_type).label,
          help: (item) => delegateField(t, item.delegate_type).help,
          placeholder: (item) => delegateField(t, item.delegate_type).placeholder,
          icon: (item) => delegateField(t, item.delegate_type).icon,
          // a role is picked from every role of the app (GET profile/roles, the names only), a user
          // or a group typed
          typeOf: (item) => (delegateTypeOf(item.delegate_type) === 'role' ? 'select' : undefined),
          parent: 'delegateRoles',
          values: 'profile/roles',
          valueKey: 'name',
          labelKey: 'name',
          clearable: true,
          emptyLabel: t('delegations.chooseRole'),
          required: true,
          render: (v, r) => delegateCell(t, r),
        },
        {
          key: 'start',
          label: t('delegations.start'),
          help: t('delegations.startHelp'),
          required: true,
          icon: 'calendar',
          type: 'date',
          render: (v) => escapeHtml(dayText(v)),
        },
        {
          key: 'end',
          label: t('delegations.end'),
          help: t('delegations.endHelp'),
          required: true,
          icon: 'calendar',
          type: 'date',
          render: (v) => escapeHtml(dayText(v)),
        },
        {
          key: 'comment',
          label: t('delegations.comment'),
          help: t('delegations.commentHelp'),
          icon: 'comment',
          hideBelow: 1200,
          render: (v) => (v ? escapeHtml(v) : '–'),
        },
      ],
    },
    labels: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.labels'),
      type: 'label',
      label: t('settings.labels.label'),
      titleKey: 'labels',
      labelPlural: t('settings.labels.labelPlural'),
      description: t('settings.labels.description'),
      icon: 'tag',
      selectable: false,
      // a label has its own page (pages/admin/label.vue) : its row and Edit open it, Add label the
      // wizard (a new one, shown, after the others)
      openPage: (item) => `/settings/labels/${item.id}`,
      // in the header's order, as the server lists them (lowest position first)
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        ...enableActions(t('settings.labels.enable'), t('settings.labels.disable')),
        // its place in the header : one up, one down
        ...moveActions('label', t('settings.labels.moveUp'), t('settings.labels.moveDown')),
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete', dividerBefore: true },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          // shown beside the logo or not, first as every list's Enabled ; a new one is
          key: 'enabled',
          label: t('settings.labels.enabled'),
          type: 'checkbox',
          noInput: true,
        },
        {
          // its text, in the table as the header shows it : a pill in its colour
          key: 'name',
          label: t('settings.labels.label'),
          help: t('settings.labels.nameHelp'),
          required: true,
          icon: 'tag',
          placeholder: 'PRODUCTION',
          render: (v, r) => pill(PILL[r?.color] || PILL.grey, v),
        },
        {
          key: 'color',
          label: t('settings.labels.color'),
          help: t('settings.labels.colorHelp'),
          icon: 'palette',
          // round swatches in the pills' colours, as the label's page
          type: 'swatches',
          required: true,
          options: LABEL_COLORS.map((value) => ({
            value,
            label: t(`settings.labels.color_${value}`),
            cls: PILL[value],
          })),
          initial: (r) => r?.color || 'red',
          // not in the table : the Label column shows it, the pill in its colour
          noTable: true,
        },
        {
          // the header with every label enabled, this one as typed : the dialog's preview (the
          // label's page draws its own)
          key: 'preview',
          label: t('settings.labels.preview'),
          type: 'component',
          // loaded when the dialog shows it : this config is read without a .vue in tests and the
          // other pages
          component: defineAsyncComponent(() => import('@/components/AppLabelsPreview.vue')),
          props: (item, items) => ({
            labels: [...(items || []).filter((l) => l.enabled), { name: item?.name, color: item?.color }],
          }),
          // not stored : the server keeps a label's own fields only
          noTable: true,
        },
        {
          // its place in the header, lowest first ; a new one after the others
          key: 'position',
          label: t('settings.labels.position'),
          help: t('settings.labels.positionHelp'),
          icon: 'arrow-down-1-9',
          type: 'number',
          noInput: true,
          // not in the table : its rows are in this order, Move up and Move down change it
          noTable: true,
        },
      ],
    },
    disclaimerVersions: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.disclaimer'),
      type: 'disclaimerversion',
      label: t('settings.disclaimer.label'),
      titleKey: 'disclaimer',
      labelPlural: t('settings.disclaimer.labelPlural'),
      description: t('settings.disclaimer.description'),
      icon: 'layer-group',
      selectable: false,
      // a disclaimer has its own page (pages/admin/disclaimer-version.vue) : its row and Edit open
      // it, Add disclaimer the dialog (a new one, not enabled) ; enabled from its row menu (the one
      // users accept : who accepted it is not asked again), or deleted with who accepted it
      openPage: (item) => `/settings/disclaimer/${item.version}`,
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        {
          // Enable this version : the one users accept (who accepted it is not asked again), as
          // every list with an Enabled column
          name: 'enable',
          title: t('settings.common.enable'),
          icon: 'toggle-on',
          color: 'edit',
          dividerBefore: true,
          shownWhen: (r) => !r.enabled,
          confirm: (_count, rows) => t('settings.disclaimer.restoreConfirm', { version: rows[0].version }),
          done: (version) => t('settings.disclaimer.restoreDone', { version }),
          run: async (ids) => {
            await axios.post(`/api/v2/disclaimerversion/${ids[0]}/enable`, { enabled: true });
            return ids[0];
          },
        },
        {
          // Disable the enabled one : the disclaimer is off until a version is enabled again
          name: 'disable',
          title: t('settings.common.disable'),
          icon: 'toggle-off',
          color: 'edit',
          dividerBefore: true,
          shownWhen: (r) => !!r.enabled,
          confirm: (_count, rows) => t('settings.disclaimer.disableConfirm', { version: rows[0].version }),
          done: (version) => t('settings.disclaimer.disableDone', { version }),
          run: async (ids) => {
            await axios.post(`/api/v2/disclaimerversion/${ids[0]}/enable`, { enabled: false });
            return ids[0];
          },
        },
        {
          // the current one too : the one before is current again (the last one deleted switches
          // the disclaimer off)
          name: 'delete',
          title: t('common.delete'),
          icon: 'trash',
          color: 'delete',
        },
      ],
      fields: [
        { key: 'id', hidden: true, noInput: true, noTable: true },
        {
          // the one users accept, first as every list's Enabled
          key: 'enabled',
          label: t('settings.disclaimer.versionEnabled'),
          type: 'checkbox',
          noInput: true,
        },
        { key: 'version', label: t('settings.disclaimer.version'), icon: 'hashtag', noInput: true },
        {
          key: 'title',
          label: t('settings.disclaimer.title'),
          help: t('settings.disclaimer.titleHelp'),
          icon: 'heading',
          required: true,
        },
        {
          key: 'text',
          label: t('settings.disclaimer.text'),
          type: 'textarea',
          rows: 10,
          icon: 'file-lines',
          help: t('settings.disclaimer.textHelp'),
          required: true,
          noTable: true,
        },
        {
          key: 'checkbox_label',
          label: t('settings.disclaimer.checkbox'),
          dialogLabel: t('settings.disclaimer.checkboxShort'),
          icon: 'square-check',
          help: t('settings.disclaimer.checkboxHelp'),
          required: true,
          noTable: true,
          // a new one : the usual words, to change at will
          initial: (r) => r?.checkbox_label || t('settings.disclaimer.checkboxDefault'),
        },
        { key: 'created_by', label: t('settings.disclaimer.publishedBy'), noInput: true },
        {
          key: 'created_at',
          label: t('settings.disclaimer.publishedAt'),
          type: 'datetime',
          noInput: true,
          render: (v) => (v ? Helpers.formatServerDate(v) : '–'),
        },
        { key: 'acceptances', label: t('settings.disclaimer.tabAcceptances'), noInput: true, align: 'end' },
        // the current one (a column of the api, not shown)
        { key: 'current', noInput: true, noTable: true },
      ],
    },
    secretStores: {
      // the page title is the menu entry's label (AppSidebar), so the two always match
      pageTitle: t('sidebar.secretStores'),
      type: 'secretstore',
      label: t('settings.secretStores.label'),
      titleKey: 'secretStores',
      description: t('settings.secretStores.description'),
      icon: 'vault',
      selectable: false,
      // the dialog in steps : what the store is, its type, how the app logs in and where (its
      // credential carries the address), the type's options
      steps: [
        { key: 'store', label: t('settings.secretStores.stepStore') },
        { key: 'type', label: t('settings.secretStores.stepType') },
        { key: 'credentials', label: t('settings.secretStores.stepAuth') },
        { key: 'options', label: t('settings.secretStores.stepOptions') },
      ],
      // the Enterprise switch is not stored : a namespace is ; the address and TLS are the
      // credential's (the API shows them on the store, never written back)
      beforeSave: ({ vault_enterprise, url: _url, ignore_certs: _ignoreCerts, ca_bundle: _caBundle, ...item }) => ({
        ...item,
        // no namespace but in a Vault Enterprise
        namespace: item.type === 'vault' && vault_enterprise ? item.namespace || '' : '',
        // writing : on with its prefix, off with none
        write_enabled: item.write_enabled ? 1 : 0,
        write_prefix: item.write_enabled ? String(item.write_prefix || '').trim() : '',
        // a CyberArk's writes : through its PVWA, only while writing is on
        ...pvwaOf(item),
      }),
      // a store has its own page (pages/admin/secret-store.vue) : its row and Edit open it, New the
      // wizard
      openPage: (item) => `/settings/secret-stores/${item.id}`,
      // in the row menu, as the runners' : editing, the test, its credentials (on its page), then
      // Delete last, each apart
      actions: [
        { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
        {
          name: 'test',
          title: t('settings.common.testConnection'),
          icon: 'plug',
          color: 'test',
          dividerBefore: true,
        },
        {
          // the credential it logs in with : its page's Credentials tab
          name: 'change_credentials',
          title: t('settings.repositories.changeCredentials'),
          icon: 'key',
          color: 'change',
          dividerBefore: true,
          to: (r) => `/settings/secret-stores/${r.id}/credentials`,
        },
        // on or off, as every list with an Enabled column (its page's switch too)
        ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
        { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
      ],
      fields: [
        {
          key: 'id',
          label: t('settings.fields.id'),
          sortable: false,
          required: false,
          noInput: true,
          hidden: true,
          icon: 'key',
        },
        // on or off : first, as the runners' Enabled ; a new one is on
        enabledColumn(t),
        {
          key: 'name',
          icon: 'heading',
          line: 0,
          label: t('settings.fields.name'),
          required: true,
          help: t('settings.secretStores.nameHelp'),
        },
        {
          // HashiCorp Vault or CyberArk CCP : radio buttons ; the list shows its name
          key: 'type',
          step: 'type',
          label: t('settings.secretStores.type'),
          required: true,
          type: 'radio',
          // a short name beside the radio, the rest in its hint ; Vault last, its Vault Enterprise
          // switch right under it
          options: [...SECRET_STORE_TYPES].reverse().map(({ value, short, label }) => ({
            value,
            label: short || label,
            hint: t(`settings.secretStores.type_${value}Hint`),
          })),
          initial: (r) => r?.type || 'vault',
          render: (v) => escapeHtml(SECRET_STORE_TYPES.find((x) => x.value === v)?.label || v || ''),
        },
        {
          // a Vault Enterprise : its namespaces (not stored : a namespace is, see beforeSave)
          key: 'vault_enterprise',
          step: 'type',
          type: 'checkbox',
          label: t('settings.secretStores.enterprise'),
          help: t('settings.secretStores.enterpriseHelp'),
          initial: (r) => !!String(r?.namespace || '').trim(),
          noTable: true,
          dependency: 'type',
          dependencyValues: ['vault'],
          // a CyberArk has no namespaces
          defaultMap: { cyberark_ccp: false },
        },
        {
          key: 'description',
          icon: 'info-circle',
          line: 0,
          label: t('settings.fields.description'),
          required: false,
        },
        {
          // a column only : its credential's server (Connections > Credentials)
          key: 'url',
          icon: 'globe',
          label: t('settings.fields.uri'),
          noInput: true,
          // in Columns : the description shows instead
          hidden: true,
        },
        {
          // how it logs in : a credential of Connections > Credentials, or a New one - a Vault's
          // password is its token, a CyberArk's is a cyberark credential (its AppID, client
          // certificate and key)
          key: 'credential',
          step: 'credentials',
          icon: 'key',
          label: t('settings.secretStores.credential'),
          help: (r) =>
            t(
              r.type === 'cyberark_ccp'
                ? 'settings.secretStores.helpCredentialCyberark'
                : 'settings.secretStores.helpCredential',
            ),
          hidden: true,
          // its address is the credential's : one is needed
          required: true,
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          // a CyberArk's cyberark ones, a Vault's vault ones, as its page
          choicesWhen: (c, item) =>
            !c?.name || c.credential_type === (item.type === 'cyberark_ccp' ? 'cyberark' : 'vault'),
          createWith: 'credentials',
          createLabel: t('settings.repositories.newCredential'),
          // a vault credential (its password the token), or a cyberark one
          createDefaults: (r) => ({ credential_type: r.type === 'cyberark_ccp' ? 'cyberark' : 'vault' }),
          dependency: 'type',
        },
        {
          // in a credential now ; kept on the record for the stores that still have their own,
          // on no step of the dialog
          key: 'token',
          step: 'own',
          icon: 'lock',
          label: t('settings.fields.token'),
          type: 'password',
          hidden: true,
        },
        {
          key: 'namespace',
          step: 'options',
          // only for a Vault Enterprise
          icon: 'folder',
          line: 2,
          label: t('settings.secretStores.namespace'),
          help: t('settings.secretStores.namespaceHelp'),
          required: false,
          hidden: true,
          dependency: 'vault_enterprise',
        },
        {
          // KV v2 or v1 : radio buttons, titled Version above them (among the step's other fields)
          key: 'kv_version',
          step: 'options',
          label: t('settings.secretStores.kvVersion'),
          type: 'radio',
          titled: true,
          options: [
            { value: 2, label: 'KV v2', hint: t('settings.secretStores.kv2Hint') },
            { value: 1, label: 'KV v1', hint: t('settings.secretStores.kv1Hint') },
          ],
          initial: (r) => Number(r?.kv_version) || 2,
          required: false,
          hidden: true,
          dependency: 'type',
          dependencyValues: ['vault'],
        },
        {
          key: 'default_mount',
          step: 'options',
          icon: 'folder-open',
          line: 2,
          label: t('settings.secretStores.defaultMount'),
          help: t('settings.secretStores.defaultMountHelp'),
          placeholder: 'secret',
          required: false,
          hidden: true,
          dependency: 'type',
          dependencyValues: ['vault'],
        },
        {
          // writing : a credential's secret typed in the app written here on Save, only below
          // the prefix (Write to a key, in the New credential dialog)
          key: 'write_enabled',
          step: 'options',
          type: 'checkbox',
          label: t('settings.secretStores.writeEnabled'),
          // a Vault below its prefix, a CyberArk to its safes through its PVWA
          help: (r) =>
            t(
              r?.type === 'cyberark_ccp'
                ? 'settings.secretStores.writeEnabledHelpCyberArk'
                : 'settings.secretStores.writeEnabledHelp',
            ),
          // on for a new store (both types can write) ; off is chosen here, its write prefix
          // still keeps writes below one path
          initial: (r) => (r?.write_enabled === undefined ? true : !!Number(r.write_enabled)),
          noTable: true,
          hidden: true,
        },
        {
          // where it may write, never the whole store : a Vault's prefix, a CyberArk's safes
          key: 'write_prefix',
          step: 'options',
          icon: 'folder-tree',
          label: t('settings.secretStores.writePrefix'),
          dialogLabel: (r) =>
            t(r?.type === 'cyberark_ccp' ? 'settings.secretStores.writeSafes' : 'settings.secretStores.writePrefix'),
          help: (r) =>
            t(
              r?.type === 'cyberark_ccp'
                ? 'settings.secretStores.writeSafesHelp'
                : 'settings.secretStores.writePrefixHelp',
            ),
          placeholder: (r) => (r?.type === 'cyberark_ccp' ? 'Linux, DB' : 'secret/ansibleforms'),
          requiredWhen: (r) => !!r?.write_enabled,
          noTable: true,
          hidden: true,
          showWhen: (r) => !!r?.write_enabled,
        },
        {
          // a CyberArk writing : its PVWA's address
          key: 'pvwa_url',
          step: 'options',
          icon: 'globe',
          label: t('settings.secretStores.pvwaUrl'),
          help: t('settings.secretStores.pvwaUrlHelp'),
          placeholder: 'https://pvwa.example.com',
          requiredWhen: (r) => pvwaShown(r),
          noTable: true,
          hidden: true,
          showWhen: (r) => pvwaShown(r),
        },
        {
          // the API user it writes as : a login of its own (user and password), never one read
          // from a secret store
          key: 'pvwa_credential',
          step: 'options',
          icon: 'user-shield',
          label: t('settings.secretStores.pvwaCredential'),
          help: t('settings.secretStores.pvwaCredentialHelp'),
          type: 'select',
          parent: 'credentials',
          values: 'credential',
          valueKey: 'name',
          labelKey: 'name',
          choicesWhen: (c) => !c?.name || (['userpass', 'api'].includes(c.credential_type) && !c.secret_store),
          // none chosen at first, never the first credential of the list
          initial: (r) => r?.pvwa_credential || '',
          requiredWhen: (r) => pvwaShown(r),
          noTable: true,
          hidden: true,
          showWhen: (r) => pvwaShown(r),
        },
        {
          // how it logs on to the PVWA (its API's auth/<method>/Logon)
          key: 'pvwa_auth',
          step: 'options',
          icon: 'right-to-bracket',
          label: t('settings.secretStores.pvwaAuth'),
          type: 'select',
          parent: 'pvwaAuths',
          values: PVWA_AUTH,
          valueKey: 'name',
          labelKey: 'label',
          initial: (r) => r?.pvwa_auth || 'cyberark',
          noTable: true,
          hidden: true,
          showWhen: (r) => pvwaShown(r),
        },
        {
          // the platform of the accounts it adds
          key: 'platform_id',
          step: 'options',
          icon: 'server',
          label: t('settings.secretStores.platformId'),
          help: t('settings.secretStores.platformIdHelp'),
          placeholder: 'UnixSSH',
          noTable: true,
          hidden: true,
          showWhen: (r) => pvwaShown(r),
        },
        {
          // in a credential now ; kept on the record for the stores that still have their own,
          // on no step of the dialog
          key: 'app_id',
          step: 'own',
          icon: 'id-badge',
          line: 2,
          label: t('settings.secretStores.appId'),
          help: t('settings.secretStores.appIdHelp'),
          hidden: true,
          dependency: 'type',
          dependencyValues: ['cyberark_ccp'],
        },
        {
          // in a credential now ; kept on the record for the stores that still have their own,
          // on no step of the dialog
          key: 'client_cert',
          step: 'own',
          icon: 'certificate',
          type: 'textarea',
          line: 2,
          label: t('settings.secretStores.clientCert'),
          help: t('settings.secretStores.clientCertHelp'),
          placeholder: '-----BEGIN CERTIFICATE-----',
          required: false,
          hidden: true,
          dependency: 'type',
          dependencyValues: ['cyberark_ccp'],
        },
        {
          // in a credential now ; kept on the record for the stores that still have their own,
          // on no step of the dialog
          key: 'client_key',
          step: 'own',
          icon: 'key',
          type: 'textarea',
          line: 2,
          label: t('settings.secretStores.clientKey'),
          help: t('settings.secretStores.clientKeyHelp'),
          placeholder: '-----BEGIN PRIVATE KEY-----',
          required: false,
          hidden: true,
          dependency: 'type',
          dependencyValues: ['cyberark_ccp'],
        },
        {
          key: 'cache_ttl_seconds',
          step: 'options',
          icon: 'clock',
          line: 3,
          type: 'number',
          label: t('settings.secretStores.cacheTtl'),
          help: t('settings.secretStores.cacheTtlHelp'),
          required: false,
          hidden: true,
          dependency: 'type',
        },
        {
          // a column only : its credential's TLS
          key: 'ignore_certs',
          label: t('settings.ldap.ignoreCerts'),
          type: 'checkbox',
          noInput: true,
          hidden: true,
        },
        {
          key: 'extra',
          step: 'options',
          icon: 'code',
          type: 'textarea',
          line: 6,
          label: t('settings.secretStores.extra'),
          help: t('settings.secretStores.extraHelp'),
          placeholder: '{}',
          required: false,
          hidden: true,
          dependency: 'type',
        },
      ],
    },

    backups: {
      icon: 'box-archive',
      type: 'backup',
      label: t('settings.backups.label'),
      labelPlural: t('settings.backups.labelPlural'),
      description: t('settings.backups.description'),
      idKey: 'folder',
      selectable: false,
      // the Add button says what it does : a backup is created (Import backup, before it, brings
      // one in from a download) ; its dialog only asks a description, so it is medium
      createLabel: t('settings.backups.create'),
      // the mirror of Import backup's file-import
      createIcon: 'file-export',
      // created once it says what it is : its description given (the button greyed out till then)
      createNeeds: ['description'],
      dialogSize: 'md',
      // a backup has its own page (pages/admin/backup.vue) : its row and Show backup open it ;
      // Download (a .tar.gz), Restore (the dialog, AppBackupRestore) and Delete from its menu too
      openPage: (item) => `/settings/backups/${item.folder}`,
      actions: [
        {
          name: 'open',
          title: t('common.open'),
          icon: 'info-circle',
          color: 'change',
          to: (item) => `/settings/backups/${item.folder}`,
        },
        { name: 'download', icon: 'download', title: t('settings.backups.download'), color: 'change' },
        // apart from looking and downloading : it overwrites the database and the forms
        { name: 'trigger', icon: 'undo', title: t('settings.backups.restore'), color: 'warning', dividerBefore: true },
        { name: 'delete', icon: 'trash', title: t('common.delete'), color: 'danger' },
      ],
      fields: [
        { key: 'folder', label: t('settings.backups.folder'), noInput: true },
        // rendered with formatServerDate, not dayjs : the server already converted
        // this into the application timezone, so re-converting it in the browser
        // made the date disagree with the folder name beside it
        {
          key: 'date',
          label: t('settings.fields.date'),
          type: 'datetime',
          noInput: true,
          render: (v) => Helpers.formatServerDate(v),
        },
        { key: 'description', label: t('settings.fields.description'), type: 'text', icon: 'info-circle' },
      ],
    },
  };
  // the LDAP directories' list : a directory's own fields (all.ldap), its tabs the New dialog's
  // steps
  all.ldapDirectories = ldapDirectories(t, all.ldap);
  // the databases forms query (Connections > Databases)
  all.databases = databaseSettings(t);
  // the container registries the EE images are pushed to and pulled from (Connections > Registries)
  all.registries = registrySettings(t);
  // the collectors each job's trace is sent to (Connections > Tracing)
  all.tracing = tracingSettings(t);
  all.builders = builderSettings(t);
  // a credential whose user and password a secret store gives : its Login step only when it has
  // something else to ask (a server's address, a database's name ...) ; a plain login has none,
  // and its Save comes with the Store step (#1314)
  const loginStep = all.credentials.steps.find((s) => s.key === 'login');
  loginStep.when = (item) =>
    !readFromStore(item) ||
    all.credentials.fields.some(
      (f) =>
        f.step === 'login' &&
        !['user', 'password', 'login_from_store', 'login_written_note'].includes(f.key) &&
        fieldShownFor(f, item),
    );
  return all;
}

// the credentials a secret store logs in with : never read from a store themselves
const STORE_LOGIN_TYPES = ['cyberark', 'vault', 'custom'];

/**
 * Whether a credential being made reads its user and password from a secret store : its Store
 * step said so, and it is not a secret store's own login (a CyberArk or Vault one has no Store
 * step - a choice made there for another type before is not its own).
 *
 * Args:
 *   item (object): the credential being made.
 *
 * Returns:
 *   boolean: true when they are read from a store.
 */
function readFromStore(item) {
  return (
    item?.secret_source === 'store' &&
    item?.secret_action !== 'write' &&
    !STORE_LOGIN_TYPES.includes(item?.credential_type)
  );
}

/**
 * Whether a credential being made is a Microsoft Entra ID one that signs in with a certificate
 * (mail through Microsoft 365) instead of its client secret : its certificate and key are asked,
 * not its secret.
 *
 * Args:
 *   item (object): the credential being made.
 *
 * Returns:
 *   boolean: true for an entraid credential with Certificate chosen.
 */
export function entraCertificate(item) {
  return item?.credential_type === 'entraid' && item?.entra_auth === 'certificate';
}

/**
 * The type of the credential a record names, from the credentials' list : how a mail channel
 * sends follows it (an entraid one : through Microsoft 365).
 *
 * Args:
 *   credentials (object[]): the credentials ({ name, credential_type }).
 *   name (string): the credential's name.
 *
 * Returns:
 *   string: its credential_type, '' without one.
 */
export function credentialTypeOf(credentials, name) {
  if (!name) return '';
  return (credentials || []).find((c) => c?.name === name)?.credential_type || '';
}

// how a mail channel with an entraid credential sends : Microsoft Graph (the default) or SMTP with
// OAuth2 (models/notificationChannel.js send_through)
export const SEND_THROUGH = ['graph', 'smtp'];

// ---------------------------------------------------------------------------
// Radio choices shared by the settings fields and the admin pages
// ---------------------------------------------------------------------------

// what an Entra ID credential signs in with : its client secret (the default) or a certificate
export const ENTRA_AUTH = ['secret', 'certificate'];

// what an SSH credential logs in with : its password (the default) or a private key
export const SSH_AUTH = ['password', 'key'];

/**
 * Whether a credential is a user and password or an api one, whose host and port are optional
 * and asked behind a switch after its password.
 *
 * Args:
 *   item (object): the credential.
 *
 * Returns:
 *   boolean: true for such a credential.
 */
export function hasOptionalHost(item) {
  return OPTIONAL_HOST_CREDENTIAL_TYPES.includes(item?.credential_type);
}

// what an smtp credential signs in with : no login (a relay, the default) or a user and its password
export const SMTP_AUTH = ['none', 'password'];

/**
 * Whether a credential is an smtp one for a relay : no user nor password asked.
 *
 * Args:
 *   item (object): the credential.
 *
 * Returns:
 *   boolean: true for an smtp credential with No login chosen.
 */
export function smtpRelay(item) {
  return item?.credential_type === 'smtp' && item?.smtp_auth === 'none';
}

/**
 * Whether a credential is an smtp one that signs in with a user and its password.
 *
 * Args:
 *   item (object): the credential.
 *
 * Returns:
 *   boolean: true for an smtp credential with Password chosen.
 */
export function smtpUsesPassword(item) {
  return item?.credential_type === 'smtp' && item?.smtp_auth === 'password';
}

/**
 * What an smtp credential signs in with, as radio choices : no login or a user and its password,
 * each its label and a few words. The smtp_auth field and the credential page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per SMTP_AUTH value, in its order.
 */
export function smtpAuthOptionList(t) {
  return SMTP_AUTH.map((value) => ({
    value,
    label: t(`settings.credentials.smtpSignIn_${value}`),
    hint: t(`settings.credentials.smtpSignInHint_${value}`),
  }));
}

// what a git credential's user signs in with : a token (the default) or its password
export const GIT_AUTH = ['token', 'password'];

/**
 * What a git credential signs in with, as radio choices : a token or its user's password, each its
 * label and a few words. The git_auth field and the credential page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per GIT_AUTH value, in its order.
 */
export function gitAuthOptionList(t) {
  return GIT_AUTH.map((value) => ({
    value,
    label: t(`settings.credentials.gitSignIn_${value}`),
    hint: t(`settings.credentials.gitSignInHint_${value}`),
  }));
}

// the credential types of an AWX, an AAP and an Ascender : a token, or a user and its password
export const AWX_CREDENTIAL_TYPES = ['awx', 'aap', 'ascender'];

// what an AWX, AAP or Ascender credential signs in with : a token (the default) or a user and its
// password
export const AWX_AUTH = ['token', 'password'];

/**
 * Whether a credential being made or edited is an AWX, AAP or Ascender one that signs in with a
 * user and its password : its user is asked, not only a token.
 *
 * Args:
 *   item (object): the credential.
 *
 * Returns:
 *   boolean: true for such a credential with User and password chosen.
 */
export function awxUsesPassword(item) {
  return AWX_CREDENTIAL_TYPES.includes(item?.credential_type) && item?.awx_auth === 'password';
}

/**
 * What an AWX, AAP or Ascender credential signs in with, as radio choices : a token or a user and
 * its password, each its label and a few words. The awx_auth field and the credential page both
 * offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per AWX_AUTH value, in its order.
 */
export function awxAuthOptionList(t) {
  return AWX_AUTH.map((value) => ({
    value,
    label: t(`settings.credentials.awxSignIn_${value}`),
    hint: t(`settings.credentials.awxSignInHint_${value}`),
  }));
}

/**
 * Whether a credential being made or edited is an SSH one that logs in with a private key : its
 * key and passphrase are asked, not its password.
 *
 * Args:
 *   item (object): the credential.
 *
 * Returns:
 *   boolean: true for an ssh credential with Private key chosen.
 */
export function sshUsesKey(item) {
  return item?.credential_type === 'ssh' && item?.ssh_auth === 'key';
}

/**
 * What an SSH credential logs in with, as radio choices : its password or a private key, each its
 * label and a few words. The ssh_auth field and the credential page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per SSH_AUTH value, in its order.
 */
export function sshAuthOptionList(t) {
  return SSH_AUTH.map((value) => ({
    value,
    label: t(`settings.credentials.sshSignIn_${value}`),
    hint: t(`settings.credentials.sshSignInHint_${value}`),
  }));
}

/**
 * How a mail channel with an entraid credential sends, as radio choices : Microsoft Graph or SMTP
 * with OAuth2, each its label and a few words. The send_through field and the notification channel
 * page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per SEND_THROUGH value, in its order.
 */
export function sendThroughOptionList(t) {
  return SEND_THROUGH.map((value) => ({
    value,
    label: t(`settings.notificationChannels.sendThrough_${value}`),
    hint: t(`settings.notificationChannels.sendThroughHint_${value}`),
  }));
}

/**
 * What an Entra ID credential signs in with, as radio choices : its client secret or a certificate,
 * each its label and a few words. The entra_auth field and the credential page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } per ENTRA_AUTH value, in its order.
 */
export function entraAuthOptionList(t) {
  return ENTRA_AUTH.map((value) => ({
    value,
    label: t(`settings.credentials.entraSignIn_${value}`),
    hint: t(`settings.credentials.entraSignInHint_${value}`),
  }));
}

/**
 * What a credential does with a secret store, as radio choices : point to a secret already there,
 * or write the one typed in the Login step to the store on Save. The secret_action field and the
 * credential page both offer these.
 *
 * Args:
 *   t (function): the translation.
 *
 * Returns:
 *   Array<object>: { value, label, hint } for point, then write.
 */
export function secretActionOptionList(t) {
  return [
    {
      value: 'point',
      label: t('settings.credentials.secretPoint'),
      hint: t('settings.credentials.secretPointHint'),
    },
    {
      value: 'write',
      label: t('settings.credentials.secretWriteToStore'),
      hint: t('settings.credentials.secretWriteToStoreHint'),
    },
  ];
}

// ---------------------------------------------------------------------------
// What a credential signs in with, kept consistent as it changes
// ---------------------------------------------------------------------------

// the sign-in choices with no password, per credential type : [the field, the choice without a
// password, the one with] - an SSH one's private key, an smtp relay, an Entra ID one's certificate.
// Written to a secret store, a credential writes its password : these are never offered then
export const SIGN_IN_WITHOUT_PASSWORD = {
  ssh: ['ssh_auth', 'key', 'password'],
  smtp: ['smtp_auth', 'none', 'password'],
  entraid: ['entra_auth', 'certificate', 'secret'],
};

/**
 * Whether a sign-in choice is offered : one with no password (an SSH one's private key, an smtp
 * relay, an Entra ID one's certificate) is not while the credential writes its password to a
 * secret store (the store would refuse it : nothing to write).
 *
 * Args:
 *   key (string): the sign-in field (ssh_auth, smtp_auth, entra_auth).
 *   value (string): the choice.
 *   writing (boolean): whether the credential writes its password to a secret store.
 *
 * Returns:
 *   boolean: true when the choice is offered.
 */
export function signInOffered(key, value, writing) {
  if (!writing) return true;
  return !Object.values(SIGN_IN_WITHOUT_PASSWORD).some(([field, without]) => field === key && without === value);
}

/**
 * Sets a credential's sign-in choice back to the one with a password when it writes its password
 * to a secret store and its choice has none (signInOffered) : Write chosen after Private key, an
 * smtp relay or a certificate.
 *
 * Args:
 *   values (object): the credential being made or edited (changed in place).
 *   writing (boolean): whether it writes its password to a secret store.
 *
 * Returns:
 *   boolean: true when its choice was changed.
 */
export function keepSignInWritable(values, writing) {
  const rule = SIGN_IN_WITHOUT_PASSWORD[values?.credential_type];
  if (!writing || !rule) return false;
  const [field, without, withPassword] = rule;
  if (values[field] !== without) return false;
  values[field] = withPassword;
  return true;
}

/**
 * Keeps a credential's secret store one that allows writing while it writes to one : a store that
 * does not (chosen while it pointed to a secret) is replaced by the only one that does, or cleared.
 * Nothing changes while the stores are not loaded yet.
 *
 * Args:
 *   values (object): the credential being made or edited (changed in place).
 *   stores (object[]): the secret stores ({ name, write_enabled }).
 *   writing (boolean): whether it writes its password to a secret store.
 *
 * Returns:
 *   boolean: true when its store was changed.
 */
export function keepWritableStore(values, stores, writing) {
  if (!writing || !values?.secret_store || !Array.isArray(stores) || !stores.some((s) => s?.name)) return false;
  // step 1 : the stores that allow writing (a number from the list, a boolean from a page)
  const writable = stores.filter((s) => s?.name && !!Number(s.write_enabled));
  if (writable.some((s) => s.name === values.secret_store)) return false;
  // step 2 : the only one that does, or none chosen
  values.secret_store = writable.length === 1 ? writable[0].name : '';
  return true;
}

/**
 * Whether the New credential dialog shows a field for a credential, as the dialog decides it
 * (AppAdminMulti showField) : its own rule (showWhen), or the values of the field it follows
 * (dependency). A field with no input (its id, a count) is left to the dialog.
 *
 * Args:
 *   field (object): the field of the credentials' settings.
 *   item (object): the credential being made.
 *
 * Returns:
 *   boolean: true when the field is shown, so what it holds is saved.
 */
export function credentialFieldShown(field, item) {
  if (field.noInput) return true;
  if (typeof field.showWhen === 'function') return !!field.showWhen(item, {});
  if (field.dependency && Array.isArray(field.dependencyValues)) {
    return field.dependencyValues.includes(item?.[field.dependency]);
  }
  return true;
}

// ---------------------------------------------------------------------------
// A CyberArk secret store's writes, through its PVWA
// ---------------------------------------------------------------------------

// the PVWA's logon methods (its API's auth/<method>/Logon) ; the secret store page offers the same
export const PVWA_AUTH = [
  { name: 'cyberark', label: 'CyberArk' },
  { name: 'ldap', label: 'LDAP' },
  { name: 'radius', label: 'RADIUS' },
  { name: 'windows', label: 'Windows' },
];

/**
 * Whether a secret store's PVWA settings are asked : a CyberArk one that allows writing.
 *
 * Args:
 *   store (object): the secret store being made.
 *
 * Returns:
 *   boolean: true when its PVWA fields show.
 */
function pvwaShown(store) {
  return store?.type === 'cyberark_ccp' && !!store?.write_enabled;
}

/**
 * A secret store's PVWA settings as saved : kept for a CyberArk that allows writing, emptied
 * otherwise.
 *
 * Args:
 *   store (object): the secret store being saved.
 *
 * Returns:
 *   object: its pvwa_url, pvwa_credential, pvwa_auth and platform_id.
 */
function pvwaOf(store) {
  const on = pvwaShown(store);
  return {
    pvwa_url: on ? String(store.pvwa_url || '').trim() : '',
    pvwa_credential: on ? store.pvwa_credential || '' : '',
    pvwa_auth: on ? store.pvwa_auth || 'cyberark' : '',
    platform_id: on ? String(store.platform_id || '').trim() : '',
  };
}

/**
 * What the New credential dialog saves, from its values once the fields its type hides are left
 * out (credentials' beforeSave) : the dialog's own choices taken out, a host and port behind
 * their switch, what each sign-in keeps (a git or AWX token without a user, an smtp relay without
 * a login, an SSH key or password, an Entra ID secret or certificate), then where the secret is
 * kept (read from a store, written to one, or the app's database).
 *
 * Args:
 *   values (object): the dialog's values, the hidden fields already left out.
 *
 * Returns:
 *   object: the request body.
 */
function credentialSaved({
  secret_source,
  secret_action,
  login_from_store: _note,
  login_written_note: _written,
  secret_overwrite,
  entra_auth,
  ssh_auth,
  awx_auth,
  git_auth,
  smtp_auth,
  with_host,
  optional_host,
  optional_port,
  ...item
}) {
  // a user and password or an api one : its host and port behind the switch, none when off
  if (hasOptionalHost(item) && with_host !== undefined) {
    item.host = with_host ? String(optional_host ?? '').trim() : '';
    item.port = with_host && String(optional_port ?? '').trim() !== '' ? optional_port : null;
  }
  // a git one signing in with a token : no user kept
  if (item.credential_type === 'git' && git_auth !== 'password' && git_auth !== undefined) item.user = '';
  // an smtp relay : no login kept
  if (item.credential_type === 'smtp' && smtp_auth === 'none') {
    item.user = '';
    item.password = '';
  }
  // an AWX, AAP or Ascender one signing in with a token : no user kept
  if (AWX_CREDENTIAL_TYPES.includes(item.credential_type) && awx_auth !== 'password') item.user = '';
  // an SSH one logs in with its password or with a private key, never both : the other kept
  // empty (sshUsesKey)
  if (item.credential_type === 'ssh') {
    if (ssh_auth === 'key') delete item.password;
    else {
      delete item.client_key;
      delete item.key_passphrase;
    }
  }
  // an Entra ID one signing in with its secret : no certificate kept
  if (item.credential_type === 'entraid' && entra_auth !== 'certificate') {
    item.client_cert = '';
    item.client_key = null;
  }
  if (readFromStore({ ...item, secret_source, secret_action })) {
    if (item.credential_type !== 'tracing') delete item.user;
    delete item.password;
    return item;
  }
  // typed here, written to the store on Save : the server writes them, then keeps the
  // reference only (credential.controller.js writeTypedSecret)
  if (writesToStore({ ...item, secret_source, secret_action }))
    return { ...item, secret_write: true, secret_overwrite: !!secret_overwrite };
  return { ...item, secret_store: '', secret_ref: '' };
}

/**
 * Whether a credential being made writes its user and password, typed in the dialog, to a secret
 * store on Save (never a secret store's own login).
 *
 * Args:
 *   item (object): the credential being made.
 *
 * Returns:
 *   boolean: true when they are written to a store.
 */
function writesToStore(item) {
  return (
    item?.secret_source === 'store' &&
    item?.secret_action === 'write' &&
    !STORE_LOGIN_TYPES.includes(item?.credential_type)
  );
}

/**
 * The type of the secret store a credential being made reads from (vault, cyberark_ccp), from the
 * stores' list the dialog loaded.
 *
 * Args:
 *   item (object): the credential being made.
 *   lists (object): the dialog's dropdown lists, by parent (secretstores).
 *
 * Returns:
 *   string: the store's type ; '' when none is chosen yet.
 */
function storeTypeOf(item, lists) {
  const store = (lists?.secretstores || []).find((s) => s?.name && s.name === item?.secret_store);
  return store?.type || '';
}

/**
 * What a secret's reference is, for the store it is in : a Vault path, a CyberArk account, or
 * either while no store is chosen.
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *   type (string): the store's type ('' : none chosen).
 *   what (string): 'placeholder' or 'help'.
 *
 * Returns:
 *   string: the text.
 */
export function secretRefText(t, type, what) {
  const kind = type === 'vault' ? 'Vault' : type === 'cyberark_ccp' ? 'CyberArk' : '';
  if (what === 'placeholder') return t(`settings.credentials.secretRefPlaceholder${kind}`);
  return t(`settings.credentials.secretRefHelp${kind}`);
}

/**
 * Whether a field of a record's dialog shows for the record as it is now, by the field's own rules,
 * as the dialog decides it (AppAdminMulti showField) : a rule of its own (showWhen), else the
 * field it depends on (dependency, with its values or negated).
 *
 * Args:
 *   field (object): the field.
 *   item (object): the record being made.
 *
 * Returns:
 *   boolean: true when it shows.
 */
function fieldShownFor(field, item) {
  if (field.noInput) return false;
  if (field.showWhen) return !!field.showWhen(item);
  if (!field.dependency) return true;
  const value = item[field.dependency];
  if (Array.isArray(field.dependencyValues)) return field.dependencyValues.includes(value);
  return field.negateDependency ? !value : !!value;
}

// a new directory's values : on, the usual Active Directory port and attributes
const NEW_DIRECTORY = { enable: true, port: 389, username_attribute: 'sAMAccountName', groups_attribute: 'memberOf' };

/**
 * Settings > Access > LDAP : the directories, each opening its own page (ldap-directory.vue). The
 * list shows its name, servers, whether it is on and its lookup order ; New asks every field of a
 * directory, its page's tabs as steps.
 *
 * Args:
 *   t (function): the translation function.
 *   ldap (object): a directory's settings (fields, each in its tab).
 *
 * Returns:
 *   object: the list's settings (AppAdminMulti).
 */
function ldapDirectories(t, ldap) {
  // the columns : on or off (first, as every list's Enabled), the name, the description ; never sorted,
  // so the list is always in the lookup order
  const column = {
    // the default directory (named default) : "(default)" after its name (defaultNote)
    name: { sortable: false, render: (v) => esc(v ?? '') + defaultNote(t, v === LDAP_DEFAULT) },
    description: { sortable: false, filterable: true },
    // a ✓ as every list's Enabled, first as theirs
    enable: { sortable: false, label: t('settings.ldap.enabled'), type: 'checkbox' },
  };
  // the columns first, in their order ; the dialog's fields keep theirs within each step
  const COLUMNS = ['enable', 'name', 'description'];
  const columnOrder = (key) => (COLUMNS.includes(key) ? COLUMNS.indexOf(key) : COLUMNS.length);
  return {
    pageTitle: t('sidebar.ldap'),
    type: 'ldapdirectory',
    label: t('settings.ldap.directory'),
    titleKey: 'ldapDirectories',
    description: t('settings.ldap.directoriesDescription'),
    icon: 'address-book',
    selectable: false,
    steps: [
      { key: 'details', label: t('settings.common.tabDetails') },
      { key: 'credentials', label: t('settings.common.tabCredentials') },
      { key: 'users', label: t('settings.ldap.tabUsers') },
      { key: 'groups', label: t('settings.ldap.tabGroups') },
    ],
    openPage: (item) => `/settings/ldap/${item.id}`,
    actions: [
      { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
      { name: 'test', title: t('settings.common.testConnection'), icon: 'plug', color: 'test', dividerBefore: true },
      // on or off, as every list with an Enabled column (the default directory too : it is turned
      // off rather than deleted)
      ...enableActions(t('settings.common.enable'), t('settings.common.disable'), { field: 'enable' }),
      // its place in the lookup order : one up, one down
      ...moveActions('ldapdirectory', t('settings.ldap.moveUp'), t('settings.ldap.moveDown')),
      {
        // never the default directory : it is turned off instead
        name: 'delete',
        title: t('common.delete'),
        icon: 'trash',
        color: 'delete',
        enabledWhen: (r) => r.name !== LDAP_DEFAULT,
      },
    ],
    fields: [
      { key: 'id', hidden: true, noInput: true, noTable: true },
      ...[...ldap.fields]
        .sort((a, b) => columnOrder(a.key) - columnOrder(b.key))
        .map(({ tab, isToggle: _toggle, disabledWhen: _rule, ...f }) => ({
          ...f,
          step: tab,
          // a new directory has no name to keep : the default one exists already
          ...(column[f.key] || { noTable: true }),
          // a new one : on, the usual Active Directory port and attributes
          ...(NEW_DIRECTORY[f.key] !== undefined ? { initial: () => NEW_DIRECTORY[f.key] } : {}),
          // a new one binds with a credential (one from before credentials may have its own account)
          ...(f.key === 'credential' ? { required: true } : {}),
          // a new one is on (NEW_DIRECTORY) : no switch to ask it in New, it is turned off on its page
          ...(f.key === 'enable' ? { noInput: true } : {}),
        })),
    ],
  };
}

// ─── databases (Connections > Databases) ─────────────────────────────────────
// the databases forms query : their list, and each one's page (pages/admin/database.vue)
export const DATABASES_PATH = '/settings/databases';
// ─── registries (Connections > Registries) ───────────────────────────────────
// the container registries the EE images are pushed to : their list, and each one's page
// (pages/admin/registry.vue)
export const REGISTRIES_PATH = '/settings/registries';
// the trace collectors' list (Connections > Tracing), and each one's page (pages/admin/trace-collector.vue)
export const TRACING_PATH = '/settings/tracing';
// the RTE builders' list (Connections > Builders)
export const BUILDERS_PATH = '/settings/builders';

// the database types a credential of type database connects to, as its Database type dropdown
// lists them (credentials) and a database's column shows its credential's (databases)
export const DATABASE_TYPES = [
  { value: 'mysql', label: 'MySQL' },
  { value: 'mssql', label: 'MSSQL' },
  { value: 'postgres', label: 'PostgreSQL' },
  { value: 'oracle', label: 'Oracle' },
  { value: 'mongodb', label: 'MongoDB' },
];

/**
 * Whether a credential is one a database connects with : of type database, or one from before the
 * types with its database flag (as the server reads it, models/database.model.js).
 *
 * Args:
 *   credential (object): the credential, as the api lists it.
 *
 * Returns:
 *   boolean: true for a database credential.
 */
export function isDatabaseCredential(credential) {
  const type = String(credential?.credential_type || '').trim();
  return type ? type === 'database' : !!Number(credential?.is_database);
}

/**
 * Settings > Connections > Databases : the databases forms query (a field's dbConfig names one).
 * A database is its name, what it is and the credential of type database it connects with, chosen
 * as a runner chooses its credential (New credential beside it, of type database) ; its database
 * type, database, host and port are its credential's, shown as columns and never written here.
 * No login and no password on a database : they are its credential's.
 *
 * Args:
 *   t (function): the translation function.
 *
 * Returns:
 *   object: the list's settings (AppAdminMulti), the page's fields too (AppAdminSingle).
 */
/**
 * The RTE builders' list (Connections > Builders) : runners of type builder (the image
 * ansibleforms-rte-builder), each online or not, its version and what it builds. New is a dialog in
 * steps, as a runner's : the builder, then the credential it signs in with (an RTE token) ; one that
 * asked to join instead waits in the notice above the list.
 *
 * Args:
 *   t (function): the translation function.
 *
 * Returns:
 *   object: the list's settings.
 */
function builderSettings(t) {
  return {
    pageTitle: t('sidebar.builders'),
    type: 'runner',
    listQuery: '?type=builder',
    label: t('settings.builders.label'),
    properNoun: true,
    description: t('settings.builders.description'),
    icon: 'hammer',
    selectable: false,
    openPage: (item) => `${BUILDERS_PATH}/${item.id}`,
    // the dialog in steps, as a runner's : what it is, then the credential it signs in with
    steps: [
      { key: 'builder', label: t('settings.builders.stepBuilder') },
      { key: 'credentials', label: t('settings.runners.stepAuth') },
    ],
    // a builder : a runner of its own type that dials the controller
    beforeSave: (item) => ({ ...item, type: 'builder', rte_mode: 'outbound', enabled: 1 }),
    rowFilter: (item) => !Number(item?.pending),
    actions: [
      { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
      { name: 'test', title: t('settings.common.testConnection'), icon: 'plug', color: 'test', dividerBefore: true },
      ...enableActions(t('settings.runners.enable'), t('settings.runners.disable')),
      {
        // the credential it signs in with : its page's Credentials tab, as a runner's
        name: 'change_credentials',
        title: t('settings.repositories.changeCredentials'),
        icon: 'key',
        color: 'change',
        dividerBefore: true,
        to: (r) => `${BUILDERS_PATH}/${r.id}/credentials`,
      },
      { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete' },
    ],
    fields: [
      { key: 'id', label: t('settings.fields.id'), noInput: true, hidden: true, icon: 'key' },
      // taking builds or not : turned on or off from the row menu and its page
      { key: 'enabled', label: t('settings.runners.enabled'), type: 'checkbox', noInput: true },
      {
        key: 'name',
        icon: 'heading',
        label: t('settings.fields.name'),
        required: true,
        help: t('settings.builders.nameHelp'),
        step: 'builder',
      },
      {
        key: 'description',
        icon: 'info-circle',
        label: t('settings.fields.description'),
        step: 'builder',
      },
      {
        // the RTE token it signs in with : a credential of Connections > Credentials, made here if none
        key: 'credential',
        step: 'credentials',
        icon: 'key',
        label: t('settings.runners.credential'),
        help: t('settings.builders.credentialHelp'),
        type: 'select',
        parent: 'credentials',
        values: 'credential',
        valueKey: 'name',
        labelKey: 'name',
        required: true,
        choicesWhen: (c) => !c?.name || c.credential_type === 'rte',
        createWith: 'credentials',
        createLabel: t('settings.repositories.newCredential'),
        createDefaults: () => ({ credential_type: 'rte' }),
        hidden: true,
        noTable: true,
      },
    ],
  };
}

function databaseSettings(t) {
  return {
    // the page title is the menu entry's label (AppSidebar), so the two always match
    pageTitle: t('sidebar.databases'),
    type: 'database',
    label: t('settings.databases.label'),
    titleKey: 'databases',
    labelPlural: t('sidebar.databases'),
    description: t('settings.databases.description'),
    icon: 'database',
    selectable: false,
    // the list's Type right after the name, before the description ; the dialog and the page keep
    // the fields' order
    columnOrder: ['name', 'db_type', 'description'],
    // a database has its own page (pages/admin/database.vue) : its row and Edit open it, New the
    // dialog
    openPage: (item) => `${DATABASES_PATH}/${item.id}`,
    // the dialog in steps, as a runner's : what the database is, then the credential it connects
    // with (its credential's step, named as the runners' own)
    steps: [
      { key: 'database', label: t('settings.databases.label') },
      { key: 'credentials', label: t('settings.runners.stepAuth') },
    ],
    // what the api adds from its credential and its forms is never sent
    beforeSave: ({ db_type: _t, db_name: _n, host: _h, port: _p, secure: _s, used_by_count: _u, ...item }) => item,
    // in the row menu, as the runners' : editing, the test, then Delete last, each apart
    actions: [
      { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
      {
        name: 'test',
        title: t('settings.common.testConnection'),
        icon: 'plug',
        color: 'test',
        dividerBefore: true,
      },
      // on or off, as every list with an Enabled column (its page's switch too)
      ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
      { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete', dividerBefore: true },
    ],
    fields: [
      {
        key: 'id',
        label: t('settings.fields.id'),
        sortable: false,
        required: false,
        noInput: true,
        hidden: true,
        icon: 'key',
      },
      // on or off : first, as the runners' Enabled ; a new one is on
      enabledColumn(t),
      {
        // the name a field's dbConfig gives
        key: 'name',
        tab: 'details',
        line: 0,
        label: t('settings.fields.name'),
        help: t('settings.databases.nameHelp'),
        sortable: true,
        required: true,
        icon: 'heading',
        isKey: true,
      },
      {
        key: 'description',
        tab: 'details',
        line: 1,
        label: t('settings.fields.description'),
        sortable: true,
        required: false,
        icon: 'info-circle',
      },
      {
        // what it connects with : a credential of Connections > Credentials of type database (its
        // database type, server, database and login), or a New one of that type
        key: 'credential',
        tab: 'credential',
        step: 'credentials',
        line: 0,
        icon: 'key',
        label: t('settings.databases.credential'),
        help: t('settings.databases.credentialHelp'),
        type: 'select',
        // the list's dialog (AppAdminMulti) : the credentials, those of type database offered
        parent: 'credentials',
        values: 'credential',
        valueKey: 'name',
        labelKey: 'name',
        required: true,
        choicesWhen: (c) => !c?.name || isDatabaseCredential(c),
        // its page's dropdown (AppAdminSingle) : the same ones
        valuesFrom: { url: '/api/v2/credential/', filter: isDatabaseCredential },
        createWith: 'credentials',
        createLabel: t('settings.repositories.newCredential'),
        createDefaults: { credential_type: 'database' },
        // no column : the page shows it
        noTable: true,
      },
      {
        // its credential's database type : MySQL, PostgreSQL ...
        key: 'db_type',
        label: t('settings.credentials.databaseType'),
        // in the list just Type, the list being the databases'
        columnLabel: t('settings.databases.typeColumn'),
        noInput: true,
        sortable: true,
        render: (v) => esc(DATABASE_TYPES.find((d) => d.value === v)?.label || v || ''),
      },
      {
        // the database its credential opens
        key: 'db_name',
        label: t('settings.credentials.database'),
        noInput: true,
        sortable: true,
        render: (v) => esc(v || ''),
      },
      {
        // where its credential connects : its host, and its port when it has one ; in the column
        // picker only
        key: 'host',
        label: t('settings.fields.host'),
        noInput: true,
        hidden: true,
        sortable: true,
        render: (v, r) => esc(v ? (r?.port ? `${v}:${r.port}` : v) : ''),
      },
      {
        // how many forms name it, or its credential, in a field's dbConfig (the server counts them,
        // as its Used by tab lists them) : in the column picker
        key: 'used_by_count',
        label: t('settings.linked.usedBy'),
        noInput: true,
        hidden: true,
        align: 'end',
        // none : an en dash, as the other empty cells
        render: (v) => (v ? String(v) : '–'),
      },
    ],
  };
}

/**
 * Whether a credential is one a registry signs in with : of type registry.
 *
 * Args:
 *   credential (object): the credential, as the api lists it.
 *
 * Returns:
 *   boolean: true for a registry credential.
 */
export function isRegistryCredential(credential) {
  return String(credential?.credential_type || '').trim() === 'registry';
}

/**
 * Settings > Connections > Registries : the container registries an execution environment is pushed
 * to (its registry: name) and a job pulls it from. A registry is its name, what it is, its address
 * (a host, with its port and path if any : registry.example.com, ghcr.io/myorg), whether its
 * certificate is checked, and the credential of type registry it signs in with, chosen as a
 * database chooses its credential (Add credential beside it, of type registry). A public registry
 * needs no credential : the credential is optional. No login on a registry itself : it is its
 * credential's.
 *
 * Args:
 *   t (function): the translation function.
 *
 * Returns:
 *   object: the list's settings (AppAdminMulti), the page's fields too (AppAdminSingle).
 */
function registrySettings(t) {
  return {
    // the page title is the menu entry's label (AppSidebar), so the two always match
    pageTitle: t('sidebar.registries'),
    type: 'registry',
    label: t('settings.registries.label'),
    titleKey: 'registries',
    labelPlural: t('sidebar.registries'),
    description: t('settings.registries.description'),
    icon: 'warehouse',
    selectable: false,
    // the list's Address right after the name, before the description ; the dialog and the page
    // keep the fields' order
    columnOrder: ['name', 'url', 'description'],
    // a registry has its own page (pages/admin/registry.vue) : its row and Edit open it, New the
    // dialog
    openPage: (item) => `${REGISTRIES_PATH}/${item.id}`,
    // the dialog in steps, as a database's : what the registry is, where it is (its address, its
    // certificate), then the credential it signs in with (the steps named as the runners' own)
    steps: [
      { key: 'registry', label: t('settings.registries.label') },
      { key: 'connection', label: t('settings.runners.stepConnection') },
      { key: 'credentials', label: t('settings.runners.stepAuth') },
    ],
    // what the api adds from the execution environments naming it is never sent
    beforeSave: ({ used_by: _b, used_by_count: _u, ...item }) => item,
    // in the row menu, as the databases' : editing, the test, then Delete last, each apart
    actions: [
      { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
      {
        name: 'test',
        title: t('settings.common.testConnection'),
        icon: 'plug',
        color: 'test',
        dividerBefore: true,
      },
      // on or off, as every list with an Enabled column (its page's switch too)
      ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
      { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete', dividerBefore: true },
    ],
    fields: [
      {
        key: 'id',
        label: t('settings.fields.id'),
        sortable: false,
        required: false,
        noInput: true,
        hidden: true,
        icon: 'key',
      },
      // on or off : first, as the runners' Enabled ; a new one is on
      enabledColumn(t),
      {
        // the name an execution environment's registry: gives
        key: 'name',
        tab: 'details',
        step: 'registry',
        line: 0,
        label: t('settings.fields.name'),
        help: t('settings.registries.nameHelp'),
        sortable: true,
        required: true,
        icon: 'heading',
        isKey: true,
      },
      {
        key: 'description',
        tab: 'details',
        step: 'registry',
        line: 1,
        label: t('settings.fields.description'),
        sortable: true,
        required: false,
        icon: 'info-circle',
      },
      {
        // where it is : a host, with its port and path if any (the server strips a scheme)
        key: 'url',
        tab: 'details',
        step: 'connection',
        line: 2,
        label: t('settings.registries.url'),
        help: t('settings.registries.urlHelp'),
        placeholder: 'registry.example.com',
        sortable: true,
        required: true,
        icon: 'globe',
        render: (v) => esc(v || ''),
      },
      {
        // its certificate checked (on by default) ; off for a self-signed one
        key: 'tls_verify',
        tab: 'details',
        step: 'connection',
        line: 3,
        label: t('settings.registries.tlsCheck'),
        help: t('settings.registries.tlsCheckHelp'),
        type: 'checkbox',
        // on its record : its title above, On or Off beside the switch, as a record's Enabled
        isToggle: true,
        initial: (item) => item.tls_verify ?? true,
        noTable: true,
        hidden: true,
        required: false,
      },
      {
        // what it signs in with : a credential of Connections > Credentials of type registry (a
        // user and its password or token), a New one of that type, or none for a public registry
        key: 'credential',
        tab: 'credential',
        step: 'credentials',
        line: 0,
        icon: 'key',
        label: t('settings.registries.credential'),
        help: t('settings.registries.credentialHelp'),
        type: 'select',
        // the list's dialog (AppAdminMulti) : the credentials, those of type registry offered
        parent: 'credentials',
        values: 'credential',
        valueKey: 'name',
        labelKey: 'name',
        required: false,
        choicesWhen: (c) => !c?.name || isRegistryCredential(c),
        // its page's dropdown (AppAdminSingle) : the same ones, an empty choice first (none)
        valuesFrom: { url: '/api/v2/credential/', filter: isRegistryCredential },
        createWith: 'credentials',
        createLabel: t('settings.repositories.newCredential'),
        createDefaults: { credential_type: 'registry' },
        // a column : which login it pushes and pulls with, none for a public registry
        sortable: true,
        // not a column of the list : on the registry's Credentials tab
        noTable: true,
      },
      {
        // how many execution environments name it (the server counts them, as its Used by tab lists
        // them) : in the column picker
        key: 'used_by_count',
        label: t('settings.linked.usedBy'),
        noInput: true,
        hidden: true,
        align: 'end',
        // none : an en dash, as the other empty cells
        render: (v) => (v ? String(v) : '–'),
      },
    ],
  };
}

/**
 * Settings > Connections > Tracing : the collectors each job's OpenTelemetry trace is sent to. The one
 * of the environment (OTEL_EXPORTER_OTLP_ENDPOINT) is listed with them, read only (managed). No token
 * on a collector itself : it is its credential's.
 *
 * Args:
 *   t (function): the translation function.
 *
 * Returns:
 *   object: the list's settings (AppAdminMulti), the page's fields too (AppAdminSingle).
 */
function tracingSettings(t) {
  return {
    // the page title is the menu entry's label (AppSidebar), so the two always match
    pageTitle: t('sidebar.tracing'),
    type: 'tracecollector',
    label: t('settings.tracing.label'),
    titleKey: 'traceCollectors',
    labelPlural: t('settings.tracing.labelPlural'),
    description: t('settings.tracing.description'),
    icon: 'bars-staggered',
    selectable: false,
    // the list's address right after the name ; the dialog and the page keep the fields' order
    columnOrder: ['name', 'url', 'description'],
    openPage: (item) => `${TRACING_PATH}/${item.id}`,
    // the dialog in steps : what it is, where it is and what it gets, then its credential
    steps: [
      { key: 'collector', label: t('settings.tracing.label') },
      { key: 'connection', label: t('settings.runners.stepConnection') },
      { key: 'credentials', label: t('settings.runners.stepAuth') },
    ],
    actions: [
      { name: 'edit', title: t('common.edit'), icon: 'pencil', color: 'edit' },
      {
        name: 'test',
        title: t('settings.common.testConnection'),
        icon: 'plug',
        color: 'test',
        dividerBefore: true,
      },
      ...enableActions(t('settings.common.enable'), t('settings.common.disable')),
      { name: 'delete', title: t('common.delete'), icon: 'trash', color: 'delete', dividerBefore: true },
    ],
    fields: [
      { key: 'id', hidden: true, noInput: true, noTable: true },
      enabledColumn(t),
      {
        key: 'name',
        tab: 'details',
        step: 'collector',
        line: 0,
        label: t('settings.fields.name'),
        required: true,
        icon: 'heading',
        isKey: true,
      },
      {
        key: 'description',
        tab: 'details',
        step: 'collector',
        line: 1,
        label: t('settings.fields.description'),
        required: false,
        icon: 'info-circle',
      },
      {
        key: 'url',
        tab: 'details',
        step: 'connection',
        line: 2,
        label: t('settings.tracing.url'),
        help: t('settings.tracing.urlHelp'),
        placeholder: 'http://collector:4318',
        required: true,
        icon: 'globe',
        render: (v) => esc(v || ''),
      },
      {
        // the name its traces are listed under
        key: 'service_name',
        tab: 'details',
        step: 'connection',
        line: 3,
        label: t('settings.tracing.serviceName'),
        help: t('settings.tracing.serviceNameHelp'),
        placeholder: 'ansibleforms',
        required: false,
        icon: 'tag',
        hidden: true,
      },
      {
        // the share of the jobs it gets
        key: 'sample_percent',
        tab: 'details',
        step: 'connection',
        line: 4,
        type: 'number',
        label: t('settings.tracing.percent'),
        help: t('settings.tracing.percentHelp'),
        initial: (r) => r?.sample_percent ?? 100,
        required: false,
        icon: 'percent',
        align: 'end',
        hideBelow: 900,
      },
      {
        // the credential of type tracing its token comes from, a New one of that type, or none
        key: 'credential',
        tab: 'credential',
        step: 'credentials',
        line: 0,
        icon: 'key',
        label: t('settings.tracing.credential'),
        help: t('settings.tracing.credentialHelp'),
        type: 'select',
        parent: 'credentials',
        values: 'credential',
        valueKey: 'name',
        labelKey: 'name',
        required: false,
        choicesWhen: (c) => !c?.name || c.credential_type === 'tracing',
        valuesFrom: { url: '/api/v2/credential/', filter: (c) => c.credential_type === 'tracing' },
        createWith: 'credentials',
        createLabel: t('settings.repositories.newCredential'),
        createDefaults: { credential_type: 'tracing' },
        noTable: true,
      },
    ],
  };
}
