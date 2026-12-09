# Deprecated Features

Removed in 8.0.0. Each logs a warning when it is used.

| Deprecated | Replacement | Since |
|---|---|---|
| `VAULT_*` environment variables (imported once at the first 7.x start, then ignored) | a secret store named `vault` (Connections > Secret stores) | 7.0.0 |
| `LOG_SYSLOG_*` environment variables (imported once as the syslog server `syslog` when `LOG_SYSLOG_HOST` is set, then ignored) | a syslog server (Connections > Syslog) | 7.0.0 |
| `vault_path` on a credential (API, seed) | `secret_store` + `secret_ref` | 7.0.0 |
| the role `public` in `config.yaml` (renamed `default` in the file when the config loads ; a ytt template is renamed by hand, 8 refuses it there ; `public` in a form's `roles:` keeps matching) | the role `default` | 7.0.0 |
| `POST /api/v2/config/vault/check`, `GET /api/v2/config/vault/mounts` | `POST /api/v2/secretstore/{id}/check`, `GET /api/v2/secretstore/{id}/mounts` | 7.0.0 |
| `hasApproval` on a form or a step (it has no effect) | `approval` | 7.0.0 |
| `awx: <name>` on a form | `runner: <name>` (an AWX connection is a runner of type `awx`) | 7.0.0 |
| `type: multistep` on a form (its `steps`) | `type: workflow` : nodes with `runner`, `if_extra_var` (for `ifExtraVar`), `extra_vars_key` (for `key`), approval nodes | 7.0.0 |
| the config seed's `awx:` section | `runners:` items with `type: awx` | 7.0.0 |
| `LOCK_PATH` (no longer read) | nothing: the designer lock is kept in the database | 7.0.0 |
| an `api` or `userpass` credential on a runner of the config seed (it logs a warning ; through the API and the GUI a runner takes a credential of its kind only) | a credential of the runner's kind : `credential_type: rte`, `awx`, `aap`, `ascender`, `semaphore`, `rundeck` or `jenkins`, with its server in `url` | 7.3.0 |
| a runner of the config seed with its own `token`, or `username` and `password` (it logs a warning, and the seed makes a credential of its kind named after the runner, that the runner names) | a credential of the runner's kind in the `credentials` section, with its server in `url`, named by the runner with `credential:` | 7.3.0 |
| a runner in database mode : `RTE_MODE=database`, or no `RTE_MODE` (it logs a warning at its start) - the runner holds the database's credentials (`DB_*`, `ENCRYPTION_SECRET`) and reads and writes it itself, and the app calls it over HTTP | `RTE_MODE=outbound` (the runner dials the app at `APP_URL` over one WebSocket) or `RTE_MODE=inbound` (the app dials the runner at its runner's address), without `DB_*` : the runner joins once with a join token (Connections > Runners > Join tokens, `RTE_JOIN_TOKEN`), or its runner is set to that mode under Connections > Runners or in the config seed (`rte_mode`) | 7.3.0 |
| `RTE_REGISTER` (database mode only) | a join token (`RTE_JOIN_TOKEN`) : the runner registers itself, signing in with an AnsibleForms credential | 7.3.0 |
| the config seed's `mail_server`, `mail_port`, `mail_secure`, `mail_username`, `mail_password` and `mail_from` under `settings:` (it logs a warning, and the seed makes them the mail channel `default`, with its smtp credential `mail-login` when there is a `mail_username`) | a mail channel under `notification_channels:`, naming an smtp credential of the `credentials` section that holds the server, port, TLS and login, or with its own `server`, `port` and `secure` for a relay | 7.6.0 |
| the `mail_*` fields in `PUT /api/v2/settings` (ignored, it logs a warning ; a body of only them changes nothing and answers 400 saying where the mail settings went) | a mail channel (Connections > Notifications, `/api/v2/notificationchannel`) | 7.6.0 |
| `POST /api/v2/settings/mailcheck` (with a masked password or no `mail_server` it tests the active mail channel, and logs a warning) | `POST /api/v2/notificationchannel/{id}/test` (a mail channel's Test button) | 7.6.0 |
| `forms_yaml` in `GET` and `PUT /api/v2/settings/config` (a `PUT` with it logs a warning) | `config_yaml` | 7.6.0 |
| a repository's `config.yaml` holding the `roles:`, `categories:` or `constants:` of a Roles, Categories or Constants repository (still read when the key's own file is missing, with a warning in the server log, the repository's pull output and its page) | the key in its own file at the repository's root : `roles.yaml`, `categories.yaml`, `constants.yaml` | 7.8.0 |
| `use_for_config` on a repository of the config seed (it logs a warning and sets the three flags) | `use_for_roles`, `use_for_categories` and `use_for_constants` | 7.8.0 |
| `provider: azuread` on an SSO provider of the config seed's `oauth2:` items or of a repository's `controller_sso:` entries (still read as Microsoft Entra ID, with a warning in the server log and the repository's pull output) | `provider: entraid` | 7.8.0 |
| a schedule's `one_time_run: true` with `run_at` (or `run_at` alone) through the API, and `run_at` in the MCP tool `create_schedule` (still read as a one-time run at that moment, with a warning in the server log once per caller ; `one_time_run: false` is no one-time run) ; `run_at` in the `schedule` extra var a scheduled job gets (still sent, a copy of `one_time_run`) | `one_time_run` holding the moment of the run (an ISO 8601 time with its offset or Z), in the API and in the `schedule` extra var | 7.8.0 |
| `APP_URL` on a runner (still read when `CONTROLLER_URL` is not set, with a warning at the runner's start ; `CONTROLLER_URL` wins when both are set) | `CONTROLLER_URL` | 7.8.0 |
| `APP_TLS_VERIFY` on a runner (still read the same way) | `CONTROLLER_TLS_VERIFY` | 7.8.0 |
| `AF_ROLE=app` (still read as `controller`, with a warning at start ; a node started with it keeps its `app-` name, so it finds its jobs again) | `AF_ROLE=controller` | 7.8.0 |
| `CONFIG_SEED_RELOAD_SECONDS` (still read when `CONFIG_SEED_RELOAD_CRON` is not set, as a cron, with a warning at start : 60 as `* * * * *`, a multiple of 60 up to 3600 as `*/N * * * *` in minutes, a divisor of 60 as `*/N * * * * *` in seconds, 0 still off, any other number as the nearest of these ; `CONFIG_SEED_RELOAD_CRON` wins when both are set) | `CONFIG_SEED_RELOAD_CRON`, set on the Config seed reload task's Schedule tab (Jobs > System) | 7.8.0 |
| `CONFIG_PATH`, `ENABLE_CONFIG_IN_DATABASE` and the base configuration (`config.yaml`, its database copy) : its roles, categories and constants imported once into the database on the first start of 7.12.0, then no longer read (a warning at start while the variables are set) | the designer's Roles, Categories and Constants : local files in the database, or a repository used for them | 7.12.0 |
| `FORMS_FOLDER_PATH`, `VARS_FILES_PATH`, `WORKFLOWS_PATH`, `CATEGORIES_PATH` and `CONSTANTS_PATH` : their files imported once into the database on the first start of 7.12.0, then no longer read (a warning at start while they are set) | the designer's local files, kept in the database ; a repository's are read into it after each pull | 7.12.0 |
| `FORMS_STAGING_PATH` : its forms moved into the first forms repository on the first start of 7.12.0 (a warning at start while it is set) | a new forms file saved into the forms repository chosen in its New file dialog | 7.12.0 |
| `OLD_BACKUP_DAYS` (ignored, a warning at start while it is set) : the restore points of `config.yaml` are gone | the designer's Restore, from the app's backups (Settings > Backups, `NIGHTLY_BACKUP_RETENTION`) | 7.12.0 |
| an absolute path into the old folders in a form's `varsFiles` (still read from the database, with a warning) | a path relative to the vars files | 7.12.0 |
| `PUT /api/v2/settings/importConfig`, `PUT /api/v2/settings/exportConfig` and `GET /api/v2/config/mode` (they answer 410 Gone) | nothing : the configuration is always in the database | 7.12.0 |

## Upgrading from 6.5 to 7.0.0 - read first

7 runs playbooks on runners: the controller no longer runs `ansible-playbook` itself. Together with
the removals below, this is what a 6.5 install changes when it moves to 7.

| What changed | What to do |
|---|---|
| playbooks no longer run inside the AnsibleForms container | start a runner (the `ansibleforms-rte-full` image, `AF_ROLE=rte`, `RTE_TOKEN`, the controller's `DB_*` (and `ENCRYPTION_SECRET` when it registers itself), and `RTE_URL` - its address, e.g. `http://rte:8000`) and move the ansible mounts (`ansible.cfg`, roles, collections) from the app to it. It adds itself under Connections > Runners and the first one is the default ; with `RTE_REGISTER=0` you add it there yourself, or in the config seed's `runners:` section |
| the controller image is node only: no ansible, python or collections | the RTE image comes in three layers ([ansibleforms/rte](https://github.com/ansibleforms/rte), with examples). Your playbooks use the collections and python libraries the 6.5 image had : run `ansibleforms-rte-full`, which has them on ansible 14 with ansible-core 2.21 (6.5 had ansible 12 with 2.19 : check the [ansible-core porting guides](https://docs.ansible.com/ansible/latest/porting_guides/porting_guides.html) for 2.20 and 2.21 ; python 3.14, and the long-dead `boto` 2 is gone - `amazon.aws` uses boto3). Smaller : `ansibleforms-rte-core` (ansible-core and the essentials) plus your own, baked into an image built FROM it or mounted (`/etc/ansible/collections`, `/etc/ansible/roles`) |
| `ANSIBLE_PATH`, `PROCESS_MAX_BUFFER` are read by the runner, not the controller | set them in the runner container's environment |
| the `awx` table, `/api/v2/awx` and the A.A.P. page are gone | nothing : the upgrade moves every AWX/AAP connection to Runners (type `awx`) ; forms with `awx:` keep working |
| HashiCorp Vault through `VAULT_*` | nothing : the first start imports them once as the secret store `vault` |
| syslog through `LOG_SYSLOG_*` | nothing : the first start imports them once as the syslog server `syslog`, which gets the server log as before ; to send the audit entries too, set it to receive both (Connections > Syslog) |
| images are on `ghcr.io/ansibleforms` only | pull `ghcr.io/ansibleforms/ansibleforms:7` (and `ansibleforms-rte-full:7` or `ansibleforms-rte-core:7`) |
| launch validation is on : `LAUNCH_VALIDATION` defaults to `enforce` (6.5 : `off`). Every launch is checked against the form's rules and runs the extravars and credentials the server builds ; a REST launch must send `rawFormData` (the raw field values, as the browser does) | REST callers that send only `extravars` : add `rawFormData`. To see what would be refused first, set `LAUNCH_VALIDATION=log` and read the warnings ; `off` restores 6.5's behaviour |
| a playbook no longer inherits AnsibleForms' own environment variables (`ENCRYPTION_SECRET`, `DB_*`, `ACCESS_TOKEN_SECRET`, `RTE_TOKEN`, `VAULT_*` and every other documented one) ; the rest of the runner's environment is passed | a playbook that read one of them with `lookup('env', ...)` : pass the value as an extravar or a credential, or set it under another name on the runner |
| the images run as the user `node` (uid 1000), not root ; the ssh folder is `/home/node/.ssh` (was `/root/.ssh`) | give uid 1000 the volumes once, e.g. `docker run --rm -v <volume>:/v alpine chown -R 1000:1000 /v` for the persistent and ssh volumes (Kubernetes : `fsGroup: 1000`), and mount the ssh volume at `/home/node/.ssh`. An image built FROM a runner layer switches to `USER root` for its installs and back to `USER node` ([ansibleforms/rte's examples](https://github.com/ansibleforms/rte/tree/main/examples)) |
| the controller resolves a playbook job's credentials and hands them to the runner sealed for it (runner contract 2) ; the runner no longer reads the credentials table nor a secret store | run the RTE images of the same release as the app (a runner of contract 1 is refused). A runner needs `ENCRYPTION_SECRET` only to register itself : with `RTE_REGISTER=0` and the runner in the config seed or under Connections > Runners, leave it out |
| only the admin role adds, changes or deletes a runner (a runner receives the credentials of the jobs it runs) ; settings users see and test them | give the admin role to whoever manages runners |
| only the admin role grants admin : a user with settings access cannot put an account in a group the admin role names, nor change, reset or delete an admin account or such a group ; a designer without the admin role cannot change the roles (a save or a restore whose roles differ is refused) | give the admin role to whoever manages admins and roles |
| a login with the public default password (`AnsibleForms!123`) must change it first : every other API call answers 403 `password_change_required` until then | sign in once and choose a new password, or set `ADMIN_PASSWORD` before the first start ; scripts that log in with the default password must use another one |
| tokens end at a logout (that session) and at a password change (every session of the user) ; an api token (`?expiryDays=`) lives `API_TOKEN_MAX_DAYS` (90) at most | after changing a password, sign in again ; scripts with long api tokens get a new one every 90 days at least |
| Entra ID (Azure AD) signs in with OpenID Connect (PKCE, state, nonce) against your tenant only : an empty tenant id (the common endpoint) is refused, and a user of another tenant cannot sign in. The login asks for `openid profile email User.Read GroupMember.Read.All` | set the tenant id on the SSO provider (its GUID or a domain), give the app registration the delegated Graph permissions `User.Read` and `GroupMember.Read.All` with admin consent ; prefer `azuread/<object id>` over the group's name in roles |
| a local password set through the application needs `PASSWORD_MIN_LENGTH` (8) characters, and cannot be the username or the default | choose longer passwords ; `PASSWORD_MIN_LENGTH=0` checks no length. Existing passwords keep working |
| `PROCESS_MAX_BUFFER` (now 50 MB) no longer stops a playbook : past it, the output is no longer stored (the job says so) and the playbook goes on | nothing ; a value set to stop runaway playbooks no longer does |
| an uncaught exception now ends the process (logged as `crit`) instead of leaving it running in an unknown state | run the containers with a restart policy (the compose example's `unless-stopped`, Kubernetes restarts by itself) |
| optional : several controller nodes | `AF_ROLE=controller` nodes (`AF_ROLE=app` before 7.8) plus one `AF_ROLE=worker`, sharing the database and the persistent volume - see [the several-nodes setup](https://github.com/ansibleforms/docker/tree/main/scale) |

## Removed in 7.0.0

Everything 6.x marked as deprecated was removed in 7.0.0. The upgrade guide
([Upgrading to 7](https://ansibleforms.com/upgrade-7) on the site) says what
replaces each item and how to move over while still on 6.5.

| Removed | Replacement | Deprecated since |
|---|---|---|
| `forms.yaml`, forms in the base config | `config.yaml` + one file per form in `forms/` | 6.0.0 |
| `FORMS_PATH` | `CONFIG_PATH` + `FORMS_FOLDER_PATH` | 6.0.0 |
| `ENABLE_FORMS_YAML_IN_DATABASE` | `ENABLE_CONFIG_IN_DATABASE` | 6.0.0 |
| the `table` field type (`tableFields`, `insertColumns`, `readonlyColumns`, `tableTitleAdd/Edit`) | a `list` field with a `subform` (its own `readonlyColumns` since 7.6.0) | 6.2.0 |
| API v1 (`/api/v1/*`) | API v2 | 6.2.x |
| `disableRelaunch` | `allowRelaunch: false` | 6.3.0 |
| `noOutput` | `output: false` | 6.3.0 |
| `enableLogin` (role option) | `allowLogin` | 6.3.0 |
| datasources and data schemas (their tables are dropped), the AnsibleForms Galaxy collection | none - an import runs as a playbook of your own | 7.0.0 |
| `NAV_HOME_LABEL`, `NAV_HOME_ICON` | none - the header's first link is always Forms, as every page's title names it | 7.0.0 |


## Deprecating something

Mark it here with its replacement and the version, log a warning when it is used, and
remove it in the next major.
