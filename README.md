# AnsibleForms

[![CI](https://img.shields.io/github/actions/workflow/status/ansibleforms/ansibleforms/ci.yml?branch=main&label=CI)](https://github.com/ansibleforms/ansibleforms/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ansibleforms/ansibleforms?label=release)](https://github.com/ansibleforms/ansibleforms/releases/latest)
[![Image](https://img.shields.io/badge/image-ghcr.io-blue)](https://github.com/ansibleforms/ansibleforms/pkgs/container/ansibleforms)
[![License](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-ansibleforms.com-informational)](https://ansibleforms.com)

AnsibleForms is a self-hosted web application that turns automation into self-service forms: users
fill in a form, AnsibleForms builds the variables and launches the job on a runner. A form runs an
Ansible playbook on an AnsibleForms runner, a template on AWX, AAP, Ascender or
Semaphore, a job on Rundeck or Jenkins, or a workflow that chains any of these.
Everything about installing, configuring and writing forms is documented at [ansibleforms.com](https://ansibleforms.com).

## Features

- Forms for playbooks (AnsibleForms), templates (AWX, AAP, Ascender, Semaphore) and jobs (Rundeck, Jenkins)
- Workflows in AWX's syntax across runners, with conditions, approvals and success or failure links
- Cascaded dropdowns fed by databases, REST APIs, files and JavaScript or jq expressions
- Field dependencies, validation enforced on the server and wizard forms
- Approvals and notifications by mail, Slack, Teams, Telegram or webhook
- Local, LDAP, Entra ID and OIDC logins, roles per form category, a password policy and lockout
- Credentials kept encrypted or in HashiCorp Vault or CyberArk, sealed on their way to the runner
- Job history and live output, abort and relaunch, stored jobs, one-off and recurring schedules
- Forms, playbooks and workflows kept in Git repositories, edited in the built-in designer
- A REST API with interactive docs, an MCP server and an optional chat assistant
- An audit log, syslog, Prometheus metrics, OpenTelemetry traces, backups and health probes

## Installation

On a Linux server, run the installer and answer its questions:

```sh
curl -fsSL https://ansibleforms.com/install | sh
```

## Release lines

Only the newest release of 7, from the `main` branch, gets features and fixes. AnsibleForms 6 is no longer maintained: it gets no
releases, no backports and no security fixes. Coming from 6, read [Upgrading to 7](https://ansibleforms.com/upgrade-7) first.

## The AnsibleForms ecosystem

The repositories that make up AnsibleForms:

| Repository | Description |
| ---------- | ----------- |
| [ansibleforms](https://github.com/ansibleforms/ansibleforms) | The Controller: self-service forms, Designer, REST API and jobs |
| [installer](https://github.com/ansibleforms/installer) | Installs or upgrades a Controller, Runner or Builder in one command |
| [docker](https://github.com/ansibleforms/docker) | Docker Compose setup for the Controller, with MySQL and samples |
| [helm-charts](https://github.com/ansibleforms/helm-charts) | Helm chart for the Controller and its database on Kubernetes |
| [runner](https://github.com/ansibleforms/runner) | The Runner: runs the Controller's playbooks and workflows in containers |
| [builder](https://github.com/ansibleforms/builder) | The Builder: builds the Ansible execution environments |
| [rte](https://github.com/ansibleforms/rte) | Ready-made Ansible execution environments (RTE): base, core and full |
| [website](https://github.com/ansibleforms/website) | Source of the documentation at ansibleforms.com |

## Contributing

Contributions are welcome. Start with these files:

- [CONTRIBUTING.md](CONTRIBUTING.md): the development setup and the pull request rules
- [RELEASING.md](RELEASING.md): how releases are cut
- [SECURITY.md](SECURITY.md): how to report a security issue

## License

[GPL-3.0](LICENSE).
