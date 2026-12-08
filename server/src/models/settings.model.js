'use strict';
import logger from "../lib/logger.js";
import mysql from "./db.model.js";
import nodemailer from "nodemailer";
import { sendMicrosoftMail } from "../lib/microsoftMail.js";
import Lock from './lock.model.js';
import appConfig from "./../../config/app.config.js";
import yaml from "yaml";
import Announcement from './announcement.model.js';
import { keySources, composeConfig, writeConfigKeys, isTemplate } from '../lib/configKeys.js';
import Errors from '../lib/errors.js';

//mail object create
var Settings=function(settings){
    // Only set properties whose key is actually present on the input, so a
    // partial update (e.g. only the url) never wipes other columns.
    // The mail_* fields of before 7.6 are not accepted any more : the mail goes through the
    // mail channels (Connections > Notifications), and the settings row has no mail columns.
    // They are left out here ; PUT /settings (controllers/v2/settings.controller.js) drops them
    // before its checks, logs a deprecation warning once, and answers a body of only mail_*
    // fields with a 400 that says where the mail settings went.
    if(settings.url !== undefined){
      this.url = settings.url;
    }
    // config_yaml is deliberately NOT accepted here. This constructor feeds the
    // generic PUT /settings, which knows nothing about config content : writing the
    // config through it would bypass the designer-lock 423, the yaml parse +
    // Form.validateConfig check, the baseHash concurrency check AND the restore
    // point. Config content only ever goes through saveConfig -> saveActiveConfig
    // (or importConfig), which do all four. config_source stays : switching the
    // mode IS the settings page's job, and it writes no config content.
    if(settings.config_source !== undefined){
      this.config_source = settings.config_source || null;
    }
    if(settings.default_language !== undefined){
      this.default_language = settings.default_language || null;
    }
    if(settings.default_theme !== undefined){
      this.default_theme = settings.default_theme || null;
    }
    if(settings.default_theme_color !== undefined){
      this.default_theme_color = settings.default_theme_color || null;
    }
    // Settings > Appearance : each kept to what the page offers, an empty value none
    const text = (v, max) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
    const oneOf = (v, allowed) => (allowed.includes(v) ? v : null);
    if(settings.app_name !== undefined){
      this.app_name = text(settings.app_name, 100);
    }
    // the environment label of before (env_label, env_label_color, env_label_show) is neither
    // written nor read : it became the first of the labels (Settings > Appearance > Labels, the
    // schema patch addLabelsTable), its columns kept only for that move
    if(settings.forms_view !== undefined){
      this.forms_view = oneOf(settings.forms_view, FORMS_VIEWS);
    }
    // the time zone dates show in : UTC, the browser's own, or a zone name (Europe/Madrid)
    if(settings.default_timezone !== undefined){
      this.default_timezone = validTimezone(settings.default_timezone);
    }
    // the date format dates show in (Settings > Appearance > Defaults)
    if(settings.default_date_format !== undefined){
      this.default_date_format = oneOf(settings.default_date_format, DATE_FORMATS);
    }
    // the left menus' width for whoever has not dragged their own (Settings > Appearance > Defaults)
    if(settings.default_menu_width !== undefined){
      this.default_menu_width = validMenuWidth(settings.default_menu_width);
    }
    // the header's own links (Settings > Appearance > Links > Custom), kept as JSON ; none : null
    if(settings.header_links !== undefined){
      const links = validHeaderLinks(settings.header_links);
      this.header_links = links.length ? JSON.stringify(links) : null;
    }
};
// the most links the header takes, and the longest label : it has room for a few short ones
// the most links in the header itself, the most inside one of them, the longest label : the
// header has room for a few short ones
export const MAX_HEADER_LINKS = 5;
export const MAX_NESTED_LINKS = 10;
const MAX_LINK_LABEL = 30;
/**
 * The header's own links, as Settings > Appearance > Links keeps them : each an id, a label, an
 * http or https address or a path of the app (/forms/all), a Font Awesome icon's name, whether
 * it opens in a new tab, and the link it sits inside (parent : another link's id) or none - in
 * the header itself. A link with links inside it is a menu in the header ; its own address is
 * then optional (the first entry of its menu when it has one). One level only : a link inside
 * a link that is itself inside one, or inside one that is not there, goes to the header.
 *
 * A link without a label, or with an address that is not a site or a page of the app
 * (javascript:, data:, //host), is left out - so is a menu left with nothing to open.
 *
 * Args:
 *   value (Array|string|null): the links, or their JSON.
 *
 * Returns:
 *   Array: the valid links in their order, at most MAX_HEADER_LINKS in the header and
 *     MAX_NESTED_LINKS inside each.
 */
export function validHeaderLinks(value){
  let list = value;
  if(typeof list === 'string'){
    try { list = JSON.parse(list); } catch { return []; }
  }
  if(!Array.isArray(list)) return [];
  // ------------------------------------------------------------------
  // each link as it may be kept : an id of its own, an address only when valid
  // ------------------------------------------------------------------
  const seen = new Set();
  const items = [];
  list.forEach((item, index) => {
    if(!item || typeof item !== 'object') return;
    const label = String(item.label ?? '').trim().slice(0, MAX_LINK_LABEL);
    if(!label) return;
    const url = String(item.url ?? '').trim();
    if(url && !isLinkUrl(url)) return;
    let id = /^[a-z0-9]{1,16}$/.test(String(item.id ?? '')) ? String(item.id) : `l${index}`;
    while(seen.has(id)) id = `${id}x`;
    seen.add(id);
    const icon = /^[a-z0-9-]{1,40}$/.test(String(item.icon ?? '')) ? String(item.icon) : 'link';
    const parent = /^[a-z0-9]{1,16}$/.test(String(item.parent ?? '')) ? String(item.parent) : null;
    items.push({ id, label, url, icon, newTab: !!item.newTab, parent });
  });
  // ------------------------------------------------------------------
  // one level : inside a link of the header, else in the header itself
  // ------------------------------------------------------------------
  const byId = new Map(items.map((l) => [l.id, l]));
  // first inside a link that is there and is not itself ...
  for(const l of items){
    if(l.parent && (!byId.has(l.parent) || l.parent === l.id)) l.parent = null;
  }
  // ... then only one level : inside a link that is inside another, it goes to the header
  const nested = new Set(items.filter((l) => l.parent).map((l) => l.id));
  for(const l of items){
    if(l.parent && nested.has(l.parent)) l.parent = null;
  }
  // ------------------------------------------------------------------
  // what opens something : a link inside needs an address, one in the header an address or
  // links inside it ; then the limits
  // ------------------------------------------------------------------
  const inside = (top) => items.filter((l) => l.parent === top.id && l.url);
  const kept = [];
  let tops = 0;
  for(const l of items.filter((x) => !x.parent)){
    const children = inside(l).slice(0, MAX_NESTED_LINKS);
    if(!l.url && !children.length) continue;
    if(tops >= MAX_HEADER_LINKS) break;
    tops++;
    kept.push({ id: l.id, label: l.label, url: l.url, icon: l.icon, newTab: l.newTab, parent: null });
    for(const c of children) kept.push({ id: c.id, label: c.label, url: c.url, icon: c.icon, newTab: c.newTab, parent: l.id });
  }
  return kept;
}
/**
 * Whether an address may be a header link : http or https with a host, or a path of the app
 * (one leading slash, not two : //host is another site ; no backslash : browsers read /\\host
 * as //host).
 *
 * Args:
 *   url (string): the address.
 *
 * Returns:
 *   boolean: true when it may.
 */
export function isLinkUrl(url){
  if(!url || url.length > 500 || /[\s\\]/.test(url)) return false;
  if(/^\/(?!\/)/.test(url)) return true;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}
/**
 * A default time zone as Settings > Appearance > Defaults keeps it : UTC, browser (each
 * browser's own zone) or a zone name this server knows ; anything else is none.
 *
 * Args:
 *   value (string): the zone asked for.
 *
 * Returns:
 *   string|null: the zone, or null.
 */
export function validTimezone(value){
  if(!value || typeof value !== 'string') return null;
  if(value === 'UTC' || value === 'browser') return value;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value.slice(0, 64);
  } catch {
    return null;
  }
}
// what Settings > Appearance offers : the environment label's colours (the app's
// pill tones), the forms list's views
export const LABEL_COLORS = ['blue', 'green', 'amber', 'orange', 'red', 'grey'];
export const FORMS_VIEWS = ['tiles', 'list'];
// the date formats offered, as dayjs writes them : digits and separators only
export const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY'];
// the left menus' width, in rem : the range the client's drag keeps to (config/sidebar.js)
export const MENU_WIDTH = { min: 16, max: 32 };
/**
 * A left menu width as the settings row keeps it : a number of rem within MENU_WIDTH, to a tenth.
 *
 * Args:
 *   value (number|string|null): the width asked for ; empty or null for none.
 *
 * Returns:
 *   number|null: the width, or null for none or for anything else (the app's own default then).
 */
export function validMenuWidth(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < MENU_WIDTH.min || n > MENU_WIDTH.max) return null;
  return Math.round(n * 10) / 10;
}
// Resolve whether the ACTIVE config lives in the database, from a findConfigYaml record.
//
// Precedence is the same everywhere in the app: the ENVIRONMENT first, then the database,
// then the built-in default. An explicitly set ENABLE_CONFIG_IN_DATABASE therefore wins over the config_source column, and the UI
// greys the selector out when that is the case rather than offering an edit that cannot take.
//
// This REVERSED in 6.3.0. Before, the column won and the variable was only a fallback, so a
// value an operator had put in their compose file could be silently overridden from a web
// page. Note the upgrade consequence: an instance with the variable set AND a differing
// column now follows the variable, which can change which configuration it serves.
//
// Pure : no I/O, safe to call anywhere the findConfigYaml record is already in hand.
Settings.configSourceFromEnv = function () {
  // undefined means 'not configured', which is not the same as 0
  const explicit = process.env.ENABLE_CONFIG_IN_DATABASE;
  return explicit === undefined ? null : explicit == 1;
}

Settings.resolveConfigInDatabase = function (settings) {
  const fromEnv = Settings.configSourceFromEnv()
  if (fromEnv !== null) return fromEnv
  return settings.config_source
    ? settings.config_source === 'database'
    : appConfig.enableConfigInDatabase
}
Settings.update = async function (record) {
    logger.info(`Updating settings`)
    // Guard the chokepoint : a record with zero own properties renders an empty
    // SET clause, which mysql2 turns into invalid SQL. The controller pre-checks and
    // returns 400 ; log a warning and no-op instead of querying for any other caller.
    const cols = Object.keys(record)
    if (cols.length === 0) {
      logger.warning("Settings.update called with an empty record, nothing to update")
      return
    }
    // The settings table is implicitly single-row, but on a broken init seed /
    // partial DB restore it can be empty (findConfigYaml now tolerates that). A
    // bare UPDATE would then affect 0 rows and silently discard the data while
    // reporting success (a DB-mode designer save, PUT settings/config or
    // importConfig). So upsert : INSERT when the table is empty, else UPDATE.
    //
    // Use a single atomic conditional INSERT (... SELECT ... WHERE NOT EXISTS)
    // rather than a COUNT-then-INSERT : two concurrent updates on a fresh empty
    // table could both pass a COUNT check and insert a duplicate into this
    // single-row table. The INSERT's affectedRows then tells us whether the row
    // already existed (0 => a row was already present, so fall through to
    // UPDATE). We can't drive that decision off an UPDATE's affectedRows because
    // mysql2's default flags (no CLIENT_FOUND_ROWS, see db.model.js) report
    // affectedRows=0 for an UPDATE that matches a row but changes nothing.
    const values = cols.map((k) => record[k])
    const ins = await mysql.do(
      "INSERT INTO AnsibleForms.`settings` (??) SELECT ? FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM AnsibleForms.`settings`)",
      [cols, values]
    )
    if (ins.affectedRows > 0) {
      return ins
    }
    return mysql.do("UPDATE AnsibleForms.`settings` set ?", record)
};
Settings.getLogo = function () {
  return mysql.do("SELECT logo FROM AnsibleForms.`settings` limit 1;")
    .then((res) => (res.length > 0 && res[0].logo) ? res[0].logo : null)
};
Settings.setLogo = async function (logo) {
  logger.info(`Updating custom logo`)
  // reuse the race-safe single-row upsert in Settings.update (same fresh-install
  // empty-table case), rather than duplicating the COUNT-then-INSERT pattern.
  await Settings.update({ logo })
};
// the website icon (browser tab) : a data url, or null for the bundled one
Settings.getFavicon = function () {
  return mysql.do("SELECT favicon FROM AnsibleForms.`settings` limit 1;")
    .then((res) => (res.length > 0 && res[0].favicon) ? res[0].favicon : null)
};
Settings.setFavicon = async function (favicon) {
  logger.info(`Updating the website icon`)
  await Settings.update({ favicon })
};
// backstop against overwriting the config while the designer holds the lock.
// The controllers pre-check this and return a clean 423 ; the check also lives here so
// no caller of the model can skip it.
Settings.assertDesignerNotLocked = async function(){
  if (await Lock.isHeld()) {
    throw new Error("Configuration is locked by the designer. Please close the designer and try again.")
  }
}
/**
 * The configuration's roles, categories and constants, each from its files in the database (a
 * repository's, else its local section's : lib/configKeys.js), as one text : what the Roles pages
 * and the configuration's editor show.
 *
 * Returns:
 *   Promise<string>: the text ; each key as its file writes it, its comments with it.
 */
Settings.getActiveConfig = async function() {
  const { renderContent } = await import('./form.model.js')
  return composeConfig('', await keySources(), renderContent)
}
/**
 * Whether one of the files the configuration's keys are read from is a ytt template : the
 * designer and the editors then go read only, and a save never writes the expansion over it.
 *
 * Returns:
 *   Promise<boolean>: true when one of them is.
 */
Settings.isTemplated = async function() {
  return (await keySources()).some((s) => s.exists && s.snap.exists(s.path) && isTemplate(s.snap.read(s.path)))
}
/**
 * Saves the configuration's roles, categories and constants from one text : each key that changed
 * written back to the file it is read from (a repository's, written into its working tree too ; a
 * local one in the database only), as the text has it, its comments with it (lib/configKeys.js
 * writeConfigKeys). A key the text does not give is left as it is.
 *
 * Args:
 *   yamlStr (string): the configuration's text.
 *   options (object): { ignoreDesignerLock (a write the app makes itself : the role `public`
 *     renamed `default`), user (who saves) }.
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Errors.ConflictError: a key that cannot be written (its repository not cloned, a ytt template,
 *     a file changed meanwhile).
 *   Error: the text is not valid YAML, or the designer holds the lock.
 */
Settings.saveActiveConfig = async function(yamlStr, options = {}) {
  if (!options.ignoreDesignerLock) await Settings.assertDesignerNotLocked()
  if (isTemplate(yamlStr)) throw new Errors.ConflictError("The configuration is a ytt template: change its files in git")
  const doc = yaml.parse(yamlStr) || {}
  const sources = await keySources()
  // the configuration served now : only a key that differs is written ; one that cannot be read :
  // every key is a change
  let served
  try {
    served = yaml.parse((await Settings.getActiveConfig()) || '') || {}
  } catch {
    served = undefined
  }
  await writeConfigKeys(doc, sources, { claim: true, served, text: yamlStr, user: options.user })
}
Settings.find = function () {

  return mysql.do("SELECT * FROM AnsibleForms.`settings` limit 1;")
    .then((res)=>{
      if(res.length>0){
        res[0].enableConfigInDatabase = appConfig.enableConfigInDatabase
        // internal bookkeeping (secrets/importVaultEnv.js, lib/syslogServers.js), not settings
        delete res[0].vault_env_imported_at
        delete res[0].syslog_env_imported_at
        // the environment label of before : the labels' first now (Settings > Appearance >
        // Labels), its columns kept only for that move
        delete res[0].env_label
        delete res[0].env_label_color
        delete res[0].env_label_show
        // the mail columns of before 7.6 (the mail goes through the mail channels) : never in
        // the answer, should an upgrade that stopped part way have left one (mail_password
        // holds the login, encrypted)
        for (const key of Object.keys(res[0])) {
          if (key.startsWith('mail_')) delete res[0][key]
        }
        return res[0]
      }else{
        logger.error("No settings record in the database, something is wrong")
        throw "No settings record in the database, something is wrong"
      }
    })

};
Settings.findUrl = function () {

  return mysql.do("SELECT url FROM AnsibleForms.`settings` limit 1;")
    .then((res)=>{
      if(res.length>0){
        return res[0]
      }else{
        logger.error("No settings record in the database, something is wrong")
        throw "No settings record in the database, something is wrong"
      }
    })

};
// language and theme defaults for the unauthenticated SPA bootstrap endpoint.
// They all live on the same single settings row, so read them in ONE query : that
// endpoint blocks the SPA from rendering even the login page, so a MySQL outage
// must cost one connectTimeout, not one per setting.
Settings.findAppDefaults = function () {
  return mysql.do("SELECT default_language, default_theme, default_theme_color, app_name, forms_view, default_timezone, default_date_format, default_menu_width, header_links FROM AnsibleForms.`settings` LIMIT 1")
    .then(async (res) => {
      const r = res[0] || {};
      // the announcements enabled and not ended yet (Settings > Appearance > Announcements) ;
      // which run now is decided per request (routes/v2/app.routes.js). A table not there yet (a
      // database before its patch) : none
      const announcements = await Announcement.findNotEnded().catch(() => []);
      return {
        language: r.default_language || null,
        theme: r.default_theme || null,
        color: r.default_theme_color || null,
        // Settings > Appearance
        appName: r.app_name || null,
        // the labels beside the logo (Settings > Appearance > Labels), those shown, in their order ;
        // a table not there yet (a database before its patch) : none
        labels: await import('./label.model.js').then((m) => m.default.findShown()).catch(() => []),
        announcements,
        formsView: r.forms_view || null,
        timezone: r.default_timezone || null,
        dateFormat: r.default_date_format || null,
        // a decimal column : read as text, given as a number
        menuWidth: validMenuWidth(r.default_menu_width),
        // only for who is signed in (GET /api/v2/app/links), never the public /config
        headerLinks: validHeaderLinks(r.header_links),
      };
    })
}
Settings.findConfigYaml = function () {

  return mysql.do("SELECT config_yaml, config_source FROM AnsibleForms.`settings` limit 1;")
    .then((res)=>{
      if(res.length>0){
        return res[0]
      }else{
        // A missing settings row (failed init seed / partial DB restore) must not
        // break config loading : every caller guards on a truthy config_yaml and
        // falls back to file mode, so return empty values instead of throwing.
        logger.error("No settings record in the database, something is wrong")
        return { config_yaml: null, config_source: null }
      }
    })
    .catch((err)=>{
      // A missing settings TABLE (ER_NO_SUCH_TABLE) or a missing database
      // (ER_BAD_DB_ERROR, 'Unknown database') is the file-mode install case :
      // the schema has not been created yet, so a DB-stored config cannot exist
      // anyway. Behave like a missing row so file mode still works (on a fresh
      // install file mode must never touch the DB). Any other error (unreachable
      // DB, auth failure, ...) must propagate : in database mode we must NOT
      // silently fall back to a stale disk config when MySQL is merely down.
      if(err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_DB_ERROR')){
        logger.error("Settings schema is missing, falling back to file-based config")
        return { config_yaml: null, config_source: null }
      }
      // A missing COLUMN (ER_BAD_FIELD_ERROR) is the un-migrated schema case :
      // a database dump of an older release (before 7.6 the column was forms_yaml),
      // between its replay and the schema patches that follow it (Backup.restore), or
      // a database whose patches failed, can lack config_yaml/config_source on an
      // otherwise healthy database. Behave like a missing row (no config in the
      // database) instead of failing every getBaseConfig/Form.load until the patches
      // have run.
      if(err && err.code === 'ER_BAD_FIELD_ERROR'){
        logger.error("Settings schema is outdated (missing config column), falling back to file-based config")
        return { config_yaml: null, config_source: null }
      }
      throw err
    })

};
/**
 * Sends a test mail with the mail server values given (POST /api/v2/settings/mailcheck).
 *
 * The values are used as they are : nothing is read from the settings row, which holds no mail
 * settings since 7.6 (the mail goes through the mail channels of Connections > Notifications).
 *
 * Args:
 *   config (object): mail_server, mail_port, mail_secure, mail_username, mail_password (in
 *     clear) and mail_from.
 *   to (string): the recipient(s).
 *   subject (string): the subject ; empty : "Test message".
 *   body (string): the html body ; empty : a short test text.
 *
 * Returns:
 *   Promise<string|false>: the message id, or false when no mail server is given.
 */
Settings.mailcheck = function(config,to,subject,body){
  subject = subject || "Test message"
  var message = body || "<p>This is a test message from AnsibleForms</p>"
  logger.info("Sending testmail")
  return Settings.maildo(config,to,subject,message)
}
/**
 * Sends a mail with the active mail channel (Connections > Notifications).
 *
 * Without an active (and enabled) mail channel nothing is sent : the mail settings this fell
 * back to before 7.6 are gone, the upgrade made them a mail channel.
 *
 * Args:
 *   to (string): the recipient(s), comma separated.
 *   subject (string): the subject.
 *   message (string): the html body.
 *
 * Returns:
 *   Promise<string|false>: the message id, or false when there is no active mail channel.
 *
 * Raises:
 *   Error: the credential the active channel names does not exist, or the server refuses.
 */
Settings.mailsend = async function(to,subject,message){
  const { default: NotificationChannel } = await import('./notificationChannel.model.js')
  // step 1 : the channel the app sends its mail with
  const active = await NotificationChannel.findActive()
  if (!active) {
    logger.notice("No active mail channel (Connections > Notifications), the mail is not sent")
    return false
  }
  // step 2 : its server and login, then the mail
  const config = await NotificationChannel.toMailConfig(active)
  return Settings.maildo(config,to,subject,message)
}
// Sends a mail with a mail config (NotificationChannel.toMailConfig, or the mail check's values) :
// through Microsoft 365 with OAuth2 for a channel with an entraid credential (Graph, or SMTP with a
// token : lib/microsoftMail.js), else to its SMTP server with its user and password (none for a
// relay). Resolves the message id ; false without a server.
Settings.maildo = function(config,to,subject,message){
  if(config.mail_provider === "graph" || config.mail_provider === "smtp_oauth2"){
    return sendMicrosoftMail(config,to,subject,message)
  }
  var mailConfig
  if(!config.mail_server)return false
  if(config.mail_username){
    mailConfig = {
      host: config.mail_server,
      port: config.mail_port,
      secure: !!config.mail_secure,
      auth: {
        user: config.mail_username,
        pass: config.mail_password
      },
      tls: {
          rejectUnauthorized: false
      }
    }
  }else{
    mailConfig = {
      host: config.mail_server,
      port: config.mail_port,
      secure: !!config.mail_secure,
      tls:{
          rejectUnauthorized: false
      }
    }
  }
  var mailmessage = {
    from: config.mail_from,
    to: to,
    subject: subject,
    html: message
  };
  // console.log(mailConfig)
  // console.log(message)
  let transporter = nodemailer.createTransport(mailConfig);
  return transporter.sendMail(mailmessage)
    .then((info)=>{
      if(info.messageId){
        return info.messageId
      }else{
        return "No messageId"
      }
  })
}
export default  Settings;
