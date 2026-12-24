// Finishes what Dependabot starts, and proposes what it cannot, in one repository
// (.github/workflows/updates.yml runs it on each, every day).
//
//   node .github/scripts/updates.mjs <repository> [--dry-run]
//
// 1. A Dependabot pull request that needs more than its one line gets the rest as a commit :
//      installer     the checksums of BuildKit's archives
//      helm-charts   the other copies of an image of values.yaml, and the changelog's entry
//      ansibleforms  .nvmrc, on a new major of the Dockerfile's node
// 2. A pull request of its own for what Dependabot does not know :
//      the next LTS release of MySQL and MariaDB (endoflife.date), which it cannot tell from a
//      short-lived one, the pythons of each ansible-core (PyPI), and the rootlesskit the builder's
//      Dockerfile downloads
//
// It never merges. It edits text only : nothing of a pull request's branch is run. GH_TOKEN is the
// release app's, as a push of GITHUB_TOKEN starts no CI.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const OWNER = "ansibleforms";
const PYTHONS_FILE = "server/src/lib/ansibleCorePythons.json";

// the files that name a database, by repository ; helm-charts' other copies follow values.yaml
const DATABASES = {
  ansibleforms: [".github/databases/compose.yml"],
  docker: ["docker-compose.yml", "scale/compose.yaml"],
  "helm-charts": ["charts/ansibleforms/values.yaml"],
  website: ["scripts/screenshots/docker-compose.yml"],
};
const NAMES = { mysql: "MySQL", mariadb: "MariaDB" };

const numbers = (v) => v.split(".").map(Number);
/** Compares two versions by number : negative when a is older than b. */
export const compare = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

async function json(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// the rest of a Dependabot pull request
// ---------------------------------------------------------------------------

/** The checksums of builder.go, for the BuildKit of the Dockerfile beside it. */
export function buildkitSums(source, version, assets) {
  for (const arch of ["amd64", "arm64"]) {
    const asset = assets.find((a) => a.name === `buildkit-${version}.linux-${arch}.tar.gz`);
    const sum = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
    if (!sum) throw new Error(`no SHA-256 for BuildKit ${version} on ${arch}`);
    source = source.replace(new RegExp(`("${arch}":\\s*")[0-9a-f]{64}"`), `$1${sum}"`);
  }
  return source;
}

/** The images of values.yaml whose tag moved : [[before, after]], AnsibleForms' own left out. */
export function movedImages(before, after) {
  const images = (text) => Object.fromEntries([...text.matchAll(/^\s*image: ((?!ghcr\.io\/ansibleforms\/)\S+):([^\s:]+)$/gm)].map((m) => [m[1], m[2]]));
  const [was, is] = [images(before), images(after)];
  return Object.keys(is).filter((i) => was[i] && was[i] !== is[i]).map((i) => [`${i}:${was[i]}`, `${i}:${is[i]}`]);
}

/** The chart's changelog with an Unreleased entry for an image, unless it already names it. */
export function chartChangelog(log, image) {
  const start = log.indexOf("## Unreleased\n");
  if (start < 0) throw new Error("the changelog has no '## Unreleased'");
  const from = start + "## Unreleased\n".length;
  const next = log.indexOf("\n## ", from);
  const end = next < 0 ? log.length : next;
  let section = log.slice(from, end);
  if (section.includes(image)) return log;
  const entry = image.startsWith("mysql:")
    ? `- **The bundled MySQL is ${image.split(":")[1]} LTS**: \`containers.mysql.image\` is \`${image}\`.\n`
    : `- **The test pod's image is \`${image}\`** (\`tests.image\`).\n`;
  section = section.includes("### Changed\n\n")
    ? section.replace("### Changed\n\n", `### Changed\n\n${entry}`)
    : `\n### Changed\n\n${entry}${section}`;
  return log.slice(0, from) + section + log.slice(end);
}

const finish = {
  async installer({ read, write }) {
    const version = /^FROM moby\/buildkit:(\S+)$/m.exec(read("internal/native/buildkit/Dockerfile"))[1];
    const { assets } = JSON.parse(gh("api", `repos/moby/buildkit/releases/tags/${version}`));
    write("internal/native/builder.go", buildkitSums(read("internal/native/builder.go"), version, assets));
  },
  async "helm-charts"({ read, write, main, files }) {
    const values = "charts/ansibleforms/values.yaml";
    const log = "charts/ansibleforms/CHANGELOG.md";
    for (const [was, is] of movedImages(main(values), read(values))) {
      const old = new RegExp(`${was.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![\\w.-])`, "g");
      for (const f of files("charts", "tests").filter((f) => f !== log)) write(f, read(f).replace(old, is));
      write(log, chartChangelog(read(log), is));
    }
  },
  async ansibleforms({ read, write }) {
    write(".nvmrc", `${/^FROM node:(\d+)/m.exec(read("Dockerfile"))[1]}\n`);
  },
};

// ---------------------------------------------------------------------------
// what Dependabot does not know
// ---------------------------------------------------------------------------

/** The newest LTS release among endoflife.date's : { cycle, latest }. */
export function newestLts(cycles, today = new Date().toISOString().slice(0, 10)) {
  return cycles
    .filter((c) => c.lts === true || (typeof c.lts === "string" && c.lts <= today))
    .sort((a, b) => compare(b.cycle, a.cycle))[0];
}

/** A file with an image moved to a newer LTS, as precise a tag as it had ; never to an older one. */
export function moveImage(text, name, lts) {
  return text.replace(new RegExp(`(image: ${name}:)(\\d+(?:\\.\\d+)+)$`, "gm"), (all, head, tag) => {
    const cycle = tag.split(".").slice(0, 2).join(".");
    if (compare(lts.cycle, cycle) <= 0) return all;
    return head + (tag.split(".").length > 2 ? lts.latest : lts.cycle);
  });
}

async function databases(repo, { read, write }) {
  const changes = [];
  for (const [name, title] of Object.entries(NAMES)) {
    const used = DATABASES[repo].filter((f) => read(f).includes(`image: ${name}:`));
    if (!used.length) continue;
    const lts = newestLts(await json(`https://endoflife.date/api/${name}.json`));
    if (!used.some((f) => moveImage(read(f), name, lts) !== read(f))) continue;
    // the image follows the release by some days : not before it is there
    for (const tag of [lts.cycle, lts.latest]) await json(`https://hub.docker.com/v2/repositories/library/${name}/tags/${tag}`);
    changes.push({
      branch: `build/${name}-${lts.cycle}`,
      title: `build: move ${title} to ${lts.cycle} LTS`,
      body: `${title} ${lts.cycle} is the new LTS release. Dependabot cannot tell an LTS release from a short-lived one, so this pull request comes from the *Updates* workflow of ansibleforms/ansibleforms.`,
      apply: () => used.forEach((f) => write(f, moveImage(read(f), name, lts))),
    });
  }
  return changes;
}

/** The builder's Dockerfile with the rootlesskit of a release, its checksums from SHA256SUMS. */
export function moveRootlesskit(dockerfile, version, sums) {
  let text = dockerfile.replace(/^(ARG ROOTLESSKIT_VERSION=).*$/m, `$1${version}`);
  for (const [arg, arch] of [["AMD64", "x86_64"], ["ARM64", "aarch64"]]) {
    const sum = new RegExp(`^([0-9a-f]{64})\\s+\\*?rootlesskit-${arch}\\.tar\\.gz$`, "m").exec(sums)?.[1];
    if (!sum) throw new Error(`no SHA-256 for rootlesskit ${version} on ${arch}`);
    text = text.replace(new RegExp(`^(ARG ROOTLESSKIT_SHA256_${arg}=).*$`, "m"), `$1${sum}`);
  }
  return text;
}

async function rootlesskit({ read, write }) {
  const from = "rootless-containers/rootlesskit";
  const now = /^ARG ROOTLESSKIT_VERSION=(\S+)$/m.exec(read("Dockerfile"))[1];
  const version = JSON.parse(gh("api", `repos/${from}/releases/latest`)).tag_name.replace(/^v/, "");
  if (!/^\d+(\.\d+)+$/.test(version) || compare(version, now) <= 0) return [];
  const text = moveRootlesskit(read("Dockerfile"), version, gh("release", "download", `v${version}`, "-R", from, "-p", "SHA256SUMS", "-O", "-"));
  return [{
    branch: `build/rootlesskit-${version}`,
    title: `build: move rootlesskit to ${version}`,
    body: `rootlesskit [${version}](https://github.com/${from}/releases/tag/v${version}), with its checksums. Dependabot does not see a download, so this pull request comes from the *Updates* workflow of ansibleforms/ansibleforms.`,
    apply: () => write("Dockerfile", text),
  }];
}

/** The pythons an ansible-core release names on PyPI, sorted. */
export const pythonsOf = (classifiers) =>
  classifiers.map((c) => /^Programming Language :: Python :: (3\.\d+)$/.exec(c)?.[1]).filter(Boolean).sort(compare);

/** The newest patch of each ansible-core release (2.22), final releases only. */
export function newestPatches(versions) {
  const newest = {};
  for (const v of versions.filter((v) => /^2\.\d+\.\d+$/.test(v)).sort(compare)) newest[v.split(".").slice(0, 2).join(".")] = v;
  return newest;
}

async function pythons({ read, write }) {
  const known = JSON.parse(read(PYTHONS_FILE));
  const table = { ...known };
  const oldest = Object.keys(known).sort(compare)[0];
  const newest = newestPatches(Object.keys((await json("https://pypi.org/pypi/ansible-core/json")).releases));
  for (const [release, version] of Object.entries(newest)) {
    if (compare(release, oldest) < 0) continue;
    const list = pythonsOf((await json(`https://pypi.org/pypi/ansible-core/${version}/json`)).info.classifiers);
    if (list.length) table[release] = list;
  }
  const text = formatPythons(table);
  if (text === read(PYTHONS_FILE)) return [];
  return [{
    branch: `build/ansible-core-pythons-${createHash("sha256").update(text).digest("hex").slice(0, 7)}`,
    title: "feat: the ansible-core releases and pythons of the RTE builder",
    body: "The pythons each ansible-core release runs on, as PyPI has them. Opened by the *Updates* workflow.",
    apply: () => write(PYTHONS_FILE, text),
  }];
}

/** The table as its file has it : a release a line. */
export const formatPythons = (table) =>
  `{\n${Object.keys(table).sort(compare).map((r) => `  "${r}": [${table[r].map((p) => `"${p}"`).join(", ")}]`).join(",\n")}\n}\n`;

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26 });

async function main(repo, dryRun) {
  const full = `${OWNER}/${repo}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "updates-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  gh("repo", "clone", full, dir, "--", "--quiet");
  const slug = process.env.APP_SLUG;
  if (slug) {
    git("config", "user.name", `${slug}[bot]`);
    git("config", "user.email", `${JSON.parse(gh("api", `/users/${slug}[bot]`)).id}+${slug}[bot]@users.noreply.github.com`);
  }
  const at = {
    read: (f) => fs.readFileSync(path.join(dir, f), "utf8"),
    write: (f, text) => { if (at.read(f) !== text) fs.writeFileSync(path.join(dir, f), text); },
    main: (f) => git("show", `origin/main:${f}`),
    // no link : a branch could point one out of the clone
    files: (...under) => git("ls-files", "-s", "--", ...under).split("\n").filter((l) => l.startsWith("100")).map((l) => l.split("\t")[1]),
  };
  const changed = () => git("status", "--porcelain").trim();
  const show = () => { console.log(git("diff")); git("checkout", "-q", "--", "."); };
  let failed = false;
  const attempt = async (what, run) => {
    try { await run(); } catch (e) { failed = true; console.log(`::error::${what}: ${e.message}`); git("checkout", "-q", "-f", "origin/main"); }
  };

  if (finish[repo]) {
    const open = JSON.parse(gh("pr", "list", "-R", full, "--author", "app/dependabot", "--base", "main", "--limit", "200", "--json", "number,headRefName,isCrossRepository"));
    for (const pr of open.filter((p) => !p.isCrossRepository && p.headRefName.startsWith("dependabot/"))) {
      await attempt(`#${pr.number}`, async () => {
        git("checkout", "-q", "--detach", `origin/${pr.headRefName}`);
        await finish[repo](at);
        if (!changed()) return;
        console.log(`#${pr.number}: finished`);
        if (dryRun) return show();
        // dependabot skip : Dependabot may still rebase its branch, and the next run finishes it again
        git("commit", "-qam", "build: the rest of the update\n\n[dependabot skip]");
        git("push", "-q", "origin", `HEAD:refs/heads/${pr.headRefName}`);
      });
    }
  }

  await attempt("the updates of its own", async () => {
    git("checkout", "-q", "--detach", "origin/main");
    const changes = [...(DATABASES[repo] ? await databases(repo, at) : []), ...(repo === "ansibleforms" ? await pythons(at) : []), ...(repo === "builder" ? await rootlesskit(at) : [])];
    for (const change of changes) {
      // closed without a merge is an answer too : not proposed again
      if (JSON.parse(gh("pr", "list", "-R", full, "--head", change.branch, "--state", "all", "--json", "number")).length) {
        console.log(`${change.branch}: already proposed`);
        continue;
      }
      git("checkout", "-q", "--detach", "origin/main");
      change.apply();
      if (finish[repo]) await finish[repo](at);
      if (!changed()) continue;
      console.log(change.title);
      if (dryRun) { show(); continue; }
      git("commit", "-qam", change.title);
      git("push", "-q", "--force", "origin", `HEAD:refs/heads/${change.branch}`);
      gh("pr", "create", "-R", full, "--base", "main", "--head", change.branch, "--title", change.title, "--body", change.body);
    }
  });
  fs.rmSync(dir, { recursive: true, force: true });
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.argv.includes("--dry-run"));
}
