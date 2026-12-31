-- disable foreign key checks to avoid errors when creating tables
SET FOREIGN_KEY_CHECKS=0;
-- create the database if it does not exist
CREATE DATABASE /*!32312 IF NOT EXISTS*/`AnsibleForms` /*!40100 DEFAULT CHARACTER SET utf8 */;
-- use the database
USE `AnsibleForms`;
-- create groups table
DROP TABLE IF EXISTS `groups`;
CREATE TABLE `groups`(
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `description` varchar(250) DEFAULT NULL,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_AnsibleForms_groups_natural_key` (`name`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8;
-- create users table
DROP TABLE IF EXISTS `users`;
CREATE TABLE `users`(
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `username` varchar(255) NOT NULL,
  `password` varchar(255) NOT NULL,
  `email` varchar(255) NOT NULL,
  `description` varchar(250) DEFAULT NULL,
  `group_id` int(11) NOT NULL,
  -- an admin blocked its sign-in (lib/signInGate.js)
  `blocked` tinyint(4) NOT NULL DEFAULT 0,
  -- its latest sign-in (lib/signInGate.js), NULL until it signs in
  `last_login` datetime DEFAULT NULL,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uk_AnsibleForms_users_natural_key` (`username`),
    KEY `FK_users_group` (`group_id`),
    CONSTRAINT `FK_users_group` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8;
-- a local user's groups besides its first one (users.group_id)
DROP TABLE IF EXISTS `user_groups`;
CREATE TABLE `user_groups` (
  `user_id` int(11) NOT NULL,
  `group_id` int(11) NOT NULL,
    PRIMARY KEY (`user_id`,`group_id`),
    KEY `FK_user_groups_group` (`group_id`),
    CONSTRAINT `FK_user_groups_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `FK_user_groups_group` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create tokens table
DROP TABLE IF EXISTS `tokens`;
CREATE TABLE `tokens` (
  `username` varchar(250) NOT NULL,
  `username_type` varchar(10) NOT NULL,
  `refresh_token` text DEFAULT NULL,
  `timestamp` datetime NOT NULL DEFAULT current_timestamp(),
  `replaced_at` datetime DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create credentials table
DROP TABLE IF EXISTS `credentials`;
CREATE TABLE `credentials` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `user` varchar(250) DEFAULT NULL,
  `password` text DEFAULT NULL,
  `host` varchar(250) DEFAULT NULL,
  `port` int(11) DEFAULT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `secure` tinyint(4) DEFAULT NULL,
  `db_type` varchar(10) DEFAULT NULL,
  `db_name` varchar(255) DEFAULT NULL,  
  `is_database` tinyint(4) DEFAULT 1,
  `credential_type` varchar(20) DEFAULT NULL,
  -- a cyberark credential's client certificate and key (PEM) ; an ssh credential's private key
  -- (PEM or OpenSSH) is its client_key too, and key_passphrase its passphrase (both encrypted)
  `client_cert` text DEFAULT NULL,
  `client_key` text DEFAULT NULL,
  `key_passphrase` text DEFAULT NULL,
  -- an Entra ID credential's tenant (its user the client id, its password the client secret)
  `tenant_id` varchar(250) DEFAULT NULL,
  -- an Open ID credential's issuer (the provider's address)
  `issuer` varchar(500) DEFAULT NULL,
  -- an Entra ID or Open ID credential's redirect URL, as registered with its client (empty : the
  -- app's address and the type's callback path)
  `redirect_uri` varchar(1000) DEFAULT NULL,
  `token_header` varchar(100) DEFAULT NULL,
  -- a custom credential's type (credential_type custom, lib/credentialTypes.js) and its values by
  -- the type's fields, JSON maps : the plain ones, and the secret ones encrypted
  `custom_type` varchar(100) DEFAULT NULL,
  `inputs` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `secret_inputs` mediumtext DEFAULT NULL,
  -- the address of the one server a runner's or a secret store's credential logs in to
  `url` varchar(1000) DEFAULT NULL,
  -- an ldap credential's TLS : certificates not checked, the CA bundle (its servers are host, its
  -- client certificate client_cert) ; a runner's or a secret store's for its url
  `ignore_certs` tinyint(4) DEFAULT NULL,
  `ca_bundle` text DEFAULT NULL,
  -- the SHA-256 of the ca_bundle an inbound RTE's certificate was stored as : the RTE may replace
  -- the bundle only while it still has that digest (cleared when an admin changes the bundle)
  `rte_cert_sha256` varchar(64) DEFAULT NULL,
  `vault_path` varchar(500) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the secret store a credential reads its user and password from, and where in it
  `secret_store` varchar(250) DEFAULT NULL,
  `secret_ref` varchar(500) DEFAULT NULL,
  -- the credentials repository and the file (credentials/<file>.yaml) it comes from ; NULL for
  -- one kept in the app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_credentials_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create notification_channels table : where notifications go (Connections > Notifications) -
-- the SMTP servers (one of them active), Slack, Teams, Telegram and webhooks
-- keep in sync with create_notification_channels_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `notification_channels`;
CREATE TABLE `notification_channels` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- mail, slack, teams, telegram or webhook : which of the columns below it uses
  `type` varchar(20) NOT NULL DEFAULT 'mail',
  -- whether anything is sent to it
  `enabled` tinyint(4) DEFAULT 1,
  -- mail : the one the app sends its mail with (approval requests, job notifications)
  `is_active` tinyint(4) DEFAULT 0,
  -- mail : its host, port, TLS and from address, and an smtp credential of Connections >
  -- Credentials for the login (none for an open relay), or an entraid one for Microsoft 365
  `server` varchar(250) DEFAULT NULL,
  `port` int(11) DEFAULT NULL,
  `secure` tinyint(4) DEFAULT 0,
  `from_address` varchar(250) DEFAULT NULL,
  `credential` varchar(250) DEFAULT NULL,
  -- mail with an entraid credential : Microsoft Graph or SMTP with OAuth2 (graph, smtp)
  `send_through` varchar(20) DEFAULT NULL,
  -- slack, teams : the incoming webhook's address, a secret (encrypted, never shown)
  `webhook_url` text DEFAULT NULL,
  -- telegram : the chat it posts in, the Bot API's address (empty : api.telegram.org)
  `chat_id` varchar(250) DEFAULT NULL,
  `api_url` varchar(500) DEFAULT NULL,
  -- telegram : the bot token ; webhook : the bearer token - the password of an api credential
  `token_credential` varchar(250) DEFAULT NULL,
  -- slack : how it posts : webhook (an incoming webhook, webhook_url) or app (a Slack app : its bot
  -- token in token_credential, the channel's ID in chat_id, and the app-level token of its Socket
  -- Mode connection in app_token_credential, so Approve and Reject vote from Slack)
  `delivery` varchar(20) DEFAULT 'webhook',
  `app_token_credential` varchar(250) DEFAULT NULL,
  -- webhook : the address, method, extra headers (a JSON object), TLS check and the body (a
  -- JSON template)
  `url` varchar(1000) DEFAULT NULL,
  `method` varchar(10) DEFAULT NULL,
  `headers` text DEFAULT NULL,
  `verify_tls` tinyint(4) DEFAULT 1,
  `payload` text DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (notifications/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_notification_channels_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create syslog_servers table : the syslog servers the server log and the audit entries go to
-- keep in sync with create_syslog_servers_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `syslog_servers`;
CREATE TABLE `syslog_servers` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- where it listens : a host and port (udp, tcp, tls), or a socket path (unix)
  `host` varchar(250) DEFAULT NULL,
  `port` int(11) DEFAULT NULL,
  `protocol` varchar(20) NOT NULL DEFAULT 'udp4',
  `path` varchar(250) DEFAULT NULL,
  -- the lowest level of the server log it gets ; audit entries are always sent
  `level` varchar(20) NOT NULL DEFAULT 'info',
  -- BSD (RFC 3164) or 5424, the name it gives the app, the host it says lines come from
  `type` varchar(20) DEFAULT NULL,
  `app_name` varchar(100) DEFAULT NULL,
  `source` varchar(250) DEFAULT NULL,
  -- what it gets : the server log (log), the audit entries (audit), or both
  `receives` varchar(10) NOT NULL DEFAULT 'both',
  `enabled` tinyint(4) DEFAULT 1,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (syslog/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_syslog_servers_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the trace collectors each job's trace is sent to (Connections > Tracing)
-- keep in sync with create_trace_collectors_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `trace_collectors`;
CREATE TABLE `trace_collectors` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- where it listens (OTLP over http) : /v1/traces is added to it
  `url` varchar(500) NOT NULL,
  -- the credential of type tracing its token comes from
  `credential` varchar(250) DEFAULT NULL,
  -- the name its traces are listed under, ansibleforms when empty
  `service_name` varchar(100) DEFAULT NULL,
  -- the share of the jobs it gets, in percent
  `sample_percent` int(11) NOT NULL DEFAULT 100,
  `enabled` tinyint(4) DEFAULT 1,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file it comes from ; NULL for one kept in the app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_trace_collectors_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the labels beside the header's logo (Settings > Appearance > Labels)
-- (keep in sync with src/db/create_labels_table.sql)
DROP TABLE IF EXISTS `labels`;
CREATE TABLE `labels` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the text of the pill beside the logo (PRODUCTION, EU)
  `name` varchar(40) NOT NULL,
  -- its colour : one of the app's pill tones
  `color` varchar(20) NOT NULL DEFAULT 'grey',
  -- shown in the header, or kept hidden
  `enabled` tinyint(4) DEFAULT 1,
  -- its place among the labels, lowest first
  `position` int(11) NOT NULL DEFAULT 0,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (labels/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_labels_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create secret_stores table : HashiCorp Vault, CyberArk, ... (one row per store)
-- keep in sync with create_secret_stores_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `secret_stores`;
CREATE TABLE `secret_stores` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `type` varchar(20) NOT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `url` varchar(500) NOT NULL,
  `token` text DEFAULT NULL,
  -- a credential whose password is the token (a Vault), or that holds the AppID and client
  -- certificate and key (a CyberArk), instead of the store's own
  `credential` varchar(250) DEFAULT NULL,
  `namespace` varchar(250) DEFAULT NULL,
  `kv_version` tinyint(4) DEFAULT 2,
  `default_mount` varchar(250) DEFAULT NULL,
  `app_id` varchar(250) DEFAULT NULL,
  `client_cert` text DEFAULT NULL,
  `client_key` text DEFAULT NULL,
  `ignore_certs` tinyint(4) DEFAULT 0,
  `ca_bundle` text DEFAULT NULL,
  `cache_ttl_seconds` int(11) DEFAULT 60,
  `extra` text DEFAULT NULL,
  -- writing to it (Settings > Secret stores, Options) : a credential's secret typed in the app is
  -- written to the store on save (secrets/providers write), only below write_prefix
  `write_enabled` tinyint(4) DEFAULT 0,
  `write_prefix` varchar(250) DEFAULT NULL,
  -- a CyberArk's writes go through its PVWA (the CCP only reads) : its address, the credential
  -- of the API user it logs on as and how (cyberark, ldap, radius, windows), and the platform a
  -- new account gets ; write_prefix is then the safes it may write to
  `pvwa_url` varchar(500) DEFAULT NULL,
  `pvwa_credential` varchar(250) DEFAULT NULL,
  `pvwa_auth` varchar(20) DEFAULT NULL,
  `platform_id` varchar(250) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (secret-stores/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_secret_stores_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- create registries table : the container registries the EE images are pushed to and pulled
-- from (Connections > Registries), each naming the credential of type registry it logs in with
-- keep in sync with create_registries_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `registries`;
CREATE TABLE `registries` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `url` varchar(500) NOT NULL,
  `credential` varchar(250) DEFAULT NULL,
  `tls_verify` tinyint(4) DEFAULT 1,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_registries_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- create databases table : the databases forms query (Connections > Databases), each naming the
-- credential of type database it connects with
-- keep in sync with create_databases_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `databases`;
CREATE TABLE `databases` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `credential` varchar(250) NOT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_databases_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- keep in sync with create_runners_table.sql, which the upgrade patch uses
DROP TABLE IF EXISTS `runners`;
CREATE TABLE `runners` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `type` varchar(20) NOT NULL,
  `description` text DEFAULT NULL,
  `uri` varchar(500) NOT NULL,
  `token` text DEFAULT NULL,
  `username` varchar(250) DEFAULT NULL,
  `password` text DEFAULT NULL,
  `use_credentials` tinyint(4) DEFAULT 0,
  -- a credential of Connections > Credentials it signs in with ; its own token, user and password
  -- only while it has none
  `credential` varchar(250) DEFAULT NULL,
  `ignore_certs` tinyint(4) DEFAULT 0,
  `ca_bundle` text DEFAULT NULL,
  `is_default` tinyint(4) DEFAULT 0,
  `flavour` varchar(20) DEFAULT NULL,
  `project` varchar(255) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  `node_id` varchar(250) DEFAULT NULL,
  -- an RTE : database (deprecated), outbound (it dials the app) or inbound (the app dials it)
  `rte_mode` varchar(10) DEFAULT NULL,
  -- turned off, no job goes to it (it stays listed, its settings kept)
  `enabled` tinyint(4) DEFAULT 1,
  -- an RTE that asked to join and waits for an admin's approval : since when, and what it said
  -- of itself (host, address, mode, version, the fingerprint of its token)
  `pending` tinyint(4) DEFAULT 0,
  `pending_since` datetime DEFAULT NULL,
  `pending_info` text DEFAULT NULL,
  -- the SHA-256 of the ca_bundle its RTE's certificate was stored as (a runner without a
  -- credential) : cleared when an admin changes the bundle
  `rte_cert_sha256` varchar(64) DEFAULT NULL,
  -- a socket-mode RTE's settings, sent to it over its socket (rte/socket/settings.js) : the
  -- playbooks it runs at once, its job files cache in MB, transfer or local files, and how long
  -- a stop waits ; they win over the same variables on the RTE, used when one is empty
  `rte_max_jobs` int(11) DEFAULT NULL,
  `rte_cache_mb` int(11) DEFAULT NULL,
  `rte_files` varchar(10) DEFAULT NULL,
  `rte_drain_seconds` int(11) DEFAULT NULL,
  -- the image an AnsibleForms runner's container runs (the New runner wizard's Image step) : informational
  `rte_image` varchar(500) DEFAULT NULL,
  -- the image its jobs run in when their form names none, set on its runner page : a runner that
  -- runs each job in a container of its own only (lib/jobImages.js) ; none : its own RTE_IMAGE
  `rte_default_image` varchar(500) DEFAULT NULL,
  -- the version an AWX, an AAP, an Ascender, a Semaphore, a Rundeck or a Jenkins said it runs, and
  -- when : read by its connection test (Test connection, the status page), kept while it is unreachable
  `server_version` varchar(100) DEFAULT NULL,
  `server_version_at` datetime DEFAULT NULL,
  -- the runners repository and the file (runners/<file>.yaml) it comes from ; NULL for one kept
  -- in the app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_runners_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create ldap table
DROP TABLE IF EXISTS `ldap`;
CREATE TABLE `ldap` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- a directory's name : 'main' keeps the short names (ldap/<group>, the bare username) ; any
  -- other's members are named ldap/<name>/<group> and <name>/<user>
  `name` varchar(100) NOT NULL DEFAULT 'main',
  -- what it is, for the list and its page
  `description` varchar(250) DEFAULT NULL,
  -- the order a bare username is looked up in, the lowest first
  `position` int(11) NOT NULL DEFAULT 1,
  -- the sign-in domains (user@domain) that go straight to this directory, comma separated
  `domains` varchar(1000) DEFAULT NULL,
  -- one or more servers, comma separated : the next one when one cannot be reached
  `server` varchar(250) DEFAULT NULL,
  `port` int(11) DEFAULT NULL,
  `ignore_certs` tinyint(4) DEFAULT NULL,
  `enable_tls` tinyint(4) DEFAULT NULL,
  `cert` text DEFAULT NULL,
  `ca_bundle` text DEFAULT NULL,
  `bind_user_dn` varchar(250) DEFAULT NULL,
  `bind_user_pw` text DEFAULT NULL,
  -- a credential of Connections > Credentials to bind with instead of the user and password above
  `credential` varchar(250) DEFAULT NULL,
  `search_base` varchar(250) DEFAULT NULL,
  `username_attribute` varchar(250) DEFAULT NULL,
  `groups_search_base` varchar(250) DEFAULT NULL,
  `groups_attribute` varchar(250) DEFAULT NULL,
  `group_class` varchar(250) DEFAULT NULL,
  `group_member_attribute` varchar(250) DEFAULT NULL,
  `group_member_user_attribute` varchar(250) DEFAULT NULL,
  `mail_attribute` varchar(250) DEFAULT NULL,
  `groupfilter` varchar(250) DEFAULT NULL,
  `enable` tinyint(4) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (ldap/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create chat_settings table : the model provider of the chat assistant (one row)
DROP TABLE IF EXISTS `chat_settings`;
CREATE TABLE `chat_settings` (
  `provider` varchar(20) DEFAULT NULL,
  `api_key` text DEFAULT NULL,
  `base_url` varchar(500) DEFAULT NULL,
  `model` varchar(200) DEFAULT NULL,
  `max_turns` int(11) DEFAULT 20,
  `max_tool_rounds` int(11) DEFAULT 6,
  `timeout_seconds` int(11) DEFAULT 60,
  `allow_job_status` tinyint(4) DEFAULT 1,
  `auth_type` varchar(20) DEFAULT NULL,
  `api_version` varchar(50) DEFAULT NULL,
  `request_user` varchar(100) DEFAULT NULL,
  `extra_headers` text DEFAULT NULL,
  `ignore_certs` tinyint(4) DEFAULT 0,
  -- an api credential whose password is the key, instead of api_key
  `credential` varchar(250) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create job_output and jobs tables
DROP TABLE IF EXISTS `job_output`;
DROP TABLE IF EXISTS `jobs`;
CREATE TABLE `jobs` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `form` varchar(250) DEFAULT NULL,
  `target` varchar(250) DEFAULT NULL,
  `status` varchar(20) DEFAULT NULL,
  `start` datetime NOT NULL DEFAULT current_timestamp(),
  `end` datetime DEFAULT NULL,
  `user` varchar(250) DEFAULT NULL,
  `user_type` varchar(10) DEFAULT NULL,
  `job_type` varchar(20) DEFAULT NULL,
  `abort_requested` tinyint(4) DEFAULT NULL,
  `extravars` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `credentials` mediumtext DEFAULT NULL,
  `notifications` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `step` varchar(250) DEFAULT NULL,
  `parent_id` int(11) DEFAULT NULL,
  `awx_id` int(11) DEFAULT NULL,
  `awx_artifacts` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `awx_workflow` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- added by a patch on an existing install ; keep both paths in sync (schema.model.js)
  `raw_form_data` longtext DEFAULT NULL,
  `pid` int(11) DEFAULT NULL,
  `host` varchar(255) DEFAULT NULL,
  `runner` varchar(250) DEFAULT NULL,
  -- what that runner was when the job ran (awx, aap, ascender, semaphore, rundeck, jenkins, rte)
  `runner_kind` varchar(20) DEFAULT NULL,
  -- its address in that product's web UI (an AWX job's page, a Jenkins build's console ...),
  -- kept so a runner removed or renamed later leaves the link (lib/runnerJobLinks.js)
  `runner_job_url` varchar(1000) DEFAULT NULL,
  -- the image the job ran in, on a runner that runs each job in a container of its own (lib/jobImages.js)
  `image` varchar(500) DEFAULT NULL,
  `job_log` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a job that ended needing attention (status 'warning') : why, and what to follow up (lib/jobAttention.js)
  `status_message` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status_detail` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `tracker` varchar(250) DEFAULT NULL,
  -- a workflow job of the designer's : the hash of the workflow it ran, so a relaunch from its
  -- failed node runs only while the workflow is the same (models/workflowRun.js)
  `workflow_hash` varchar(80) DEFAULT NULL,
  -- the stored job it was launched from (lib/storedJobUse.js) ; NULL when none. No foreign key :
  -- a stored job deleted later leaves its id, and the job page then names none
  `stored_job_id` int(11) DEFAULT NULL,
  -- the schedule that started it (models/schedule.model.js launch) ; NULL when none. No foreign
  -- key : a schedule removed later leaves its id
  `schedule_id` int(11) DEFAULT NULL,
  -- a pause asked of a running workflow or playbook job, not answered yet (Job.pause) : it stops
  -- after its current node or task, and who asked it (models/job.model.js)
  `pause_requested` tinyint(4) DEFAULT 0,
  `paused_by` varchar(250) DEFAULT NULL,
  -- when it stopped, paused : the pause time limit counts from here (JOB_PAUSE_MAX_HOURS)
  `paused_at` datetime DEFAULT NULL,
  -- the seconds it was paused before it ran again : left out of its duration
  `paused_seconds` int(11) NOT NULL DEFAULT 0,
  -- when it was handed to its AnsibleForms runner or builder (UTC), and the seconds until one took it
  -- (runners/common.js) ; NULL for the others, and until one takes it
  `queued_at` datetime DEFAULT NULL,
  `waited_seconds` int(11) DEFAULT NULL,
  -- a paused workflow job : who launched it and what of its form its run reads, so a resume on
  -- any node runs it on (models/workflowRun.js) : JSON
  `pause_state` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a playbook (job_type ansible, every one since 7.10.0) : its RTE records checkpoints (job_checkpoints), and
  -- it resumes from them when its process is gone (Job.resume)
  `resumable` tinyint(4) DEFAULT 0,
  -- it ran in check mode (--check, job_type check, dry run) : the jobs list and its page say so
  `check_mode` tinyint(4) DEFAULT 0,
  -- its OpenTelemetry trace (lib/tracing.js) ; NULL when it has none
  `trace_id` char(32) DEFAULT NULL,
  -- when a sweep abandoned it (UTC), and whether its notification was sent (Job.notifyAbandoned)
  `abandoned_at` datetime DEFAULT NULL,
  `abandoned_notified` tinyint(4) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  -- the retention sweep selects on (parent_id, status, end) ; without this it full
  -- scans the largest table in the schema on every batch. Keep in sync with the
  -- patch in schema.model.js that adds it to an existing install.
  KEY `idx_jobs_retention` (`parent_id`, `status`, `end`),
  -- a stored job's Runs tab selects its jobs on it (Job.findAll) ; the same patch adds it to an
  -- existing install
  KEY `idx_jobs_stored_job` (`stored_job_id`),
  -- a schedule's Runs tab selects its jobs on it (Job.findAll) ; the same patch adds it to an
  -- existing install
  KEY `idx_jobs_schedule` (`schedule_id`),
  -- the observability reads the jobs of a period, and the first one kept, on it (lib/insights.js) ; the
  -- same patch adds it to an existing install
  KEY `idx_jobs_start` (`start`)
) ENGINE=InnoDB AUTO_INCREMENT=47 DEFAULT CHARSET=utf8;
CREATE TABLE `job_output` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `output` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `timestamp` datetime NOT NULL DEFAULT current_timestamp(),
  `output_type` varchar(10) NOT NULL,
  `job_id` int(11) NOT NULL,
  `order` int(11) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `FK_job_output_jobs` (`job_id`),
  CONSTRAINT `FK_job_output_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=1650 DEFAULT CHARSET=utf8;
-- create settings table
DROP TABLE IF EXISTS `settings`;
CREATE TABLE `settings` (
  `encryption_check` text DEFAULT NULL,
  `url` varchar(250) DEFAULT NULL,
  `config_yaml` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `logo` longtext DEFAULT NULL,
  -- the website icon (browser tab), a data url ; NULL : the bundled one
  `favicon` longtext DEFAULT NULL,
  -- Settings > Appearance : the name in the browser tab and on the sign-in page,
  -- the label beside the logo (PRODUCTION) and its colour, an announcement under the header
  -- until a date, the forms list's view and the time zone for everyone
  `app_name` varchar(100) DEFAULT NULL,
  `env_label` varchar(40) DEFAULT NULL,
  `env_label_show` tinyint(4) NOT NULL DEFAULT 1,
  `env_label_color` varchar(20) DEFAULT NULL,
  `banner_show` tinyint(4) NOT NULL DEFAULT 1,
  `disclaimer_enabled` tinyint(4) NOT NULL DEFAULT 0,
  -- the disclaimer version users accept, Restore's choice ; none : the latest
  `disclaimer_version` int(11) DEFAULT NULL,
  -- the fields the config seed's defaults, logo, icon, name, links and mcp sections declare (JSON
  -- list) : read only in the app (lib/seedManaged.js)
  `seed_managed_fields` text DEFAULT NULL,
  `forms_view` varchar(10) DEFAULT NULL,
  `default_timezone` varchar(64) DEFAULT NULL,
  `default_date_format` varchar(20) DEFAULT NULL,
  -- the left menus' width for whoever has not dragged their own, in rem (Settings > Appearance > Defaults)
  `default_menu_width` decimal(4,1) DEFAULT NULL,
  -- the header's own links (Settings > Appearance > Links), as JSON
  `header_links` text DEFAULT NULL,
  `config_source` varchar(20) DEFAULT NULL,
  `default_language` varchar(5) DEFAULT NULL,
  `default_theme` varchar(10) DEFAULT NULL,
  `default_theme_color` varchar(7) DEFAULT NULL,
  `vault_env_imported_at` datetime DEFAULT NULL,
  `syslog_env_imported_at` datetime DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- oauth2 providers table
USE `AnsibleForms`;
DROP TABLE IF EXISTS `oauth2_providers`;
CREATE TABLE `oauth2_providers` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `provider` VARCHAR(50) NOT NULL, -- e.g., 'azuread', 'oidc', 'google', 'github'
  `name` VARCHAR(100) DEFAULT NULL, -- required name for the provider
  `description` VARCHAR(250) DEFAULT NULL, -- optional description for the provider
  `issuer` TEXT DEFAULT NULL,
  -- added by a patch on an existing install ; keep both paths in sync (schema.model.js)
  `tenant_id` TEXT DEFAULT NULL,
  `client_id` TEXT DEFAULT NULL,
  `client_secret` TEXT DEFAULT NULL,
  -- a credential of Connections > Credentials : its user the client id, its password the secret
  `credential` VARCHAR(250) DEFAULT NULL,
  `enable` TINYINT(4) DEFAULT NULL,
  -- the login page goes straight to it (one provider at most)
  `auto_login` tinyint(4) DEFAULT 0,
  `groupfilter` VARCHAR(250) DEFAULT NULL,
  `redirect_uri` TEXT DEFAULT NULL,
  `scope` TEXT DEFAULT NULL,
  `auth_url` TEXT DEFAULT NULL,
  `token_url` TEXT DEFAULT NULL,
  `userinfo_url` TEXT DEFAULT NULL,
  -- a JWT authentication provider's (#1619) : the audience its tokens are issued for, the claims
  -- that name the user and its groups (its issuer : issuer)
  `audience` TEXT DEFAULT NULL,
  `username_claim` VARCHAR(250) DEFAULT NULL,
  `groups_claim` VARCHAR(250) DEFAULT NULL,
  `extra` JSON DEFAULT NULL, -- for any additional provider-specific config
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (sso/<file>.yaml) it comes from ; NULL for one kept in the
  -- app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  UNIQUE KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create repositories table
DROP TABLE IF EXISTS `repositories`;
CREATE TABLE `repositories` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `user` varchar(250) DEFAULT NULL,
  `password` text DEFAULT NULL,
  `uri` varchar(250) DEFAULT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `use_for_forms` tinyint(4) DEFAULT NULL,
  `use_for_playbooks` tinyint(4) DEFAULT NULL,
  -- added by a patch on an existing install ; keep both paths in sync (schema.model.js)
  `branch` varchar(250) DEFAULT NULL,
  -- the folder of it read as its root (dev, envs/prod) ; NULL : the whole repository
  -- (models/repo.model.js folderOf)
  `path` varchar(250) DEFAULT NULL,
  -- the Config usage of before 7.8.0 : split into the three below by a patch, no longer read
  `use_for_config` tinyint(4) DEFAULT 0,
  -- the roles, the categories and the constants, each from its own file (lib/configKeys.js)
  `use_for_roles` tinyint(4) DEFAULT 0,
  `use_for_categories` tinyint(4) DEFAULT 0,
  `use_for_constants` tinyint(4) DEFAULT 0,
  -- the workflows the designer builds (one repository only)
  `use_for_workflows` tinyint(4) DEFAULT 0,
  -- the EE images a builder builds (runner_execution_environments:), any number of repositories
  `use_for_rte` tinyint(4) DEFAULT 0,
  -- the credential types of the custom credentials (lib/credentialTypes.js)
  `use_for_credential_types` tinyint(4) DEFAULT 0,
  -- the inventories the playbook forms name (inventory: <name>)
  `use_for_inventories` tinyint(4) DEFAULT 0,
  -- the schedules in its schedules folder, one per file (models/scheduleRepo.model.js)
  `use_for_schedules` tinyint(4) DEFAULT 0,
  -- the objects it holds, one YAML file each in the type's folder (lib/repoObjects) ; one
  -- repository at most per type
  `use_for_repositories` tinyint(4) DEFAULT 0,
  `use_for_credentials` tinyint(4) DEFAULT 0,
  `use_for_secret_stores` tinyint(4) DEFAULT 0,
  `use_for_registries` tinyint(4) DEFAULT 0,
  `use_for_databases` tinyint(4) DEFAULT 0,
  `use_for_runners` tinyint(4) DEFAULT 0,
  `use_for_notifications` tinyint(4) DEFAULT 0,
  `use_for_sso` tinyint(4) DEFAULT 0,
  `use_for_ldap` tinyint(4) DEFAULT 0,
  `use_for_syslog` tinyint(4) DEFAULT 0,
  `use_for_tracing` tinyint(4) DEFAULT 0,
  `use_for_chat_assistant` tinyint(4) DEFAULT 0,
  `use_for_mcp` tinyint(4) DEFAULT 0,
  `use_for_ssh` tinyint(4) DEFAULT 0,
  -- the local groups and their members, the users (local, LDAP and SSO)
  `use_for_groups` tinyint(4) DEFAULT 0,
  `use_for_users` tinyint(4) DEFAULT 0,
  `use_for_disclaimer` tinyint(4) DEFAULT 0,
  `use_for_defaults` tinyint(4) DEFAULT 0,
  `use_for_logo` tinyint(4) DEFAULT 0,
  `use_for_icon` tinyint(4) DEFAULT 0,
  `use_for_name` tinyint(4) DEFAULT 0,
  `use_for_links` tinyint(4) DEFAULT 0,
  `use_for_labels` tinyint(4) DEFAULT 0,
  `use_for_delegations` tinyint(4) DEFAULT 0,
  `use_for_announcements` tinyint(4) DEFAULT 0,
  `use_for_general` tinyint(4) DEFAULT 0,
  `credential` varchar(250) DEFAULT NULL,
  `cron` varchar(50) DEFAULT NULL,
  `status` varchar(50) DEFAULT NULL,
  -- who holds the status='running' claim and since when (models/repository.model.js claim)
  `claim_node` varchar(250) DEFAULT NULL,
  `claim_since` datetime DEFAULT NULL,
  `pull_output` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `push_output` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- when the last pull (or clone, reset) and the last push ended, worked or not
  `pulled_at` datetime DEFAULT NULL,
  `pushed_at` datetime DEFAULT NULL,
  -- how the last pull (or clone, reset) and the last push ended (success, failed), each
  -- 'running' while it runs ; status is the lock (models/repository.model.js claim), else the
  -- last pull's
  `pull_status` varchar(50) DEFAULT NULL,
  `push_status` varchar(50) DEFAULT NULL,
  `head` varchar(50) DEFAULT NULL,    
  `rebase_on_start` tinyint(4) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repositories repository and its file (repositories.yaml) it comes from ; NULL for one kept
  -- in the app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_repositories_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
-- create schedule table
DROP TABLE IF EXISTS `schedule`;
CREATE TABLE `schedule` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `cron` VARCHAR(50) DEFAULT NULL,
  `form` VARCHAR(255) DEFAULT NULL,
  `status` VARCHAR(50) DEFAULT NULL,
  `last_run` DATETIME DEFAULT NULL,
  `state` VARCHAR(50) DEFAULT NULL,
  -- turned off, its cron or one time run does not fire (Run now still does) ; its settings kept
  `enabled` TINYINT(4) DEFAULT 1,
  -- who launches it (state='running') and since when (models/schedule.model.js launch)
  `claim_node` varchar(250) DEFAULT NULL,
  `claim_since` datetime DEFAULT NULL,
  `queue_id` INT DEFAULT 0,  
  `extra_vars` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `output` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- added by a patch on an existing install ; keep both paths in sync (schema.model.js)
  -- the moment of its one run ; NULL for one timed by its cron or rrule
  `one_time_run` datetime DEFAULT NULL,
  -- the user a planned job ("Run later") runs as ; NULL for an admin-level schedule
  `owner` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a planned job's raw field values, for the launch validation when it fires
  `raw_form_data` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- what it is for, in a few words
  `description` TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- timed by an iCal rrule instead of a cron or a one time run
  `rrule` TEXT DEFAULT NULL,
  -- the schedules repository and the file (schedules/<file>.yaml) it comes from ; NULL for one
  -- kept in the app only
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  -- its file's prompts as the reserved extra vars a job reads (__limit__, __tags__ ...), JSON
  `launch_options` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the stored job a planned job's values came from (lib/storedJobUse.js) : its last use is
  -- written when the run fires ; NULL for a schedule, which keeps its own copy of the values
  `stored_job_id` int(11) DEFAULT NULL,
  -- how it ends (lib/scheduleEnd.js) : never, on a date (end_at) or after a number of runs
  -- (end_count) ; then turned off or removed (end_action). A one-time run has none
  `ends` VARCHAR(10) NOT NULL DEFAULT 'never',
  `end_at` DATETIME DEFAULT NULL,
  `end_count` INT DEFAULT NULL,
  `end_action` VARCHAR(10) NOT NULL DEFAULT 'disable',
  -- the jobs it started (jobs.schedule_id), counted toward end_count
  `run_count` INT NOT NULL DEFAULT 0,
  -- a one-time run removed after it started its job ; else turned off and kept
  `remove_after_run` TINYINT(4) NOT NULL DEFAULT 1,
  UNIQUE KEY `uk_schedule_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- create audit table (append only : there is no update or delete path for a row,
-- only the retention sweep. Keep in sync with src/db/create_audit_table.sql, which
-- is what the patch for existing installs runs)
DROP TABLE IF EXISTS `audit`;
CREATE TABLE `audit` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `actor` VARCHAR(255) DEFAULT NULL,
  `actor_type` VARCHAR(20) DEFAULT NULL,
  `ip` VARCHAR(45) DEFAULT NULL,
  `action` VARCHAR(64) NOT NULL,
  `target_type` VARCHAR(64) DEFAULT NULL,
  `target` VARCHAR(255) DEFAULT NULL,
  `outcome` VARCHAR(16) NOT NULL,
  `detail` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_actor` (`actor`, `created_at`),
  KEY `idx_audit_action` (`action`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- default values are created at startup

-- stored jobs
-- This table used to be created only by a patch, which meant this file left its rows
-- behind while dropping everything they refer to (forms, users) - and a fresh install
-- with a grant that allows CREATE but not ALTER never got the table at all.
DROP TABLE IF EXISTS `stored_jobs`;
CREATE TABLE `stored_jobs` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT DEFAULT NULL,
  `form_name` VARCHAR(255) NOT NULL,
  `username` VARCHAR(255) NOT NULL,
  `form_data` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `expires_at` DATETIME DEFAULT NULL,
  `visibility` VARCHAR(10) NOT NULL DEFAULT 'private',
  -- when a job was last launched from it (lib/storedJobUse.js) ; NULL until the first one
  `last_used_at` DATETIME DEFAULT NULL,
  -- removed once unused for this many days (lib/storedJobExpiry.js) ; NULL follows the setting
  `unused_days` INT DEFAULT NULL,
  -- whether its values were stored without passwords (lib/storedJobValues.js) ; 0 for one from before, until it is cleaned
  `passwords_removed` tinyint(4) NOT NULL DEFAULT 0,
  UNIQUE KEY `uk_user_form_name` (`username`, `form_name`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the processes on this database (lib/nodes.js), what changed between them
-- (lib/epochs.js) and the designer lock (models/lock.model.js). Keep in sync with
-- create_nodes_table.sql, create_cache_epochs_table.sql and create_designer_lock_table.sql.
DROP TABLE IF EXISTS `nodes`;
CREATE TABLE `nodes` (
  `id` varchar(250) NOT NULL,
  `role` varchar(20) DEFAULT NULL,
  `version` varchar(50) DEFAULT NULL,
  `started_at` datetime DEFAULT NULL,
  `last_seen` datetime DEFAULT NULL,
  `is_worker` tinyint(4) DEFAULT 0,
  `info` text DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `cache_epochs`;
CREATE TABLE `cache_epochs` (
  `name` varchar(64) NOT NULL,
  `version` bigint(20) NOT NULL DEFAULT 0,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `designer_lock`;
CREATE TABLE `designer_lock` (
  `id` tinyint(4) NOT NULL,
  `data` mediumtext DEFAULT NULL,
  `created` datetime DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- failed logins, by account (user:<name>) and by address (ip:<address>) : lib/loginThrottle.js
-- (keep in sync with src/db/create_login_failures_table.sql, the patch for existing installs)
DROP TABLE IF EXISTS `login_failures`;
CREATE TABLE `login_failures` (
  `key` varchar(300) NOT NULL,
  `failures` int NOT NULL DEFAULT 0,
  `first_at` datetime NOT NULL,
  `locked_until` datetime DEFAULT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- revoked tokens : logouts and password changes : lib/tokenRevocation.js
-- (keep in sync with src/db/create_token_revocations_table.sql)
DROP TABLE IF EXISTS `token_revocations`;
CREATE TABLE `token_revocations` (
  `key` varchar(300) NOT NULL,
  `revoked_before` bigint DEFAULT NULL,
  `expires_at` datetime NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the LDAP and SSO users seen at sign-in : models/directoryUser.model.js
-- (keep in sync with src/db/create_directory_users_table.sql)
DROP TABLE IF EXISTS `directory_users`;
CREATE TABLE `directory_users` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `type` varchar(20) NOT NULL,
  `username` varchar(250) NOT NULL,
  `external_id` varchar(250) DEFAULT NULL,
  `display_name` varchar(250) DEFAULT NULL,
  `email` varchar(250) DEFAULT NULL,
  `groups` longtext DEFAULT NULL,
  `roles` longtext DEFAULT NULL,
  `first_seen` datetime DEFAULT NULL,
  `last_login` datetime DEFAULT NULL,
  `blocked` tinyint(4) NOT NULL DEFAULT 0,
  -- what the user is, as an admin or its repository entry says
  `description` varchar(250) DEFAULT NULL,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_directory_users_type_username` (`type`, `username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the patches applied, and by which release : models/schema.model.js
-- (keep in sync with src/db/create_schema_migrations_table.sql)
DROP TABLE IF EXISTS `schema_migrations`;
CREATE TABLE `schema_migrations` (
  `name` varchar(64) NOT NULL,
  `version` varchar(32) NOT NULL,
  `applied_at` datetime NOT NULL,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the announcements under the header : models/announcement.model.js
-- (keep in sync with src/db/create_announcements_table.sql)
DROP TABLE IF EXISTS `announcements`;
CREATE TABLE `announcements` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `message` varchar(500) NOT NULL,
  `level` varchar(10) NOT NULL DEFAULT 'info',
  `enabled` tinyint(4) NOT NULL DEFAULT 1,
  `start_at` datetime DEFAULT NULL,
  `end_at` datetime DEFAULT NULL,
  `created_by` varchar(250) DEFAULT NULL,
  `created_at` datetime NOT NULL,
  -- its name : a seed's or a repository's announcement is found again by it ; none for one made
  -- in the app until a repository writes it
  `name` varchar(100) DEFAULT NULL,
  -- the repository and the file (announcements/<file>.yaml) it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the disclaimer's versions and who accepted them : models/disclaimer.model.js
-- (keep in sync with src/db/create_disclaimer_tables.sql)
DROP TABLE IF EXISTS `disclaimer_versions`;
CREATE TABLE `disclaimer_versions` (
  `version` int(11) NOT NULL,
  `title` varchar(200) NOT NULL,
  `text` mediumtext NOT NULL,
  `checkbox_label` varchar(200) NOT NULL,
  `created_by` varchar(250) DEFAULT NULL,
  `created_at` datetime NOT NULL,
  -- the repository and the file (disclaimer/<file>.yaml) it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
DROP TABLE IF EXISTS `disclaimer_acceptances`;
CREATE TABLE `disclaimer_acceptances` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `username` varchar(250) NOT NULL,
  `user_type` varchar(20) NOT NULL,
  `version` int(11) NOT NULL,
  `accepted_at` datetime NOT NULL,
  `ip` varchar(64) DEFAULT NULL,
  `user_agent` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_disclaimer_acceptances_user_version` (`username`, `user_type`, `version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the API tokens issued : models/apiToken.model.js
-- (keep in sync with src/db/create_api_tokens_table.sql)
DROP TABLE IF EXISTS `api_tokens`;
CREATE TABLE `api_tokens` (
  `sid` varchar(64) NOT NULL,
  `username` varchar(250) NOT NULL,
  `username_type` varchar(20) NOT NULL,
  `name` varchar(100) DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `expires_at` datetime NOT NULL,
  `last_used_at` datetime DEFAULT NULL,
  PRIMARY KEY (`sid`),
  KEY `idx_api_tokens_user` (`username_type`, `username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the RTE over a WebSocket (rte/socket) : the app node holding each runner's socket
-- (keep in sync with src/db/create_runner_leases_table.sql, the patch for existing installs)
DROP TABLE IF EXISTS `runner_leases`;
CREATE TABLE `runner_leases` (
  -- the runner whose socket is held (its name under Connections > Runners)
  `runner` varchar(250) NOT NULL,
  -- the app node holding it (lib/role.js nodeId) : only that node sends the runner its jobs
  `node_id` varchar(250) NOT NULL,
  -- renewed while the node holds the socket ; past it another node may take it over
  `expires_at` datetime NOT NULL,
  -- outbound (the RTE dialed in) or inbound (this node dialed the RTE)
  `direction` varchar(10) NOT NULL,
  -- the RTE on the other end (its node id) and what it said : version, contract, ansible,
  -- capacity, files mode (JSON) - any app node reads it for the Runners and Status pages
  `rte_id` varchar(250) DEFAULT NULL,
  `info` text DEFAULT NULL,
  PRIMARY KEY (`runner`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the runners and the builders, hour by hour (models/runnerHour.model.js ; keep in sync with
-- src/db/create_runner_hours_table.sql)
DROP TABLE IF EXISTS `runner_hours`;
CREATE TABLE `runner_hours` (
  -- one row per hour (its start, UTC) and runner or builder : its jobs, minute by minute
  `hour` datetime NOT NULL,
  -- runners or builders ; an empty name for all of them together
  `kind` varchar(10) NOT NULL,
  `runner` varchar(250) NOT NULL,
  -- how many minutes were measured in it, and the jobs that ran in each added up
  `minutes` int(11) NOT NULL,
  `running_sum` double NOT NULL,
  -- the most that ran at once, and when
  `running_highest` int(11) NOT NULL,
  `running_highest_at` datetime NOT NULL,
  -- the most that waited for a slot at once, and the minutes one waited
  `waiting_highest` int(11) NOT NULL,
  `waiting_minutes` int(11) NOT NULL,
  -- the minutes it was not connected ; NULL for one that is not followed (no socket)
  `down_minutes` int(11) DEFAULT NULL,
  -- its slots, as it last said ; NULL without a limit or when not known
  `max_jobs` int(11) DEFAULT NULL,
  -- its last minute : several nodes count the same, the first one's is kept
  `last_at` datetime NOT NULL,
  PRIMARY KEY (`hour`, `kind`, `runner`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- the last answer of the runners asked over the network, shared by the controller nodes
-- (keep in sync with src/db/create_runner_checks_table.sql)
DROP TABLE IF EXISTS `runner_checks`;
CREATE TABLE `runner_checks` (
  -- the runner asked over the network whether it answers (lib/topology.js) : AWX, Jenkins ...
  `runner_id` int(11) NOT NULL,
  -- the SHA-256 of what it was asked with (its address, credential ...) : changed, it is asked again
  `check_key` char(64) NOT NULL,
  -- when it was last asked : the controller node that sets it asks, the others read its answer
  `asked_at` datetime NOT NULL,
  -- what it answered, or why it did not (JSON) ; NULL until its first answer
  `result` text DEFAULT NULL,
  -- when it last answered ; of a runner with a socket, when that was last up (runners/rteHub.js)
  `seen_at` datetime DEFAULT NULL,
  PRIMARY KEY (`runner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the join tokens an RTE adds itself as a runner with (Connections > Runners)
-- (keep in sync with src/db/create_runner_join_tokens_table.sql)
DROP TABLE IF EXISTS `runner_join_tokens`;
CREATE TABLE `runner_join_tokens` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- what it is for, as the admin named it (dmz-runners)
  `name` varchar(100) NOT NULL,
  -- the token's SHA-256 : the token itself is shown once, when it is made
  `token_hash` char(64) NOT NULL,
  -- the first characters, so a list can tell the tokens apart
  `prefix` varchar(16) NOT NULL,
  `created_by` varchar(250) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  -- after this it adds no runner any more ; NULL : never
  `expires_at` datetime DEFAULT NULL,
  -- how many runners may join with it ; NULL : any number
  `max_uses` int(11) DEFAULT NULL,
  `uses` int(11) NOT NULL DEFAULT 0,
  `last_used_at` datetime DEFAULT NULL,
  -- revoked by an admin : refused from then on
  `revoked` tinyint(4) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_runner_join_tokens_hash` (`token_hash`),
  UNIQUE KEY `uk_runner_join_tokens_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- a playbook's structured events (the af_events callback plugin) : the job page's grid and recap
-- (keep in sync with src/db/create_job_events_table.sql ; it references jobs, created above)
DROP TABLE IF EXISTS `job_events`;
CREATE TABLE `job_events` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  -- its place among the job's events, from 1 (the af_events callback plugin's order)
  `order` int(11) NOT NULL,
  -- play, task, ok, changed, failed, skipped, unreachable, ignored or stats
  `type` varchar(20) NOT NULL,
  `play` varchar(500) DEFAULT NULL,
  `task` varchar(500) DEFAULT NULL,
  `host` varchar(250) DEFAULT NULL,
  -- seconds the host took on the task (a host result)
  `duration` decimal(10,3) DEFAULT NULL,
  -- when it happened, as the playbook saw it (unix seconds)
  `time` decimal(14,3) DEFAULT NULL,
  -- the result's message and fields, or the recap's counts : JSON, masked as the output
  `data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a host's or a loop item's whole result, as its details show it (a click on its output line) :
  -- JSON, masked as the output ; read one at a time, never with the list
  `result` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_job_events_order` (`job_id`, `order`),
  CONSTRAINT `FK_job_events_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- a workflow job's nodes as they ended : their status and what they pass on, so a relaunch
-- from the failed node carries the others over (models/workflowRun.js)
-- a resumable playbook's checkpoints (lib/jobCheckpoints.js) : per host its facts and the variables
-- it registered or set, and the playbook's progress (its first unfinished task) ; deleted when the
-- job ends (keep in sync with src/db/create_job_checkpoints_table.sql ; it references jobs)
DROP TABLE IF EXISTS `job_checkpoints`;
CREATE TABLE `job_checkpoints` (
  `job_id` int(11) NOT NULL,
  -- the host it is of ('' : the playbook's own, its progress)
  `host` varchar(255) NOT NULL DEFAULT '',
  -- facts (a host's fact cache), var (a registered result, a set_fact, an include_vars) or progress
  `kind` varchar(16) NOT NULL,
  -- the variable's name (a var) ; '' for the others
  `name` varchar(255) NOT NULL DEFAULT '',
  -- its value as JSON, encrypted (a progress : plain JSON, task names only)
  `value` longtext DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`job_id`, `host`, `kind`, `name`),
  CONSTRAINT `FK_job_checkpoints_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- the disk the app writes to, day by day (models/diskUsage.model.js ; keep in sync with
-- src/db/create_disk_usage_table.sql)
DROP TABLE IF EXISTS `disk_usage`;
CREATE TABLE `disk_usage` (
  -- one row a day : how full the disk was when last measured in it, at the database's calendar
  `day` date NOT NULL,
  `total_bytes` bigint(20) NOT NULL,
  `used_bytes` bigint(20) NOT NULL,
  PRIMARY KEY (`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the persistent folders, day by day (models/diskUsage.model.js ; keep in sync with
-- src/db/create_folder_usage_table.sql)
DROP TABLE IF EXISTS `folder_usage`;
CREATE TABLE `folder_usage` (
  -- one row a day : the persistent folders as last measured in it, at the database's calendar
  `day` date NOT NULL,
  -- what lib/storage.js measured, as JSON : [{ name, path, bytes, files, changedAt, ... }]
  `folders` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the processor, the memory and the requests, hour by hour (models/usageHour.model.js ; keep in sync
-- with src/db/create_resource_hours_table.sql and create_request_hours_table.sql)
DROP TABLE IF EXISTS `resource_hours`;
CREATE TABLE `resource_hours` (
  -- one row per node and hour (its start, UTC) : what the processor and the memory were, minute by minute
  `hour` datetime NOT NULL,
  `node` varchar(250) NOT NULL,
  -- how many minutes were measured in it, and their averages added up (percentages)
  `minutes` int(11) NOT NULL,
  `cpu_sum` double NOT NULL,
  `memory_sum` double NOT NULL,
  `app_memory_sum` double NOT NULL,
  -- its highest minute, and when
  `cpu_highest` double NOT NULL,
  `cpu_highest_at` datetime NOT NULL,
  `memory_highest` double NOT NULL,
  `memory_highest_at` datetime NOT NULL,
  -- the minutes the processor was over 90 %
  `busy_minutes` int(11) NOT NULL,
  -- its last minute, and when
  `cpu_last` double NOT NULL,
  `memory_last` double NOT NULL,
  `last_at` datetime NOT NULL,
  PRIMARY KEY (`hour`, `node`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `request_hours`;
CREATE TABLE `request_hours` (
  -- one row per hour (its start, UTC), node, way and path or host : the HTTP requests
  `hour` datetime NOT NULL,
  -- in (the server got it) or out (it made it)
  `way` varchar(3) NOT NULL,
  -- the path asked for, without its query and ids, or the host asked ; empty for the ones beyond the
  -- most told apart in an hour
  `name` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `node` varchar(250) NOT NULL,
  `requests` int(11) NOT NULL,
  `failed` int(11) NOT NULL,
  -- those timed, and how long they took together
  `ended` int(11) NOT NULL,
  `ms` double NOT NULL,
  -- the slowest one
  `highest_ms` double NOT NULL DEFAULT 0,
  PRIMARY KEY (`hour`, `way`, `name`, `node`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the phases a traced job went through, until its trace is sent (lib/tracing.js) ; empty with
-- tracing off (keep in sync with src/db/create_job_trace_marks_table.sql ; it references jobs)
DROP TABLE IF EXISTS `job_trace_marks`;
CREATE TABLE `job_trace_marks` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  -- launch, response, queued, started, or the status the job moved to
  `phase` varchar(20) NOT NULL,
  -- when, at the database's clock (unix milliseconds)
  `at` bigint(20) NOT NULL,
  -- what launched it (the first mark), the request's answer : JSON
  `detail` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_job_trace_marks_job` (`job_id`, `phase`),
  KEY `idx_job_trace_marks_phase` (`phase`),
  CONSTRAINT `FK_job_trace_marks_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- (keep in sync with src/db/create_workflow_node_runs_table.sql ; it references jobs, created above)
DROP TABLE IF EXISTS `workflow_node_runs`;
CREATE TABLE `workflow_node_runs` (
  `job_id` int(11) NOT NULL,
  -- the node's identifier in its workflow (the designer's workflow file)
  `node` varchar(250) NOT NULL,
  -- successful, failed, canceled, skipped (or pending / running while the workflow runs)
  `status` varchar(20) NOT NULL,
  -- seconds the node ran, in the run that ran it
  `elapsed` decimal(12,3) DEFAULT NULL,
  -- the node's own job (a child of the workflow job), when it had one
  `node_job_id` int(11) DEFAULT NULL,
  -- 1 : carried over from the run this one relaunched from its failed node (it did not run)
  `carried` tinyint(4) NOT NULL DEFAULT 0,
  -- what the node passes on to the nodes after it (set_stats artifacts) : JSON
  `artifacts` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`job_id`, `node`),
  CONSTRAINT `FK_workflow_node_runs_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the runs of the app's own maintenance tasks (Jobs > System) : one row per run that did
-- something, and each task's latest run (lib/systemTasks.js)
-- (keep in sync with src/db/create_system_task_runs_table.sql)
DROP TABLE IF EXISTS `system_task_runs`;
CREATE TABLE `system_task_runs` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- the task that ran (lib/systemTasks.js SYSTEM_TASKS : jobCleanup, nightlyBackup ...)
  `task_key` varchar(50) NOT NULL,
  -- when the run started and ended, in UTC, to the millisecond (its duration)
  `started_at` datetime(3) NOT NULL,
  `ended_at` datetime(3) DEFAULT NULL,
  -- success or failed
  `outcome` varchar(10) NOT NULL,
  -- what it did, in a few words (removed 120 jobs), or the error
  `result` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the node that ran it (the worker's name, lib/role.js nodeId)
  `node` varchar(250) DEFAULT NULL,
  -- who started it with Run now, as the Jobs list names a user (admin (local)) ; NULL for a
  -- timed run, a hub loop's timed failure or hourly summary
  `launched_by` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_system_task_runs_task` (`task_key`, `started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

-- the notifications sent, and those that were not (models/notificationDelivery.model.js ; keep in
-- sync with src/db/create_notification_deliveries_table.sql)
DROP TABLE IF EXISTS `notification_deliveries`;
CREATE TABLE `notification_deliveries` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it was sent, or given up, at the database's clock
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  -- the channel by its name (Connections > Notifications), as it was named then ; NULL without one
  `channel` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- mail, slack, teams, telegram or webhook ; NULL for a channel not found
  `type` varchar(20) DEFAULT NULL,
  -- what it said : status, approval, or the job's event (launch, relaunch, delete ...)
  `event` varchar(50) DEFAULT NULL,
  -- the job it is about, and its form : no foreign key, so it outlives the job's cleanup
  `job_id` int(11) DEFAULT NULL,
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a mail's addresses ; never the message itself
  `recipients` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- sent, failed or skipped (its channel turned off, no active mail channel)
  `outcome` varchar(10) NOT NULL,
  -- why it was not sent
  `error` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notification_deliveries_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the pulls and pushes of the repositories (models/repositoryOperation.model.js ; keep in sync with
-- src/db/create_repository_operations_table.sql)
DROP TABLE IF EXISTS `repository_operations`;
CREATE TABLE `repository_operations` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it started, at the server's clock
  `started_at` datetime NOT NULL,
  -- the repository by its name, as it was named then : no foreign key, so it outlives it
  `repository` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  -- pull, clone (its first pull), reset (cloned again) or push
  `action` varchar(10) NOT NULL,
  -- what started it : user, schedule, start (the server's), workflow, settings (a change saved) or unknown
  `source` varchar(10) NOT NULL,
  -- the user, for one started by a user
  `user` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- NULL for one interrupted, its node gone
  `duration_ms` int(11) DEFAULT NULL,
  -- success or failed
  `status` varchar(10) NOT NULL,
  -- why it failed, without passwords nor tokens
  `error` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_repository_operations_started` (`started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the approvals decided (models/approvalDecision.model.js ; keep in sync with
-- src/db/create_approval_decisions_table.sql)
DROP TABLE IF EXISTS `approval_decisions`;
CREATE TABLE `approval_decisions` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it was decided, at the server's clock
  `decided_at` datetime NOT NULL,
  -- the job, its form and the approval's title : no foreign key, so it outlives the job's cleanup
  `job_id` int(11) NOT NULL,
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- approve or reject, and whether nobody did : its timeout ran out
  `result` varchar(7) NOT NULL,
  `timed_out` tinyint(4) NOT NULL DEFAULT 0,
  -- who decided it, and the users they stood in for (type/username) ; several when it needed several
  `user` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `on_behalf_of` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- what the last of them said with it
  `comment` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- how long the job waited for it ; NULL for one decided before this was kept
  `waited_seconds` int(11) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_approval_decisions_decided` (`decided_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the forms each user starred (the forms page's Favourites) : one row per user and form
-- (models/favouriteForm.model.js ; keep in sync with src/db/create_favourite_forms_table.sql)
DROP TABLE IF EXISTS `favourite_forms`;
CREATE TABLE `favourite_forms` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the user who starred it : its username and type (local, ldap, azuread, oidc), as signed in
  `user` varchar(250) NOT NULL,
  `user_type` varchar(20) NOT NULL,
  -- the form's name : a renamed or deleted form is no longer listed (models/favouriteForm.model.js)
  `form` varchar(250) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_favourite_forms_user_form` (`user`, `user_type`, `form`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- (keep in sync with src/db/create_approval_delegations_table.sql)
DROP TABLE IF EXISTS `approval_delegations`;
-- a user away hands their approvals to another for a while (models/approvalDelegation.model.js) :
-- the delegate approves or rejects for them, from the first day to the last, both included, in
-- the app's time zone. Users written type/username (ldap/maria, local/bob)
CREATE TABLE `approval_delegations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- whose approvals are delegated, and who approves for them
  `user` varchar(271) NOT NULL,
  -- who approves for them : a user (type/username), a group (type/group) or a role (its name)
  `delegate_type` varchar(10) NOT NULL DEFAULT 'user',
  `delegate_to` varchar(271) NOT NULL,
  `start` date NOT NULL,
  `end` date NOT NULL,
  `comment` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  -- who made it in the app (type/username)
  `created_by` varchar(271) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  -- a user's delegations never meet : one per first day at least
  UNIQUE KEY `uk_approval_delegations_user_start` (`user`, `start`),
  KEY `idx_approval_delegations_delegate` (`delegate_to`, `start`, `end`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- (keep in sync with src/db/create_approval_messages_table.sql)
DROP TABLE IF EXISTS `approval_messages`;
-- the messages that asked for an approval, one per channel and stage (models/approvalMessage.model.js) :
-- what a vote or the end of the stage edits (Telegram) or follows up (Teams, a Slack webhook).
-- Removed with their job
CREATE TABLE `approval_messages` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  -- the stage's round (lib/approvalStages.js) the message asked for
  `round` varchar(36) NOT NULL,
  -- the channel (Connections > Notifications) and its type when it was sent
  `channel` varchar(250) NOT NULL,
  `channel_type` varchar(20) NOT NULL,
  -- where the message is, for an edit : Telegram's chat and message id ; NULL for a webhook's
  `chat_id` varchar(250) DEFAULT NULL,
  `message_id` varchar(250) DEFAULT NULL,
  -- what it said (its title and text), so an edit says it again with the votes under it
  `title` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `text` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the stage's end was said (an edit or a follow-up) : nothing more is sent for it
  `ended` tinyint(4) NOT NULL DEFAULT 0,
  `posted_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_approval_messages_job` (`job_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- the votes on jobs waiting for approval : who, approve or reject, a comment, when ; kept after
-- the job is cleaned up (models/approvalVote.model.js ; keep in sync with src/db/create_approval_votes_table.sql)
DROP TABLE IF EXISTS `approval_votes`;
CREATE TABLE `approval_votes` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the job voted on : no foreign key, so the vote outlives the job's cleanup (an audit trail)
  `job_id` int(11) NOT NULL,
  -- the approval point voted on : the round stamped when the job began to wait (models/approvalVote.model.js),
  -- '' for a job that was waiting before votes were kept
  `round` varchar(36) NOT NULL DEFAULT '',
  -- what the votes are kept by once the job is gone : its form, and the approval's title (a workflow's node name)
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- who voted : its username and type (local, ldap, azuread, oidc), as signed in
  `user` varchar(250) NOT NULL,
  `user_type` varchar(20) NOT NULL,
  -- approve or reject
  `vote` varchar(7) NOT NULL,
  -- what the voter said with it, optional
  `comment` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the user the voter voted for, as their delegate (type/username, models/approvalDelegation.model.js) ;
  -- NULL for a vote of the voter's own
  `on_behalf_of` varchar(271) DEFAULT NULL,
  -- the group or role through which the voter stands in for that user ; NULL for a delegation to
  -- them by name
  `on_behalf_via` varchar(271) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  -- one vote per user and approval point
  UNIQUE KEY `uk_approval_votes_round_user` (`job_id`, `round`, `user`, `user_type`),
  -- and one delegate's vote per user they stand in for
  UNIQUE KEY `uk_approval_votes_round_behalf` (`job_id`, `round`, `on_behalf_of`),
  KEY `idx_approval_votes_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- enable foreign key checks
SET FOREIGN_KEY_CHECKS=1;
