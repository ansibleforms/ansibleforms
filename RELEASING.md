# Releasing AnsibleForms

For maintainers. Contributors only need [CONTRIBUTING.md](CONTRIBUTING.md).

Everything below runs in GitHub Actions. Nothing is built or pushed from a laptop, and no
version number or changelog line is ever typed by hand.

There are two release lines: `main` (the newest major, 7) and `release/6.x` (patches of
the previous one). Everything below works the same on both; each
branch has its own release pull request, manifest and `CHANGELOG.md`.

## How a release happens

```
feature PR ──squash──▶ main ──▶ release-please updates the open "chore: release x.y.z" PR
                                              │
                           you merge it ──────┘
                                              ▼
                     tag x.y.z + GitHub release + image x.y.z and latest
```

1. Every pull request merged into `main` has a Conventional Commit title
   (`feat: ...`, `fix: ...`). See CONTRIBUTING.md for what each type does to the version.
2. After each merge, the **Release** workflow (`.github/workflows/release.yml`) runs
   release-please. It keeps **one** pull request open, titled `chore: release x.y.z`, that:
   - bumps `server/package.json` and `server/package-lock.json` to the next version
   - adds the section for that version at the top of `CHANGELOG.md`
   - updates `.release-please-manifest.json`
   The workflow then thanks the contributors: a line whose pull request came from someone who is
   not an owner of the project ends with `**thanks to @name**`, in bold (`.github/scripts/credit-contributors.mjs`).
3. That open pull request is the "unreleased" list: its diff shows exactly what the next
   release contains.
4. **Merging it is the release.** The same workflow then creates the tag `x.y.z` (no `v`, like
   the tags before it), the GitHub release with the changelog section as notes, and calls
   **Publish**, which pushes the image to GHCR (Docker Hub is no longer published to).

### The image tags

The tags and what they point to are listed once, for users, under
[Image tags](https://ansibleforms.com/installation#image-tags) (`installation.md` in
[ansibleforms/website](https://github.com/ansibleforms/website)). Do not repeat or change them elsewhere.
publish.yml implements that list: `latest`, `<major>` and `<major>.<minor>` only move when
the release is the highest of its kind, so a patch on an older line never moves them
backwards. That is decided in the last job, right before the tags are written, so a weekly
refresh that ends after a newer release has started never takes them back. The release workflow also keeps GitHub's "Latest release" badge on the highest
version.

### Changing the changelog wording before a release

Edit `CHANGELOG.md` on the release pull request's branch (`release-please--branches--main`,
or `release-please--branches--release/6.x`) and push. Once the release exists, you can also edit the GitHub release notes directly.

That edit is lost when release-please rebuilds the branch after the next merge. A merged pull
request with the wrong title (a `feat:` that should be a `fix:`, which bumps the minor
version) is corrected at its source instead: add this to the merged pull request's
description, and the next merge to `main` makes release-please read it so.

```
BEGIN_COMMIT_OVERRIDE
fix: the title it should have had
END_COMMIT_OVERRIDE
```

### Forcing a specific version

Set `"release-as"` in `release-please-config.json`, in a pull request with a `feat:` or `fix:`
title, and merge it. release-please then proposes exactly that version. Remove the setting
again in the next pull request after the release, or every later release is proposed as that
same version.

```json
  "release-type": "simple",
  "release-as": "7.0.0",
```

A `Release-As:` line in the pull request description does **not** work reliably: GitHub
appends `Co-authored-by` lines after it when it squashes, so it is no longer read as a
footer. And a pull request with a hidden type (`ci:`, `docs:`, `chore:`) never opens a
release on its own, whatever it says.

## Release candidates

To test a pull request before it is merged: Actions → **Release candidate** → Run workflow →
enter the pull request number. That publishes:

- `ghcr.io/ansibleforms/ansibleforms:<next>-rc.<pr>.<run>`, for example `6.4.0-rc.512.7`
- `ghcr.io/ansibleforms/ansibleforms:latest-rc`

A comment on the pull request lists the tags. The UI and the Status page of that image
show the rc version.

`<next>` is the version the pull request would release. On the release pull request it is
exactly the upcoming version, so a candidate of that pull request tests the whole release.
Run the workflow again after new pushes to get a newer candidate.

A test server does not need an image copied to it: it can pull `latest-rc`.

Only pull requests from branches of this repository publish. A fork's code never runs with
the registry credentials.

## Publishing an existing release again

Actions → **Publish** → Run workflow → enter the tag (for example `6.3.1`). The workflow
refuses when `server/package.json` at that tag names another version.

## Building an existing release's bundles again

A release attaches a ready-to-run bundle per architecture, and releases the installer once they
are attached. Should the bundles fail: Actions → **Release** → Run workflow → enter the tag (for
example `7.9.0`). It builds both bundles from the tag, attaches them to the release and releases
the installer, and nothing else.

## The weekly refresh

`refresh-images.yml` rebuilds the controller's image of the latest 7.x release every Monday and
pushes it again under its own tags, so it takes Debian's security fixes between releases. It
builds from the release tag, so the code, the npm pins and the base image digest stay those of
the release (Dependabot's newer pins ship with the next release). ansibleforms/rte refreshes
the RTE images the same way, at the same hour. It builds without the layer cache and leaves `latest-rc` alone. Run it by
hand from Actions → **Refresh images**.

## The RTE images

The RTE is published in three layers, `ansibleforms-rte-base`, `-rte-core` and `-rte-full`, with
the same tags as the controller. They are built in [ansibleforms/rte](https://github.com/ansibleforms/rte)
from this repository's `server/` : its CONTRIBUTING.md says how.

- **A release** : the `rte` job of `release.yml` sends `app-release` to it, once the controller's
  image is out. It builds the images from the release's tag, pushes them under the release's tags
  and releases that repository at the same version. Should it fail, run its **Follow app release**
  by hand with the version.
- **A release candidate** : the `rte` job of `rc.yml` sends `app-rc` with the candidate's version
  and commit, and the RTE images of the candidate follow a few minutes after its image.
- **Updates** : the RTE images' pins (node, uv, the python packages) are moved by Dependabot in
  that repository, and its CI builds them against this repository's `main`.
- **Architectures** : every image, the controller included, is published for `linux/amd64` and
  `linux/arm64` under the same tags. `publish.yml` builds each architecture on a runner of its
  own (`ubuntu-latest`, `ubuntu-24.04-arm`) and pushes it by digest; a last job then writes one
  manifest list under every tag, so no tag moves unless both architectures built. The Docker
  check builds both architectures too, as ansibleforms/rte does for the RTE images.
- The controller (`Dockerfile`) needs only node, git, ssh, the mariadb client
  and ytt, and builds from `node:26-trixie-slim` (pinned by digest, moved by Dependabot).

## A patch release of 6.x

Open the fix against `release/6.x` (see CONTRIBUTING.md: fix on main first, then
cherry-pick). release-please keeps a "chore: release 6.5.x" pull request open on that
branch; merging it releases and publishes, exactly like on main. Its config bumps the patch
only, so a stray `feat:` cannot make a 6.6.0.

## Setup this depends on

| What | Where | Used by |
|---|---|---|
| GitHub App `ansibleforms-release` (contents and pull requests: read and write) | installed on this repository, on `ansibleforms/website` (the release rebuilds the site), on `ansibleforms/helm-charts` (the release moves the chart's default image), on `ansibleforms/installer` (the release releases the installer), on `ansibleforms/rte`, `ansibleforms/builder` and `ansibleforms/runner` (the release and its candidates publish the RTE images, the release releases them all) and on `ansibleforms/docker` (the release tags its setup) | release.yml, rc.yml |
| `RELEASE_APP_CLIENT_ID` | repository variable: the App's client ID | release.yml |
| `RELEASE_APP_PRIVATE_KEY` | repository secret | release.yml |
| ruleset on `main` and `release/*` | pull request required, squash only, required checks, no force push | everything |

The App token is needed because a pull request opened with the default `GITHUB_TOKEN`
starts no workflows, so the release pull request would never get its required checks.
