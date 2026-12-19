// Where notifications go (Settings > Connections > Notifications) : a channel of one type -
//   mail      an SMTP server : approval requests and job notifications by mail. Several can be
//             kept, one is active : the one the app sends its mail with. Its server, port, TLS and
//             login are an smtp credential of Connections > Credentials (the user and password
//             left empty for a relay) ; without a credential, its own server, port and TLS, and no
//             login (a relay too). Its own are also used while its credential has no server. Or
//             Microsoft 365 with OAuth2 : an entraid credential (an app registration, its secret
//             or its certificate), sending through Microsoft Graph or through SMTP with a token
//             (send_through, lib/microsoftMail.js)
//   slack     an incoming webhook of a Slack channel, or a Slack app (delivery app) : its bot posts
//             in a channel (chat_id) with Approve and Reject buttons that vote from Slack, heard
//             over its Socket Mode connection (lib/slackSocket.js)
//   teams     a Microsoft Teams webhook (a Workflows webhook, or an incoming webhook)
//   telegram  a bot posting in a chat : its token the password of an api credential
//   webhook   any HTTP endpoint : a JSON body from a template, an optional bearer token (the
//             password of an api credential)
// A form names channels in its notifications and its approval (channels: [...]) ; how each type
// sends is lib/notifiers.js. A webhook address of Slack or Teams is a secret : stored encrypted,
// never handed back by the API (masked, as a password is).
import CrudModel from './crud.model.js';
import { SECRET_MASK } from '../lib/secretMask.js';
import Credential from './credential.model.v2.js';
import Errors from '../lib/errors.js';
import mysql from './db.model.js';
import logger from '../lib/logger.js';
import { SEND_THROUGH, OFFICE365_SMTP } from '../lib/microsoftMail.js';

// the types a channel can be, in the order the wizard offers them
export const CHANNEL_TYPES = ['mail', 'slack', 'teams', 'telegram', 'webhook'];
// the methods a webhook channel sends with
export const WEBHOOK_METHODS = ['POST', 'PUT'];
// what a secret looks like when the API hands a channel back (crud.model takes it back as
// "unchanged" on an update)
// the mask a secret is shown as, for whoever imported it from here (lib/secretMask.js)
export { SECRET_MASK };
// the body a webhook channel sends when it has no template of its own : every placeholder
export const DEFAULT_PAYLOAD = `{
  "title": "{{title}}",
  "text": "{{text}}",
  "status": "{{status}}",
  "event": "{{event}}",
  "job": { "id": "{{jobId}}", "form": "{{form}}", "user": "{{user}}" },
  "link": "{{link}}"
}`;
// the placeholders a webhook's template may use ; approveLink and rejectLink an approval's only
// (lib/approvalLinks.js), empty for every other notification
export const PAYLOAD_PLACEHOLDERS = ['title', 'text', 'status', 'statusMessage', 'event', 'jobId', 'form', 'user', 'link', 'approveLink', 'rejectLink'];

/**
 * A webhook's body : its template with each {{placeholder}} filled in. A placeholder that is a
 * whole JSON string ("{{text}}") becomes that value as JSON (a string, or null) ; inside a longer
 * string, its text escaped for JSON. An unknown placeholder is left as written.
 *
 * Args:
 *   template (string): the JSON template ; empty : DEFAULT_PAYLOAD.
 *   values (object): the placeholders' values.
 *
 * Returns:
 *   string: the body.
 */
export function renderPayload(template, values) {
  const text = String(template || '').trim() || DEFAULT_PAYLOAD;
  const known = (name) => PAYLOAD_PLACEHOLDERS.includes(name);
  const asJson = (v) => JSON.stringify(v === undefined || v === null ? '' : String(v));
  // first the placeholders that are a whole string, quotes included
  const whole = text.replace(/"\{\{\s*(\w+)\s*\}\}"/g, (all, name) => (known(name) ? asJson(values[name]) : all));
  // then those inside a longer string
  return whole.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name) => (known(name) ? asJson(values[name]).slice(1, -1) : all));
}

/**
 * Whether a text is an http(s) address.
 *
 * Args:
 *   value (string): the text.
 *
 * Returns:
 *   boolean: true for an http or https url.
 */
function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

// how a Slack channel posts : an incoming webhook (the default), or a Slack app
export const SLACK_DELIVERIES = ['webhook', 'app'];

/**
 * How a Slack channel being saved posts : the value sent, else the stored one, else webhook ;
 * written back lower case.
 *
 * Args:
 *   data (object): the fields being saved (its delivery set to the value checked).
 *   merged (object): the channel as stored, with the fields being saved over it.
 *
 * Returns:
 *   string: webhook or app.
 *
 * Raises:
 *   BadRequestError: the value is neither.
 */
function slackDelivery(data, merged) {
  const raw = merged.delivery === undefined || merged.delivery === null || merged.delivery === '' ? 'webhook' : String(merged.delivery).toLowerCase();
  if (!SLACK_DELIVERIES.includes(raw)) {
    throw new Errors.BadRequestError(`A Slack channel posts through ${SLACK_DELIVERIES.join(' or ')}: '${merged.delivery}' is not one`);
  }
  if (data.delivery !== undefined) data.delivery = raw;
  return raw;
}

/**
 * Whether a channel is a Slack app (a Slack channel with delivery app) : it posts with its bot
 * token and hears its buttons over Socket Mode.
 *
 * Args:
 *   channel (object): the channel, as stored.
 *
 * Returns:
 *   boolean: true for a Slack app channel.
 */
export function isSlackApp(channel) {
  return channel?.type === 'slack' && String(channel.delivery || 'webhook').toLowerCase() === 'app';
}

class NotificationChannel extends CrudModel {
  static modelName = 'notificationchannel';

  /**
   * Checks a credential a channel names : it exists and is of a type it takes. Empty means
   * none.
   *
   * Args:
   *   data (object): the fields being saved.
   *   key (string): credential or token_credential.
   *   type (string|string[]): the credential type(s) it takes (smtp or entraid for mail, api).
   *   what (string): the channel's type, for the message.
   *
   * Raises:
   *   BadRequestError: the credential does not exist, or is of another type.
   */
  static async assertCredential(data, key, type, what) {
    if (data[key] === undefined) return;
    if (data[key] === '' || data[key] === null) {
      data[key] = null;
      return;
    }
    const types = Array.isArray(type) ? type : [type];
    const cred = await CrudModel.findByName('credential', data[key]);
    if (!cred) throw new Errors.BadRequestError(`No credential named '${data[key]}'`);
    if (!types.includes(cred.credential_type)) {
      throw new Errors.BadRequestError(`A ${what} channel needs an ${types.join(' or an ')} credential: '${data[key]}' is not one`);
    }
  }

  /**
   * The type of the credential a channel names : smtp, entraid... ; null without one, or for one
   * that does not exist.
   *
   * Args:
   *   name (string): the credential's name.
   *
   * Returns:
   *   Promise<string|null>: its credential_type.
   */
  static async credentialType(name) {
    if (!name) return null;
    const cred = await CrudModel.findByName('credential', name);
    return cred?.credential_type || null;
  }

  /**
   * Checks the fields of a channel being saved, by its type, and fills the ones left empty
   * with their default. Its type is set when it is made and stays.
   *
   * Args:
   *   data (object): the fields being saved.
   *   existing (object): the channel as stored, on an update ; null on a create.
   *   opts (object): { fromSeed:true } for the declarative config seed, which writes what it
   *     declares as it is.
   *
   * Raises:
   *   BadRequestError: a field is not valid, or one its type needs is missing.
   */
  static async normalise(data, existing = null, opts = {}) {
    if (existing && data.type !== undefined && data.type !== existing.type) {
      throw new Errors.BadRequestError(`A channel's type stays what it was made as: '${existing.name}' is ${existing.type}`);
    }
    const type = existing ? existing.type : data.type || 'mail';
    if (!CHANNEL_TYPES.includes(type)) {
      throw new Errors.BadRequestError(`A channel's type is one of ${CHANNEL_TYPES.join(', ')}: '${type}' is not`);
    }
    if (!existing) data.type = type;
    // the secret shown masked and sent back : unchanged (crud.model skips it)
    const merged = { ...(existing || {}), ...data };
    const missing = (key) => {
      const value = merged[key];
      // the mask sent back : there is one only when one is stored
      if (CrudModel.isSecretMask(value)) return !existing?.[key];
      return !String(value ?? '').trim();
    };
    if (data.port !== undefined && data.port !== '' && data.port !== null) {
      const port = Number(data.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Errors.BadRequestError(`A channel's port is a number from 1 to 65535: '${data.port}' is not`);
      }
      data.port = port;
    } else if (data.port === '') {
      data.port = null;
    }
    if (type === 'mail') {
      // step 1 : its credential, when it names one (none : a relay, its own server without a
      // login) : an smtp one, or an entraid one (Microsoft 365)
      await this.assertCredential(data, 'credential', ['smtp', 'entraid'], 'mail');
      const credentialName = data.credential === undefined ? merged.credential : data.credential;
      if ((await this.credentialType(credentialName)) === 'entraid') {
        // step 2 (Microsoft 365) : through Graph (the default) or SMTP with OAuth2, as the
        // mailbox it names
        if (data.send_through !== undefined && data.send_through !== null && data.send_through !== '') {
          data.send_through = String(data.send_through).toLowerCase();
          if (!SEND_THROUGH.includes(data.send_through)) {
            throw new Errors.BadRequestError(`A mail channel sends through ${SEND_THROUGH.join(' or ')}: '${data.send_through}' is not one`);
          }
        } else if (data.send_through !== undefined || !merged.send_through) {
          data.send_through = 'graph';
        }
        if (missing('from_address')) {
          throw new Errors.BadRequestError('A mail channel sending through Microsoft 365 needs its sender address: the mailbox it sends as');
        }
        // step 3 (Microsoft 365) : it only ever sends to Microsoft (Graph, or smtp.office365.com
        // for SMTP) : a server, port or TLS of its own, left from when it was a relay or declared
        // with it, is emptied, so its token is never handed to another server. The seed too.
        if (!missing('server') || !missing('port') || Number(merged.secure)) {
          Object.assign(data, { server: null, port: null, secure: 0 });
        }
      } else {
        // step 2 : where it sends : its credential's server, else its own
        const credentialServer = await this.credentialServer(credentialName);
        if (missing('server') && !credentialServer) {
          throw new Errors.BadRequestError('A mail channel needs its mail server: an smtp credential with its server (host), or its own server');
        }
        // step 3 : a credential with its server is where it sends : the channel's own, typed before
        // one was chosen, is emptied, never left to be moved into a credential at the next start
        // (schema.model.js moveMailServersToCredentials). The seed writes what it declares.
        if (credentialServer && !opts.fromSeed && String(merged.server ?? '').trim()) {
          Object.assign(data, { server: null, port: null, secure: 0 });
        }
        // step 4 : an smtp credential, or none, sends through its server : no choice kept
        if (data.send_through !== undefined || (data.credential !== undefined && existing?.send_through)) data.send_through = null;
      }
    } else if (data.is_active) {
      // only mail has an active one
      data.is_active = 0;
    }
    // a Slack channel posts through an incoming webhook (the default) or as a Slack app : its bot
    // posts in the channel with Approve and Reject buttons, the clicks coming back over its
    // Socket Mode connection (lib/slackSocket.js)
    const delivery = type === 'slack' ? slackDelivery(data, merged) : null;
    if (type === 'slack' && delivery === 'app') {
      if (missing('chat_id')) throw new Errors.BadRequestError("A Slack app channel needs the ID of the Slack channel it posts in");
      if (missing('token_credential')) throw new Errors.BadRequestError('A Slack app channel needs the credential of its bot token');
      if (missing('app_token_credential')) throw new Errors.BadRequestError('A Slack app channel needs the credential of its app-level token');
      await this.assertCredential(data, 'token_credential', 'api', 'Slack app');
      await this.assertCredential(data, 'app_token_credential', 'api', 'Slack app');
    } else if (type === 'slack' || type === 'teams') {
      if (missing('webhook_url')) throw new Errors.BadRequestError(`A ${type} channel needs its webhook address`);
      if (data.webhook_url !== undefined && !CrudModel.isSecretMask(data.webhook_url) && !isHttpUrl(data.webhook_url)) {
        throw new Errors.BadRequestError(`A ${type} channel's webhook address is an http(s) url`);
      }
    }
    if (type === 'telegram') {
      if (missing('token_credential')) throw new Errors.BadRequestError('A telegram channel needs the credential of its bot token');
      if (missing('chat_id')) throw new Errors.BadRequestError('A telegram channel needs its chat id');
      if (data.api_url && !isHttpUrl(data.api_url)) throw new Errors.BadRequestError("A telegram channel's Bot API address is an http(s) url");
    }
    if (type === 'telegram' || type === 'webhook') {
      await this.assertCredential(data, 'token_credential', 'api', type);
    }
    if (type === 'webhook') {
      if (missing('url')) throw new Errors.BadRequestError('A webhook channel needs its url');
      if (data.url !== undefined && !isHttpUrl(data.url)) throw new Errors.BadRequestError("A webhook channel's url is an http(s) url");
      if (data.method !== undefined && data.method !== null && data.method !== '') {
        data.method = String(data.method).toUpperCase();
        if (!WEBHOOK_METHODS.includes(data.method)) {
          throw new Errors.BadRequestError(`A webhook channel's method is one of ${WEBHOOK_METHODS.join(', ')}: '${data.method}' is not`);
        }
      }
      if (data.headers !== undefined && String(data.headers ?? '').trim()) {
        let headers;
        try {
          headers = JSON.parse(data.headers);
        } catch {
          throw new Errors.BadRequestError("A webhook channel's headers are a JSON object: they do not read as JSON");
        }
        if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
          throw new Errors.BadRequestError("A webhook channel's headers are a JSON object, of names and values");
        }
      }
      if (data.payload !== undefined && String(data.payload ?? '').trim()) {
        // read with every placeholder filled : the template must give JSON
        const sample = Object.fromEntries(PAYLOAD_PLACEHOLDERS.map((name) => [name, 'x']));
        try {
          JSON.parse(renderPayload(data.payload, sample));
        } catch (e) {
          throw new Errors.BadRequestError(`A webhook channel's payload is a JSON template: ${e.message}`);
        }
      }
    }
    // the defaults, written so the table and the API say what is used
    if (!existing) {
      if (data.enabled === undefined) data.enabled = 1;
      if (type === 'slack' && !data.delivery) data.delivery = 'webhook';
      if (type === 'webhook') {
        data.method = data.method || 'POST';
        if (data.verify_tls === undefined) data.verify_tls = 1;
      }
    } else if (type === 'webhook' && data.method === '') {
      data.method = 'POST';
    }
  }

  /**
   * Makes a mail channel the only active one : the others stop being it.
   *
   * Args:
   *   id (number): the channel now active.
   */
  static async clearOtherActive(id) {
    await mysql.do("UPDATE AnsibleForms.`notification_channels` SET is_active = 0 WHERE id <> ? AND type = 'mail'", [id]);
    this.changed(this.modelName);
  }

  // opts carries { fromSeed:true } for the declarative config seed only
  static async create(data, opts = {}) {
    await this.normalise(data, null, opts);
    // the first mail channel is the active one : mail needs one, nobody should have to tick it ;
    // one a repository's file makes says itself whether it is (lib/repoObjects)
    if (!opts.fromRepo && data.type === 'mail' && !data.is_active && !(await this.findActive({ enabledOnly: false }))) data.is_active = 1;
    const id = await super.create(this.modelName, data, opts);
    if (data.is_active && id) await this.clearOtherActive(id);
    return id;
  }

  static async update(data, id, opts = {}) {
    const existing = await this.findById(id);
    if (!existing) throw new Errors.NotFoundError(`No notification channel with id ${id}`);
    await this.normalise(data, existing, opts);
    const res = await super.update(this.modelName, data, id, opts);
    if (data.is_active && existing.type === 'mail') await this.clearOtherActive(id);
    return res;
  }

  static async delete(id, opts = {}) {
    return super.delete(this.modelName, id, opts);
  }

  static async findAll() {
    return super.findAll(this.modelName);
  }

  static async findById(id) {
    return super.findById(this.modelName, id);
  }

  static async findByName(name) {
    return super.findByName(this.modelName, name);
  }

  /**
   * The active mail channel : the one the app sends its mail with. Turned off, there is none.
   *
   * Args:
   *   options (object): { enabledOnly : false also counts an active one turned off }.
   *
   * Returns:
   *   Promise<object|null>: the channel, or null.
   */
  static async findActive({ enabledOnly = true } = {}) {
    const all = await this.findAll();
    return (all || []).find((s) => s.type === 'mail' && s.is_active && (!enabledOnly || s.enabled)) || null;
  }

  /**
   * A channel as the API hands it out : its secret masked.
   *
   * Args:
   *   channel (object): the channel, as stored (decrypted).
   *
   * Returns:
   *   object: a copy, the webhook address masked.
   */
  static masked(channel) {
    if (!channel) return channel;
    return { ...channel, webhook_url: channel.webhook_url ? SECRET_MASK : '' };
  }

  /**
   * Whether an smtp credential signs in to its server : it has a user, or reads its login from a
   * secret store. One without either (a relay's server only, as the upgrade moves it into one)
   * sends without a login. Nothing is read from the secret store : the health page asks.
   *
   * Args:
   *   name (string): the credential's name.
   *
   * Returns:
   *   Promise<boolean>: true when it signs in ; false without a credential, or for one not found.
   */
  static async credentialLogsIn(name) {
    if (!name) return false;
    const cred = await CrudModel.findByName('credential', name);
    return !!(cred && (String(cred.user ?? '').trim() || cred.secret_store));
  }

  /**
   * The server an smtp credential names : its host, port and TLS. None without a credential, or
   * for one without a host (one from before credentials held the server).
   *
   * Args:
   *   name (string): the credential's name.
   *
   * Returns:
   *   Promise<object|null>: { server, port, secure }, or null.
   */
  static async credentialServer(name) {
    if (!name) return null;
    const cred = await CrudModel.findByName('credential', name);
    if (!cred?.host || !String(cred.host).trim()) return null;
    return { server: String(cred.host).trim(), port: cred.port || null, secure: cred.secure ? 1 : 0 };
  }

  /**
   * Mail channels as the API hands them out : the server they send through, their credential's
   * (server, port and secure as before, so a reader of the API sees where the mail goes).
   *
   * Args:
   *   channels (object[]): the channels, as stored.
   *
   * Returns:
   *   Promise<object[]>: copies, a mail channel's server, port and secure those it uses.
   */
  static async withServer(channels) {
    return Promise.all(
      (channels || []).map(async (c) => {
        if (!c || c.type !== 'mail') return c;
        const server = await this.credentialServer(c.credential).catch(() => null);
        return server ? { ...c, ...server } : c;
      }),
    );
  }

  /**
   * A mail channel as the mail sender takes it (Settings.maildo) : the server, port and TLS of
   * its credential (its own, from before, while the credential has none), and the credential's
   * user and password (read from a secret store when the credential names one ; none for a
   * relay). With an entraid credential : Microsoft 365 (toMicrosoftMailConfig).
   *
   * Args:
   *   server (object): the mail channel.
   *
   * Returns:
   *   Promise<object>: mail_server, mail_port, mail_secure, mail_username, mail_password and
   *     mail_from ; for Microsoft 365 mail_provider and entra too.
   *
   * Raises:
   *   Error: the credential it names does not exist.
   */
  static async toMailConfig(server) {
    if ((await this.credentialType(server.credential)) === 'entraid') return this.toMicrosoftMailConfig(server);
    const own = (await this.credentialServer(server.credential)) || server;
    const config = {
      mail_server: own.server,
      mail_port: own.port,
      mail_secure: own.secure ? 1 : 0,
      mail_username: '',
      mail_password: '',
      mail_from: server.from_address,
    };
    if (server.credential) {
      const cred = await this.resolveCredential(server.credential);
      if (!cred) {
        logger.error(`Mail channel '${server.name}' uses the credential '${server.credential}', which is not found`);
        throw new Error(`Mail channel '${server.name}' uses the credential '${server.credential}', which is not found`);
      }
      config.mail_username = cred.user;
      config.mail_password = cred.password;
    }
    return config;
  }

  /**
   * A mail channel with an entraid credential, as the mail sender takes it : how it sends
   * (mail_provider graph, or smtp_oauth2 to smtp.office365.com:587 with STARTTLS, never to a
   * server of the channel's own : its token is Exchange Online's, for Microsoft only), its sender,
   * and the app registration it gets its token as (lib/microsoftMail.js) :
   * the tenant, the client ID (the user, read from a secret store when the credential names one),
   * the client secret (its password) or the certificate and its private key.
   *
   * Args:
   *   server (object): the mail channel.
   *
   * Returns:
   *   Promise<object>: mail_provider, mail_server, mail_port, mail_secure, mail_from and entra
   *     ({ name, tenant_id, client_id, client_secret, client_cert, client_key }).
   *
   * Raises:
   *   Error: the credential it names does not exist.
   */
  static async toMicrosoftMailConfig(server) {
    // step 1 : the credential's row (tenant, certificate and key) and its login (client ID, secret)
    const row = await CrudModel.findByName('credential', server.credential);
    const cred = row ? await this.resolveCredential(server.credential) : null;
    if (!row || !cred) {
      logger.error(`Mail channel '${server.name}' uses the credential '${server.credential}', which is not found`);
      throw new Error(`Mail channel '${server.name}' uses the credential '${server.credential}', which is not found`);
    }
    // step 2 : how it sends ; SMTP only ever to Exchange Online's server, whatever server, port or
    // TLS the channel still holds (a relay's, from before its credential was an entraid one)
    const smtp = server.send_through === 'smtp';
    return {
      mail_provider: smtp ? 'smtp_oauth2' : 'graph',
      mail_server: smtp ? OFFICE365_SMTP.server : '',
      mail_port: smtp ? OFFICE365_SMTP.port : null,
      mail_secure: OFFICE365_SMTP.secure,
      mail_username: '',
      mail_password: '',
      mail_from: server.from_address,
      entra: {
        name: server.credential,
        tenant_id: row.tenant_id || '',
        client_id: cred.user || '',
        client_secret: cred.password || '',
        client_cert: row.client_cert || '',
        client_key: row.client_key || '',
      },
    };
  }

  /**
   * A credential by its exact name, resolved for use (its secret store read) : user, password.
   *
   * Args:
   *   name (string): the credential's name.
   *
   * Returns:
   *   Promise<object|null>: { user, password }, or null when there is none.
   */
  static async resolveCredential(name) {
    return Credential.resolveByName(name);
  }
}

export default NotificationChannel;
