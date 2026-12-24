// The Updates workflow's script (.github/scripts/updates.mjs) : what it writes into a pull request.
import { test, describe } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import * as updates from "../../.github/scripts/updates.mjs";

describe("the rest of a Dependabot pull request", () => {
  test("BuildKit's checksums are the release's, and a missing one is an error", () => {
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    const assets = [["amd64", a], ["arm64", b]].map(([arch, sum]) => ({ name: `buildkit-v0.36.0.linux-${arch}.tar.gz`, digest: `sha256:${sum}` }));
    const source = `\t"amd64": "${"0".repeat(64)}",\n\t"arm64": "${"1".repeat(64)}",\n`;
    assert.equal(updates.buildkitSums(source, "v0.36.0", assets), `\t"amd64": "${a}",\n\t"arm64": "${b}",\n`);
    assert.throws(() => updates.buildkitSums(source, "v0.36.0", assets.slice(0, 1)), /arm64/);
  });
  test("the images that moved in values.yaml, without AnsibleForms' own", () => {
    const values = (curl, app) => `  image: curlimages/curl:${curl}\n    image: mysql:9.7\n    image: ghcr.io/ansibleforms/ansibleforms:${app}\n`;
    assert.deepEqual(updates.movedImages(values("8.10.1", "7.1.0"), values("8.24.0", "7.2.0")), [["curlimages/curl:8.10.1", "curlimages/curl:8.24.0"]]);
  });
  test("the changelog gets its entry once, beside those already waiting", () => {
    const once = updates.chartChangelog("# Changelog\n\n## Unreleased\n\n## 7.12.0\n\n### Changed\n\n- old\n", "curlimages/curl:8.24.0");
    assert.match(once, /## Unreleased\n\n### Changed\n\n- \*\*The test pod's image is `curlimages\/curl:8\.24\.0`\*\* .*\n\n## 7\.12\.0/);
    assert.equal(updates.chartChangelog(once, "curlimages/curl:8.24.0"), once);
    const both = updates.chartChangelog(once, "mysql:27.4");
    assert.match(both, /### Changed\n\n- \*\*The bundled MySQL is 27\.4 LTS.*\n- \*\*The test pod/);
    assert.equal(both.split("### Changed").length, 3);
  });
});

describe("what Dependabot does not know", () => {
  const cycles = [
    { cycle: "26.10", lts: false, latest: "26.10.0" },
    { cycle: "9.7", lts: true, latest: "9.7.4" },
    { cycle: "27.4", lts: "2027-04-20", latest: "27.4.1" },
    { cycle: "10.7", lts: true, latest: "10.7.2" },
  ];
  test("the newest LTS by number, one of a later date not yet", () => {
    assert.equal(updates.newestLts(cycles, "2027-01-01").cycle, "10.7");
    assert.equal(updates.newestLts(cycles, "2027-05-01").cycle, "27.4");
  });
  test("a tag moves as precise as it was, and never back", () => {
    const lts = { cycle: "10.7", latest: "10.7.2" };
    assert.equal(updates.moveImage("image: mysql:9.7\nimage: mysql:9.7.4\nimage: mysql:26.7\nimage: mariadb:9.7", "mysql", lts), "image: mysql:10.7\nimage: mysql:10.7.2\nimage: mysql:26.7\nimage: mariadb:9.7");
    assert.equal(updates.moveImage("image: mysql:10.7.1", "mysql", lts), "image: mysql:10.7.1");
  });
  test("rootlesskit : the version and both checksums, and a missing one is an error", () => {
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    const file = "ARG ROOTLESSKIT_VERSION=3.4.0\nARG ROOTLESSKIT_SHA256_AMD64=0\nARG ROOTLESSKIT_SHA256_ARM64=1\n";
    const sums = `${b}  rootlesskit-aarch64.tar.gz\n${a}  rootlesskit-x86_64.tar.gz\n`;
    assert.equal(updates.moveRootlesskit(file, "3.5.0", sums), `ARG ROOTLESSKIT_VERSION=3.5.0\nARG ROOTLESSKIT_SHA256_AMD64=${a}\nARG ROOTLESSKIT_SHA256_ARM64=${b}\n`);
    assert.throws(() => updates.moveRootlesskit(file, "3.5.0", sums.split("\n")[0]), /x86_64/);
  });
  test("ansible-core : its newest final patches, their pythons, and the file as the script writes it", () => {
    assert.deepEqual(updates.newestPatches(["2.9", "2.22.0", "2.22.10", "2.22.2", "2.23.0rc1"]), { "2.22": "2.22.10" });
    assert.deepEqual(updates.pythonsOf(["Programming Language :: Python :: 3", "Programming Language :: Python :: 3.10", "Programming Language :: Python :: 3.9"]), ["3.9", "3.10"]);
    const text = fs.readFileSync(new URL("../src/lib/ansibleCorePythons.json", import.meta.url), "utf8");
    assert.equal(updates.formatPythons(JSON.parse(text)), text);
  });
});
