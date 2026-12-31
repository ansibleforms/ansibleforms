'use strict';
// Declarative config seed : config as code for the admin objects.
//
// When CONFIG_SEED_PATH is set, that file is read at startup and the objects it
// declares (awx, credentials, registries, databases, oauth2 providers, repositories, ldap, url) are
// upserted into the database. This is the piece that lets a whole instance be
// rebuilt from git on an empty database - see https://ansibleforms.com/seed.
//
// Objects that come from the seed are flagged `managed` : the seed re-applies them on
// every start and the API refuses to change them, so the file stays authoritative.
// Dropping an object from the file releases the flag (the record stays, editable
// again) ; `prune: true` on a section deletes it instead. Unsetting CONFIG_SEED_PATH turns
// the seed off and releases every managed record at the next start (releaseWhenOff).
//
// A hand-made object is never touched UNLESS the seed declares its name, in which case
// it is adopted : the declared fields are enforced and it becomes read-only. That is
// the right outcome, but it overwrites what somebody typed, so it is logged as a
// warning and recorded in the audit entry rather than happening silently.
//
// An invalid seed is FATAL on purpose AT BOOT. The alternative - come up on the previous
// configuration - means an instance whose behaviour no longer matches the manifest that is
// supposed to describe it, and nothing says so out loud. A RELOAD of an already running
// instance is the opposite : see reloadConfigSeed.
import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import yaml from "yaml";
import logger from "./logger.js";
import appConfig from "../../config/app.config.js";
import { validateSeed, interpolateEnv, foldAwxIntoRunners, foldRunnerSecretsIntoCredentials, runnerOwnsSecrets, foldMailSettingsIntoChannel, seedHasMailSettings } from "./seed-schema.js";
import { foldConfigFlag, APPEARANCE_SECTIONS, foldOauth2Values, foldSectionAliases } from "./seed-schema.js";
import CrudModel from "../models/crud.model.js";
import OAuth2 from "../models/oauth2.model.js";
import Credential from "../models/credential.model.v2.js";
import { comparedInputs } from "./credentialInputs.js";
import SecretStore from "../models/secretStore.model.js";
import Runner from "../models/runner.model.js";
import Database from "../models/database.model.js";
import Registry from "../models/registry.model.js";
import Repository from "../models/repository.model.js";
import SyslogServer from "../models/syslogServer.model.js";
import TraceCollector from "../models/traceCollector.model.js";
import Label from "../models/label.model.js";
import NotificationChannel from "../models/notificationChannel.model.js";
import Ldap from "../models/ldap.model.js";
import Settings from "../models/settings.model.js";
import ChatSettings from "../models/chatSettings.model.js";
import Audit from "../models/audit.model.js";
import mysql from "../models/db.model.js";
import { repoFolder } from "../models/repo.model.js";
import { canonicalJson, differs } from "./seedCompare.js";
import { sectionOfField, seedKeyOf, seedFieldsOf, setSeedManagedFields } from "./seedManaged.js";
import { ENABLED } from "./enabledRecords.js";

// a field the seed held per field, as a release names it : by its section and the key the seed
// names it by (defaults:default_theme, defaults:default_forms_view, mcp:MCP_READ_ONLY)
const heldName = (field) => `${sectionOfField(field)}:${seedKeyOf(field)}`;

// The one thing that distinguishes the seed from an API caller. Everything the seed
// writes goes through the normal models, so encryption, the is_default handling and
// the repository clone behave exactly as they do for a save from the UI.
const seedOpts = { fromSeed: true };

// The comparison below works on decrypted values throughout : CrudModel.findByName
// (postProcess), Ldap.find and Settings.find all decrypt their secret columns before
// returning, so a declared plaintext password can be compared with what is stored.
const listSections = [
  {
    // before the credentials that name them
    key: "secret_stores",
    modelName: "secretstore",
    label: "secret store",
    defaults: { description: "" },
    create: (d) => SecretStore.create(d, seedOpts),
    update: (d, row) => SecretStore.update(d, row.id, seedOpts),
    remove: (row) => SecretStore.delete(row.id, seedOpts),
  },
  {
    // before the runners that name them
    key: "credentials",
    modelName: "credential",
    label: "credential",
    defaults: { description: "" },
    create: (d) => Credential.create(d, seedOpts),
    update: (d, row) => Credential.update(d, row.id, seedOpts),
    // a custom one's values, compared as they are stored
    compared: (d, row) => comparedInputs(d, row),
    remove: (row) => Credential.delete(row.id, seedOpts),
  },
  {
    // the container registries the EE images are pushed to and pulled from (Connections >
    // Registries) : after the credentials they name, which they check (one of type registry)
    key: "registries",
    modelName: "registry",
    label: "registry",
    defaults: { description: "" },
    create: (d) => Registry.create(d, seedOpts),
    update: (d, row) => Registry.update(d, row.id, seedOpts),
    remove: (row) => Registry.delete(row.id, seedOpts),
  },
  {
    // the databases forms query (Connections > Databases) : after the credentials they name, which
    // they check (one of type database)
    key: "databases",
    modelName: "database",
    label: "database",
    defaults: { description: "" },
    create: (d) => Database.create(d, seedOpts),
    update: (d, row) => Database.update(d, row.id, seedOpts),
    remove: (row) => Database.delete(row.id, seedOpts),
  },
  {
    key: "runners",
    modelName: "runner",
    label: "runner",
    defaults: { description: "" },
    create: (d) => Runner.create(d, seedOpts),
    update: (d, row) => Runner.update(d, row.id, seedOpts),
    remove: (row) => Runner.delete(row.id, seedOpts),
    // an RTE registers itself (rte/register.js), maybe before the seed is applied : the row
    // it wrote at the declared address is adopted, or that RTE would be two runners
    findAdoptable: (item) => Runner.findRegisteredAt(item),
    adopt: (d, row) => Runner.adoptRegistered(d, row, seedOpts),
  },
  {
    key: "sso",
    modelName: "oauth2",
    label: "SSO provider",
    create: (d) => OAuth2.create(d, seedOpts),
    update: (d, row) => OAuth2.update(d, row.id, seedOpts),
    remove: (row) => OAuth2.delete(row.id, seedOpts),
  },
  {
    key: "repositories",
    modelName: "repositories",
    label: "repository",
    defaults: { description: "" },
    create: (d) => Repository.create(d, seedOpts),
    // NOT Repository.update : it runs removeEmptyFields, which DROPS a declared "" before
    // writing. differs() then still sees "" vs the stored value, so a seed that clears a
    // repository's user/password/cron reported "1 updated" on every boot for ever while
    // never actually clearing it - the old credential kept being injected into the clone
    // URL. Going through CrudModel writes the empty value, which is what was declared.
    // ... yet the rules of its usages as the app's save : one repository at most per object type
    // (refused, naming the one in use), and a usage turned on or off followed (its objects taken,
    // or unlinked and kept in the app)
    // ... and its folder (its path) as the app's save takes it : checked and normalised, kept in
    // memory, and the repository read again from it when it changed
    update: async (d, row) => {
      const RepoObjects = (await import("./repoObjects/index.js")).default;
      await RepoObjects.assertUsageAllowed(d, row.name, row);
      const pathChanged = await Repository.preparePath(d, row, row.name);
      const res = await CrudModel.update("repositories", d, row.id, seedOpts);
      Repository.keepPath(d, d.name ?? row.name);
      await Repository.afterUsageChange(row, d.name ?? row.name, seedOpts);
      if (pathChanged) await Repository.rereadAfterPathChange(row, d, d.name ?? row.name);
      return res;
    },
    remove: (row) => Repository.delete(row.name, seedOpts),
  },
  {
    // the labels beside the header's logo (Settings > Appearance > Labels)
    key: "labels",
    modelName: "label",
    label: "label",
    create: (d) => Label.create(d, seedOpts),
    update: (d, row) => Label.update(d, row.id, seedOpts),
    remove: (row) => Label.delete(row.id, seedOpts),
  },
  {
    // where the server log and the audit entries go (Connections > Syslog)
    key: "syslog",
    modelName: "syslogserver",
    label: "syslog server",
    defaults: { description: "" },
    create: (d) => SyslogServer.create(d, seedOpts),
    update: (d, row) => SyslogServer.update(d, row.id, seedOpts),
    remove: (row) => SyslogServer.delete(row.id, seedOpts),
  },
  {
    // where each job's trace goes (Connections > Tracing) : after the credentials it names
    key: "tracing",
    modelName: "tracecollector",
    label: "trace collector",
    defaults: { description: "" },
    create: (d) => TraceCollector.create(d, seedOpts),
    update: (d, row) => TraceCollector.update(d, row.id, seedOpts),
    remove: (row) => TraceCollector.delete(row.id, seedOpts),
  },
  {
    // where notifications go (Connections > Notifications) : SMTP servers, Slack, Teams,
    // Telegram and webhooks. After the credentials : a channel names one
    key: "notifications",
    modelName: "notificationchannel",
    label: "notification channel",
    defaults: { description: "" },
    create: (d) => NotificationChannel.create(d, seedOpts),
    update: (d, row) => NotificationChannel.update(d, row.id, seedOpts),
    // a mail channel of an entraid credential (Microsoft 365) only sends to Microsoft : normalise
    // empties a server, port or TLS of its own, the seed's too, so they are not compared, or a seed
    // declaring them would rewrite the channel (and say "updated") at every start
    compared: async (d, row) => {
      const credential = d.credential === undefined ? row.credential : d.credential;
      if ((row.type || d.type) !== "mail" || (await NotificationChannel.credentialType(credential)) !== "entraid") return d;
      const rest = { ...d };
      for (const key of ["server", "port", "secure"]) delete rest[key];
      return rest;
    },
    remove: (row) => NotificationChannel.delete(row.id, seedOpts),
  },
];

// canonicalJson and differs : the comparison of a declared item with its stored row, shared
// with the repository-backed objects (lib/repoObjects), in lib/seedCompare.js
export { canonicalJson, differs };

/**
 * The record to write for a declared item.
 *
 * `section.defaults` are applied on CREATE ONLY. They exist purely to satisfy columns
 * with no database default (credentials.description is NOT NULL without one), and
 * applying them on UPDATE too meant a seed that says nothing about `description`
 * BLANKED an existing one - which on a hand-made record adopted by name silently
 * destroyed somebody's text. Exported so that stays covered by a test.
 */
export function buildRecord(section, item, isCreate) {
  return isCreate
    ? { ...(section.defaults || {}), ...item, managed: true }
    : { ...item, managed: true };
}

/**
 * Says that the config seed declares an object a repository holds : not applied, the
 * repository's version kept (the same words as RepoObjects.applyDeclared's).
 *
 * Args:
 *   label (string): what it is (credential, runner, ldap).
 *   name (string): its name.
 *   row (object): the row as stored ({ repository, repo_file }).
 *
 * Returns:
 *   void
 */
function warnHeldByRepository(label, name, row) {
  logger.warning(`The config seed declares the ${label} '${name}', which repository '${row.repository}' holds (${row.repo_file}): not applied, the repository's version is kept`);
}

async function applyListSection(section, cfg, summary) {
  const items = cfg.items || [];
  const declared = new Set(items.map((i) => i.name));

  for (const item of items) {
    const existing = await CrudModel.findByName(section.modelName, item.name);
    // one a repository holds : git's, never the seed's too (each would undo the other, the seed at
    // every start, git at every pull, refusing a row the seed made managed) - left as it is, said,
    // as the sections read through the repository types are (RepoObjects.applyDeclared)
    if (existing?.repository) {
      warnHeldByRepository(section.label, item.name, existing);
      continue;
    }
    if (existing) {
      const data = buildRecord(section, item, false);
      // already managed and unchanged : leave the row alone entirely. Compared without the fields
      // the section's model empties whatever is declared (section.compared), as they never match
      const compared = section.compared ? await section.compared(data, existing) : data;
      if (existing.managed && !differs(compared, existing)) {
        summary.unchanged++;
        continue;
      }
      // Declaring a name that already exists ADOPTS that record : its declared fields
      // are overwritten and it becomes read-only. That is the right outcome (the file
      // is authoritative) but it is not obvious from the file, so say so out loud -
      // otherwise the only signal is somebody's hand-made entry quietly changing.
      if (!existing.managed) {
        logger.warning(`Config seed adopts the existing ${section.label} '${item.name}', which was not managed before: its declared fields are now enforced from the seed file`);
        summary.adopted.push(`${section.label}:${item.name}`);
      }
      await section.update(data, existing);
      summary.updated.push(`${section.label}:${item.name}`);
      continue;
    }
    // No row by that name, but one the section adopts under it (a runner an RTE registered
    // itself at the declared address) : taken over with the fields of a new row, never a
    // second row next to it
    const adoptable = section.findAdoptable ? await section.findAdoptable(item) : null;
    if (adoptable) {
      logger.warning(`Config seed adopts the ${section.label} '${adoptable.name}' (${adoptable.uri}), which its runner registered itself, as '${item.name}': its declared fields are now enforced from the seed file`);
      summary.adopted.push(`${section.label}:${item.name}`);
      await section.adopt(buildRecord(section, item, true), adoptable);
      summary.updated.push(`${section.label}:${item.name}`);
    } else {
      const data = buildRecord(section, item, true);
      await section.create(data);
      summary.created.push(`${section.label}:${item.name}`);
    }
  }

  // Managed rows that are no longer declared. Released by default (the record stays
  // and becomes editable again) or deleted when the section asks to prune. Rows that
  // were never managed are somebody's manual work and are never considered here.
  const all = await CrudModel.findAll(section.modelName);
  for (const row of all) {
    if (!row.managed || declared.has(row.name)) continue;
    if (cfg.prune) {
      await section.remove(row);
      summary.pruned.push(`${section.label}:${row.name}`);
    } else {
      await CrudModel.update(section.modelName, { managed: false }, row.id, seedOpts);
      summary.released.push(`${section.label}:${row.name}`);
    }
  }
}

/**
 * Re-clone a seeded repository that has no working tree.
 *
 * Repository.create fires Repository.clone WITHOUT awaiting it, and only the CREATE path
 * does. So if that first clone failed - bad credentials, DNS, or the pod killed mid-clone by
 * a readiness probe - every later boot took the `unchanged` fast path, because status/head/
 * output are runtime state and deliberately not declarable, so differs() never looks at
 * them. A repository marked use_for_roles then made the instance serve NO forms, for ever,
 * while the seed reported itself applied.
 *
 * Checking the directory rather than `status` on purpose: status can read 'success' from an
 * earlier life while the tree has since been removed, and a 'failed' row whose tree is
 * actually fine must not be re-cloned underneath a working instance. The atomic
 * status='running' claim inside clone() is what keeps this from racing the boot rebase.
 */
async function ensureRepositoryClones(doc, summary) {
  for (const item of doc.repositories?.items || []) {
    const dir = repoFolder(item.name);
    if (fs.existsSync(dir)) continue;
    logger.warning(`Seeded repository '${item.name}' has no working tree: cloning it again`);
    summary.recloned.push(`repository:${item.name}`);
    // not awaited, exactly like the create path : a slow clone must not delay the boot,
    // and the claim serialises it against the rebase block that runs later
    Repository.clone(item.name, false, { by: 'start' }).catch((e) => {
      logger.error(`Re-clone of seeded repository '${item.name}' failed: ${e.message || e}`);
    });
  }
}

async function applyLdap(cfg, summary) {
  const stored = await Ldap.find();
  // The Ldap constructor does the boolean casts and the password encryption, exactly as
  // a save from the UI would - but it also MATERIALISES every field it knows about:
  // absent booleans become 0 and the four group fields become "". Writing that record
  // wholesale blanked seven fields the seed never mentioned, which on an instance with
  // hand-configured LDAP set enable=0 and destroyed the group mapping - it stopped
  // directory logins. So take only the keys the seed actually declared, with the
  // constructor's conversion applied. Same rule as applySettings, and as buildRecord.
  // a directory a repository holds : git's, never the seed's too (applyListSection)
  if (stored?.repository) {
    warnHeldByRepository("ldap", stored.name, stored);
    return;
  }
  const record = Ldap.declared(cfg);
  // compare against what was declared, not against the freshly encrypted record
  if (stored?.managed && !differs(cfg, stored)) {
    summary.unchanged++;
    return;
  }
  // Same signal as for the list sections : taking over a hand-configured directory is
  // the most consequential adoption of all, so it must not happen silently.
  if (!stored?.managed) {
    logger.warning("Config seed adopts the existing ldap configuration, which was not managed before: its declared fields are now enforced from the seed file");
    summary.adopted.push("ldap");
  }
  record.managed = 1;
  await Ldap.update(record, seedOpts);
  summary.updated.push("ldap");
}

/**
 * Applies the seed's settings section : the public url. Its mail keys of before 7.6 are no
 * longer settings : foldMailSettingsIntoChannel made them a mail channel and its credential
 * before this runs, and left them out of `cfg`.
 *
 * Args:
 *   cfg (object): the settings section, without its mail keys.
 *   summary (object): the apply's summary, completed here.
 *
 * Returns:
 *   Promise<void>
 */
async function applySettings(cfg, summary) {
  const stored = await Settings.find();
  // Partial update on purpose : the settings row also carries config_yaml, the logo
  // and the theme defaults, none of which are seed material.
  const record = {};
  if (cfg.url !== undefined) record.url = cfg.url;
  if (stored?.managed && !differs(cfg, stored)) {
    summary.unchanged++;
    return;
  }
  if (!stored?.managed) {
    logger.warning("Config seed adopts the existing url setting, which was not managed before: its declared fields are now enforced from the seed file");
    summary.adopted.push("settings");
  }
  record.managed = 1;
  await Settings.update(record);
  summary.updated.push("settings");
}

// The chat assistant's provider row : the ldap rule - only the declared keys, converted by
// the model's constructor (encryption, clamping), compared against what was declared.
export async function applyChat(declared, summary) {
  // extra headers may be written as a yaml mapping : compared and stored as the model keeps
  // them (normalised JSON text), or every start would see a difference
  const { cfg, record } = ChatSettings.declared(declared);
  const stored = await ChatSettings.find();
  if (stored?.managed && !differs(cfg, stored)) {
    summary.unchanged++;
    return;
  }
  if (!stored?.managed) {
    logger.warning("Config seed adopts the existing chat settings, which were not managed before: its declared fields are now enforced from the seed file");
    summary.adopted.push("chat_assistant");
  }
  record.managed = 1;
  await ChatSettings.update(record);
  summary.updated.push("chat_assistant");
}

/**
 * Applies the seed file when CONFIG_SEED_PATH is set. Returns a summary, or null when
 * no seed is configured (after releasing what an earlier seed managed, see releaseWhenOff).
 * Throws on anything wrong : the caller treats that as fatal.
 */
// One apply at a time : the boot, the reload poll and SIGHUP each find-then-create per
// section, so two at once could create the same row twice. Each waits for the one before.
let seedRun = Promise.resolve();
function oneAtATime(fn) {
  const run = seedRun.then(fn, fn);
  seedRun = run.catch(() => {});
  return run;
}

export function applyConfigSeed(opts) {
  return oneAtATime(() => applySeedNow(opts));
}

/**
 * Whether the configuration is kept in the database and the database holds one : what 7.3 served
 * then, whatever repository had use_for_config (models/form.model.js getBaseConfig).
 *
 * Returns:
 *   Promise<boolean>: true when it is.
 */
async function configKeptInDatabase() {
  const [settings] = (await mysql.do("SELECT config_source, config_yaml FROM AnsibleForms.`settings` limit 1")) || [];
  return !!settings && Settings.resolveConfigInDatabase(settings) && !!String(settings.config_yaml ?? "").trim();
}

export function reloadConfigSeed(opts) {
  return oneAtATime(() => reloadSeedNow(opts));
}

// whether the deprecation of the settings' mail keys was said already : once per process, not at
// every reload of the seed
let mailSettingsWarned = false;

/**
 * Says once per process that the seed's settings carry the mail keys of before 7.6, deprecated,
 * and what they were applied as.
 *
 * Args:
 *   mail (object): what foldMailSettingsIntoChannel returned : channel and credential, the names
 *     declared for them (null without a mail server).
 *
 * Returns:
 *   void
 */
function warnMailSettingsOnce(mail) {
  if (mailSettingsWarned) return;
  mailSettingsWarned = true;
  const applied = mail.channel
    ? ` (applied now as the mail channel '${mail.channel}'${mail.credential ? ` and its smtp credential '${mail.credential}'` : ", a relay without a credential"})`
    : " (no mail_server : no mail channel is declared for them)";
  logger.deprecated(
    `The config seed's settings carry mail_server, mail_port, mail_secure, mail_username, mail_password or mail_from, deprecated since 7.6 and removed in 8: declare a mail channel under notifications: and its smtp credential under credentials:${applied}`,
  );
}

// a name of the records the mail keys declare : the base, or the base with -2, -3... after it,
// as the upgrade (schema.model dropSettingsMailColumns) and foldMailSettingsIntoChannel pick them
const mailNamePattern = (base) => new RegExp(`^${base}(-[0-9]+)?$`);
// the number a name of that kind carries : 1 for the base, 2 for -2...
const mailNameRank = (name) => Number(/-([0-9]+)$/.exec(name)?.[1] || 1);

/**
 * What the seed's mail keys must keep away from and keep using : the records made by hand are
 * reserved, whatever their kind (a mail channel 'default' or an smtp credential 'mail-login' made
 * by hand too : declaring their name would adopt them, overwriting their server and login), and
 * the records the seed already manages for these keys are its own : the mail channel the upgrade
 * moved the mail settings to on a seeded instance (managed, 'default' or 'default-2'... when the
 * name was taken) and its smtp credential ('mail-login', 'mail-login-2'...), or the ones an
 * earlier apply of the keys declared.
 *
 * Args:
 *   channels (object[]): every notification channel, { name, type, credential, managed }.
 *   credentials (object[]): every credential, { name, credential_type, managed }.
 *
 * Returns:
 *   { reserved: { channels: string[], credentials: string[] }, own: { channel: string|null,
 *     credential: string|null } }: the names never to take, and the seed's own records' names
 *     (null when it has none).
 */
export function mailSettingsNames(channels, credentials) {
  // step 1 : every record made by hand is reserved
  const reserved = {
    channels: channels.filter((c) => !c.managed).map((c) => c.name),
    credentials: credentials.filter((c) => !c.managed).map((c) => c.name),
  };
  // step 2 : the seed's own mail channel of these keys : managed, of the mail, 'default' or
  // 'default-N', the lowest first
  const ownChannel = channels
    .filter((c) => c.managed && c.type === "mail" && mailNamePattern("default").test(c.name))
    .sort((a, b) => mailNameRank(a.name) - mailNameRank(b.name))[0];
  // step 3 : its credential, a managed smtp one : the one its channel names, else 'mail-login'
  // or 'mail-login-N', the lowest first
  const managedSmtp = credentials.filter((c) => c.managed && c.credential_type === "smtp").map((c) => c.name);
  let ownCredential = ownChannel?.credential && managedSmtp.includes(ownChannel.credential) ? ownChannel.credential : null;
  if (!ownCredential) {
    ownCredential = managedSmtp.filter((n) => mailNamePattern("mail-login").test(n)).sort((a, b) => mailNameRank(a) - mailNameRank(b))[0] || null;
  }
  return { reserved, own: { channel: ownChannel?.name || null, credential: ownCredential } };
}

/**
 * Says which names the seed's mail keys took instead of the ones made by hand : when 'default'
 * or 'mail-login' is a record made by hand and the seed has no record of its own for the keys
 * yet, the next free name is declared, as the upgrade picks it. Said only then : once the seed
 * made it, the record is its own, and nothing more is said.
 *
 * Args:
 *   mail (object): what foldMailSettingsIntoChannel returned : the channel and credential
 *     declared.
 *   names (object): what mailSettingsNames returned : reserved and own.
 *
 * Returns:
 *   void
 */
function warnHandMadeMailNames(mail, names) {
  const kinds = [
    { kind: "mail channel", base: "default", name: mail.channel, own: names.own.channel, reserved: names.reserved.channels },
    { kind: "smtp credential", base: "mail-login", name: mail.credential, own: names.own.credential, reserved: names.reserved.credentials },
  ];
  for (const k of kinds) {
    if (!k.name || k.own || k.name === k.base || !k.reserved.includes(k.base)) continue;
    logger.warning(`The config seed's mail keys do not take over '${k.base}', made by hand : they declare the ${k.kind} '${k.name}' instead`);
  }
}

async function applySeedNow({ schemaIsReady = true } = {}) {
  const seedPath = appConfig.configSeedPath;
  // No seed configured at all : the seed is OFF, and whatever it marked managed on an earlier
  // start is released here (see releaseWhenOff). That is deliberately NOT what happens when
  // CONFIG_SEED_PATH is set but its file is missing - just below, that refuses to start,
  // because a mounted file (a ConfigMap, a secret volume) may simply not be there YET, and
  // releasing on that would unlock every managed object because of a slow mount.
  if (!seedPath) {
    await releaseWhenOff();
    return null;
  }

  // NOT fatal on its own. `schemaIsReady` is false when hasSchema() collected ANY failure -
  // including a single addIndex that could not apply, which schemaCheck itself grades only a
  // WARNING ("slow, not broken"). Refusing to start on that turned an upgrade into a
  // CrashLoopBackOff with no way in: the app never listens, so POST /api/v2/schema - the
  // documented manual repair, and the readiness probe in https://ansibleforms.com/seed - is unreachable, and
  // the only escape is editing the Deployment to unset CONFIG_SEED_PATH. It also contradicted
  // schema.model.js's own note that a missing ALTER grant "does not stop the app".
  //
  // So attempt the seed anyway. If it genuinely cannot write, the model throws a real error
  // naming the table or column, and THAT is fatal - which is better diagnostics than a
  // blanket refusal, and it cannot fire on a gap the seed does not care about.
  if (!schemaIsReady) {
    logger.warning("The database schema reported problems ; applying the config seed anyway - a real failure will name the table or column");
  }
  if (!fs.existsSync(seedPath)) {
    throw new Error(`CONFIG_SEED_PATH points to '${seedPath}' but that file does not exist`);
  }
  // A directory passes existsSync and then fails the read with a bare "EISDIR: illegal
  // operation on a directory". That is the likeliest mistake of all on kubernetes, where
  // a ConfigMap mounts AS a directory - CONFIG_SEED_PATH=/seed instead of /seed/seed.yaml.
  // Worth naming, since the operator only sees this in a crash-looping pod's log.
  if (!fs.statSync(seedPath).isFile()) {
    throw new Error(`CONFIG_SEED_PATH points to '${seedPath}' which is a directory, not a file (a mounted ConfigMap is a directory - point this at the file inside it)`);
  }

  logger.notice(`Applying config seed from ${seedPath}`);
  const raw = fs.readFileSync(seedPath, "utf8");
  let doc = yaml.parse(raw);
  // an empty file is a valid seed that declares nothing : it releases everything
  if (doc === null || doc === undefined) doc = {};
  if (typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("Seed file must contain a yaml mapping at the top level");
  }
  doc = interpolateEnv(doc);
  // a section by its name before 7.8.0 (oauth2:, syslog_servers:, notification_channels:, chat:) :
  // read as its section, deprecated and removed in 8
  const aliases = foldSectionAliases(doc);
  doc = aliases.doc;
  for (const [old, section] of aliases.renamed) {
    logger.deprecated(`The config seed's ${old}: section is deprecated since 7.8.0 and removed in 8: call it ${section}:, as a repository's controller_${section}: (applied now as ${section}:)`);
  }
  // a repository's use_for_config : deprecated since 7.8.0, removed in 8 - the roles, the categories
  // and the constants, each a flag of its own now
  // the repository holding them already (the one the schema patch gave them to) keeps them ; the
  // configuration kept in the database : 7.3 read none of them, none gets the flags. Read before the
  // validation : it checks the flags as the apply gives them (foldConfigFlag), never stricter
  const declaresConfig = Array.isArray(doc.repositories?.items) && doc.repositories.items.some((r) => r?.use_for_config !== undefined);
  const held = declaresConfig
    ? (await mysql.do(`SELECT name FROM AnsibleForms.\`repositories\` WHERE (use_for_roles OR use_for_categories OR use_for_constants) AND ${ENABLED} ORDER BY id`)).map((r) => r.name)
    : [];
  const inDatabase = declaresConfig && (await configKeptInDatabase());
  validateSeed(doc, { held, inDatabase });
  if (doc.awx) {
    logger.deprecated("The config seed's awx: section is deprecated since 7 and removed in 8: declare those connections under runners: with type: awx");
    doc = foldAwxIntoRunners(doc);
  }
  // use_for_config folded as the validation checked it
  const configFlag = foldConfigFlag(doc, held, { inDatabase });
  doc = configFlag.doc;
  if (inDatabase) {
    for (const name of configFlag.dropped) {
      logger.deprecated(`The config seed's repository '${name}' uses use_for_config, deprecated since 7.8.0 and removed in 8: the configuration is kept in the database, which was served instead of it, so it is not applied (declare use_for_roles, use_for_categories or use_for_constants to read them from it)`);
    }
    configFlag.dropped = [];
  }
  for (const name of configFlag.folded) {
    logger.deprecated(`The config seed's repository '${name}' uses use_for_config, deprecated since 7.8.0 and removed in 8: declare use_for_roles, use_for_categories and use_for_constants (applied now as those three)`);
  }
  for (const name of configFlag.dropped) {
    logger.deprecated(`The config seed's repository '${name}' uses use_for_config too, deprecated since 7.8.0 and removed in 8: only one repository holds the roles, the categories and the constants, '${configFlag.holder}' has them ; its use_for_config is not applied`);
  }
  // a runner's own token, or user and password : deprecated since 7.3 in favour of a credential
  // of its kind (credential:), removed in 8. Applied as such a credential, named after the runner
  // The credentials made by hand are reserved : a generated name equal to one of them would
  // adopt it (applyListSection), overwriting it with the runner's token. Read only when a
  // runner has secrets to fold. The seed's own (managed) ones are not reserved : the one named
  // after the runner is this credential, from the previous start.
  let reserved = [];
  if ((doc.runners?.items || []).some(runnerOwnsSecrets)) {
    // the names only : findAll would decrypt every secret for nothing
    reserved = (await mysql.do("SELECT name FROM AnsibleForms.`credentials` WHERE COALESCE(managed, 0) = 0")).map((c) => c.name);
  }
  const runnerSecrets = foldRunnerSecretsIntoCredentials(doc, reserved);
  doc = runnerSecrets.doc;
  for (const name of runnerSecrets.folded) {
    const credential = doc.runners.items.find((r) => r.name === name).credential;
    logger.deprecated(`The config seed's runner '${name}' carries its own token or user and password, deprecated since 7.3 and removed in 8: declare a credential of its kind with its url and name it with credential: (applied now as the credential '${credential}')`);
  }
  // an oauth2 provider's type as a file says it (provider: entraid) : applied as it is stored
  // (azuread) ; provider: azuread still read, deprecated since 7.8.0 (lib/seed-schema.js OAUTH2_VALUES)
  const oauth2Values = foldOauth2Values(doc);
  doc = oauth2Values.doc;
  for (const d of oauth2Values.deprecated) logger.deprecated(`The config seed's SSO provider '${d.name}' says ${d.notice}`);

  // the settings' mail keys : deprecated since 7.6 (the settings row has no mail columns), removed
  // in 8. Applied as a mail channel and its smtp credential (foldMailSettingsIntoChannel). Every
  // channel and credential made by hand is reserved, of the mail too : declaring their name
  // would adopt them. The ones the seed manages for these keys (the upgrade's, under the names it
  // picked) keep their names (mailSettingsNames). Read only when the settings carry mail keys
  if (seedHasMailSettings(doc)) {
    // the names, kinds and managed flags only : findAll would decrypt every secret for nothing
    const names = mailSettingsNames(
      await mysql.do("SELECT name, type, credential, managed FROM AnsibleForms.`notification_channels`"),
      await mysql.do("SELECT name, credential_type, managed FROM AnsibleForms.`credentials`"),
    );
    const mail = foldMailSettingsIntoChannel(doc, names.reserved, names.own);
    doc = mail.doc;
    warnMailSettingsOnce(mail);
    warnHandMadeMailNames(mail, names);
  }

  const summary = { created: [], updated: [], released: [], pruned: [], adopted: [], recloned: [], unchanged: 0 };

  // There is no transaction across the sections, so a failure part way through leaves
  // the database half applied. It re-converges on the next boot, but the records already
  // written would otherwise carry a `managed` flag with nothing in the trail explaining
  // who set it - so record what got as far as being applied, then re-throw.
  try {
    await applySections(doc, summary, { dir: path.dirname(seedPath) });
  } catch (e) {
    await logApply(seedPath, summary, 'failure');
    throw e;
  }

  // The hash of what was ACTUALLY applied, taken from the bytes this run read rather than
  // from whatever the poller looked at a moment earlier. A file rewritten between the two
  // is then simply applied on this pass instead of being remembered as already applied.
  lastApplied = { hash: hashOf(raw), at: new Date().toISOString() };
  lastFailure = { hash: null, error: null, at: null };

  await logApply(seedPath, summary, 'success');
  return summary;
}

// ---------------------------------------------------------------------------------
// Turning the seed off.
//
// Only an APPLIED seed releases a row it no longer declares (applyListSection, applySections).
// Removing CONFIG_SEED_PATH altogether applied nothing, so every row the seed had created
// stayed `managed` - read-only in the interface and refused by the API - for ever, with no
// seed left to change it either : an instance that had used a seed once could never change
// those objects again (a runner adopted under Database mode, its credential, ...).
//
// So a start without CONFIG_SEED_PATH releases every managed row of every section the seed
// manages, exactly as an applied empty seed would, keeping the rows and their values. Once
// released there is nothing left to find, so every later start is a no-op that writes
// nothing : no log line, no audit entry.

// The single-row sections (applyLdap, applySettings, applyChat) : the table that holds the
// `managed` flag, and the name the release reports. The list sections carry theirs in
// listSections, through their crud config. Exported so a test can hold the two lists against
// every `managed` column in the schema, which is how a new seedable table cannot be missed.
export const singleRowSections = [
  { key: "ldap", table: "ldap" },
  { key: "settings", table: "settings" },
  { key: "chat_assistant", table: "chat_settings" },
];

/**
 * Release every row the seed manages, because the seed is off (CONFIG_SEED_PATH unset).
 *
 * Sets `managed` to 0 on every seedable table and nothing else : the rows, their values and
 * their secrets stay as they are, they only become editable again. The caches of the list
 * sections are flushed (and the other processes told) the way a save does it, so the
 * interface stops showing them read-only straight away.
 *
 * Says what it released at warning level, since objects change from read-only to editable
 * without anybody asking in the app, and writes an audit entry like an apply that released
 * something does. Neither happens when there was nothing to release.
 *
 * Returns:
 *   {string[]} What was released, as `label:name` for a list section and the section key
 *   for a single-row one - the same form as an apply's `released` list.
 *
 * Raises:
 *   Whatever the database throws. The caller (applyConfigSeed at boot) treats it as fatal,
 *   like any other failure of the seed.
 */
async function releaseWhenOff() {
  const released = [];
  const groups = [];

  // Step 1 : the list sections, one table each. The names first, for the log and the audit
  // entry - only the names, findAll would decrypt every secret for nothing.
  for (const section of listSections) {
    const config = CrudModel.getConfig(section.modelName);
    const rows = await mysql.do(`SELECT name FROM ${config.table} WHERE managed=1`);
    if (!rows.length) continue;
    await mysql.do(`UPDATE ${config.table} SET managed=0 WHERE managed=1`);
    CrudModel.changed(section.modelName);
    const names = rows.map((r) => r.name);
    released.push(...names.map((n) => `${section.label}:${n}`));
    groups.push(`${section.key}: ${names.join(", ")}`);
  }

  // Step 2 : the single-row sections, which have no name to report
  for (const section of singleRowSections) {
    const res = await mysql.do(`UPDATE AnsibleForms.\`${section.table}\` SET managed=0 WHERE managed=1`);
    if (res.affectedRows > 0) {
      released.push(section.key);
      groups.push(section.key);
    }
  }

  // Step 2b : the fields its Appearance and mcp sections declared (kept per field in the settings
  // row, lib/seedManaged.js), said by their section
  const heldFields = await setSeedManagedFields([]);
  released.push(...heldFields.map(heldName));
  for (const label of [...Object.keys(APPEARANCE_SECTIONS), "mcp"]) {
    const fields = heldFields.filter((f) => sectionOfField(f) === label);
    if (fields.length) groups.push(`${label}: ${fields.map(seedKeyOf).join(", ")}`);
  }

  // Step 3 : say so, once. Nothing released (every start after the first) is silent.
  if (!released.length) return released;
  logger.warning(
    `Config seed is off: released ${released.length} managed row${released.length === 1 ? "" : "s"} ` +
    `(${groups.join("; ")}) so they can be changed in the app`
  );
  // the seed runs outside any request, so without this the rows would turn editable with
  // nothing in the trail saying when or why (the same reason logApply writes one)
  await Audit.log({
    action: "seed.release",
    outcome: "success",
    targetType: "seed",
    target: "CONFIG_SEED_PATH",
    detail: { released },
  });
  return released;
}

// ---------------------------------------------------------------------------------
// Live reload.
//
// The seed used to be the one file read exactly once. Everything else that comes from
// disk is already refreshed under the running process : repositories have a cron pull,
// config.yaml has PUT /settings/importConfig, the TLS certificate reloads itself. And
// health.model's configSeedCheck could already SEE the file change, but the only thing
// it could say about it was that the NEXT RESTART would refuse to start.
//
// Re-applying instead closes that gap. It matters most where the file is not edited by
// hand at all : on kubernetes a ConfigMap updated from git is remounted under the running
// pod within about a minute, so a change reaches the instance without rolling it - which
// is the whole point of declaring the configuration in git in the first place.
let lastApplied = { hash: null, at: null };
let lastFailure = { hash: null, error: null, at: null };

function hashOf(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * What the last apply and the last failed reload did, for the Status page. Deliberately
 * carries no part of the file itself : almost every value in it is a secret.
 */
export function getSeedState() {
  return {
    path: appConfig.configSeedPath || null,
    appliedAt: lastApplied.at,
    failure: lastFailure.at ? { at: lastFailure.at, error: lastFailure.error } : null,
  };
}

// Reset between tests. Not for production use : nothing in the application has any reason
// to forget what it has applied.
export function _resetSeedState() {
  lastApplied = { hash: null, at: null };
  lastFailure = { hash: null, error: null, at: null };
  mailSettingsWarned = false;
}

function recordFailure(hash, err, trigger) {
  const error = err.message || String(err);
  lastFailure = { hash, error, at: new Date().toISOString() };
  logger.error(`Config seed reload (${trigger}) failed, keeping the configuration already in force: ${error}`);
  return { status: "failed", error };
}

/**
 * Re-apply the seed under a running process.
 *
 * NEVER fatal, which is the one way this differs from the boot path. Refusing to start is
 * a safe failure - the old pod keeps serving under a rolling deployment and nothing has
 * changed anywhere. Exiting an instance that is already up, because a file it watches was
 * edited badly, would take the application down with no operator action at all - a typo in
 * git would be enough. So a failed reload keeps the configuration already in force, says so
 * in the log, and turns the Status page's seed row red.
 *
 * @param {object}  [opts]
 * @param {boolean} [opts.force]   Apply even if the file is unchanged (the API and SIGHUP).
 * @param {string}  [opts.trigger] Where the call came from, for the log line.
 * @returns {Promise<object>} `{status}`, one of :
 *   off       - CONFIG_SEED_PATH is not set, nothing to do
 *   unchanged - byte for byte what was applied last
 *   skipped   - broken, and unchanged since it last failed
 *   applied   - re-applied, with the summary
 *   failed    - threw ; the previous configuration is kept
 */
async function reloadSeedNow({ force = false, trigger = "poll" } = {}) {
  const seedPath = appConfig.configSeedPath;
  if (!seedPath) return { status: "off" };

  let raw;
  try {
    raw = fs.readFileSync(seedPath, "utf8");
  } catch (e) {
    // A file that has gone missing is a failed reload like any other. The instance keeps
    // running on what it already applied, which is exactly what the operator would want
    // while a ConfigMap is being remounted underneath it.
    return recordFailure(null, e, trigger);
  }

  const hash = hashOf(raw);
  if (!force) {
    if (hash === lastApplied.hash) return { status: "unchanged" };
    // The same broken content as last time. Re-reading it every tick would write an
    // identical error to the log for ever and could not end differently : the file has to
    // change, or somebody has to ask for it explicitly, before another attempt is worth
    // anything. The Status page keeps reporting it in the meantime, so it is not lost.
    if (hash === lastFailure.hash) return { status: "skipped", error: lastFailure.error };
  }

  logger.notice(`Config seed re-apply triggered (${trigger})`);
  try {
    const summary = await applySeedNow();
    return { status: "applied", summary };
  } catch (e) {
    return recordFailure(hash, e, trigger);
  }
}

/**
 * Applies the sections of a validated seed document.
 *
 * Args:
 *   doc (object): the document.
 *   summary (object): what was applied, filled in.
 *   opts (object): { dir (the seed file's folder : the files a section names beside it) }.
 */
async function applySections(doc, summary, opts = {}) {
  for (const section of listSections) {
    // an absent section behaves like an empty one, so deleting a block from the file
    // releases its records rather than freezing them for ever
    await applyListSection(section, doc[section.key] || { items: [] }, summary);
  }

  await ensureRepositoryClones(doc, summary);

  if (doc.ldap) {
    await applyLdap(doc.ldap, summary);
  } else {
    const res = await mysql.do("UPDATE AnsibleForms.`ldap` SET managed=0 WHERE managed=1");
    if (res.affectedRows > 0) summary.released.push("ldap");
  }

  if (doc.settings) {
    await applySettings(doc.settings, summary);
  } else {
    const res = await mysql.do("UPDATE AnsibleForms.`settings` SET managed=0 WHERE managed=1");
    if (res.affectedRows > 0) summary.released.push("settings");
  }

  if (doc.chat_assistant) {
    await applyChat(doc.chat_assistant, summary);
  } else {
    const res = await mysql.do("UPDATE AnsibleForms.`chat_settings` SET managed=0 WHERE managed=1");
    if (res.affectedRows > 0) summary.released.push("chat_assistant");
  }

  // the Appearance pages' (defaults, logo, icon, name, links), the MCP settings, the SSH key and
  // known hosts, the announcements, the disclaimer versions, the local groups and the users : read through the descriptors a
  // repository holding them uses (lib/repoObjects), made or changed, never managed nor deleted ;
  // the groups before the users, whose new local ones take the groups listing them
  const sections = [
    ...Object.keys(APPEARANCE_SECTIONS).map((key) => [key, key, key]),
    ["mcp", "mcp", "MCP"],
    ["ssh", "ssh", "SSH"],
    ["announcements", "announcements", "announcement"],
    ["disclaimer", "disclaimer", "disclaimer version"],
    ["groups", "groups", "group"],
    ["users", "users", "user"],
    // the approval delegations, after the users they name (lib/repoObjects/delegations.js)
    ["approval_delegations", "delegations", "approval delegation"],
  ];
  // the fields its Appearance and mcp sections declare are its own from now on (read only in the
  // app) ; one it no longer declares, or a section gone, released (lib/seedManaged.js)
  const heldReleased = await setSeedManagedFields(seedFieldsOf(doc));
  summary.released.push(...heldReleased.map(heldName));
  if (sections.some(([key]) => doc[key])) {
    const { default: RepoObjects } = await import("./repoObjects/index.js");
    const { declareSeedGroups } = await import("./repoObjects/groups.js");
    // the seed's groups' members : a new local user of its users takes the groups listing it
    declareSeedGroups(doc.groups?.items || []);
    try {
      for (const [key, type, label] of sections) {
        if (!doc[key]) continue;
        const done = await RepoObjects.applyDeclared(await RepoObjects.descriptorOf(type), doc[key].items || doc[key], opts);
        summary.created.push(...done.created.map((n) => `${label}:${n}`));
        summary.updated.push(...done.updated.map((n) => (n === type ? label : `${label}:${n}`)));
        summary.unchanged += done.unchanged;
      }
    } finally {
      declareSeedGroups([]);
    }
  }

}

// One entry per apply that changed something. Names only : never a declared value,
// which is very often a secret. A no-op apply writes nothing, so the trail stays
// meaningful instead of gaining a row per restart.
async function logApply(seedPath, summary, outcome) {
  const counts = {
    created: summary.created.length,
    updated: summary.updated.length,
    released: summary.released.length,
    pruned: summary.pruned.length,
    unchanged: summary.unchanged,
  };
  if (outcome === 'success') logger.notice(
    `Config seed applied: ${counts.created} created, ${counts.updated} updated, ` +
    `${counts.released} released, ${counts.pruned} pruned, ${counts.unchanged} unchanged`
  );

  // The seed runs at startup, outside any request, so the audit middleware never sees
  // it - without this a credential would change owner with no trace of who or why.
  if (counts.created || counts.updated || counts.released || counts.pruned) {
    await Audit.log({
      action: "seed.apply",
      outcome,
      targetType: "seed",
      target: seedPath,
      // The lists ARE the counts - spreading `counts` in as well only produced keys the
      // arrays then overwrote, so `created` read as a list and `created` as a number
      // silently vanished. `unchanged` has no list, so it stays a number.
      detail: {
        created: summary.created,
        updated: summary.updated,
        released: summary.released,
        pruned: summary.pruned,
        adopted: summary.adopted,
        recloned: summary.recloned,
        unchanged: counts.unchanged,
      },
    });
  }
}

export { listSections, applyListSection, applyLdap };
export default { applyConfigSeed, reloadConfigSeed, getSeedState };
