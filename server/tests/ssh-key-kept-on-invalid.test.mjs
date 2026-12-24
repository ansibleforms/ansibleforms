// The app's own SSH key replaced on its page (Ssh.update) : text that is no usable private key is
// refused with a 400 and the key in use stays. It was written over the working key first, the
// failure of its public key only logged, and the page said it was saved.
import { test, describe, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));
// no SSH repository : the save as the page asks it, without a database
vi.mock("../src/lib/repoObjects/index.js", () => ({
  default: { holding: async (_type, fn) => fn(), snapshot: async () => null, appUpdated: async () => {} },
}));

const appConfig = (await import("./__mocks__/app.config.js")).default;
const { default: Ssh } = await import("../src/models/ssh.model.js");
const { default: controller } = await import("../src/controllers/v2/ssh.controller.js");

/**
 * Whether ssh-keygen is installed here.
 *
 * Returns:
 *   boolean: true when it is.
 */
function hasKeygen() {
  try {
    execFileSync("which", ["ssh-keygen"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const savedHome = appConfig.homePath;
const savedPath = process.env.PATH;
let home;
const inSsh = (name) => path.join(home, ".ssh", name);
const read = (name) => fs.readFileSync(inSsh(name), "utf8");

/**
 * Makes a key pair to paste, outside the app's folder.
 *
 * Args:
 *   name (string): its file name.
 *   passphrase (string): its passphrase, empty for none.
 *
 * Returns:
 *   { key: string, pub: string }: the private key, and the public one without its comment.
 */
function makeKey(name, passphrase = "") {
  const file = path.join(home, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", passphrase, "-f", file]);
  return { key: fs.readFileSync(file, "utf8"), pub: fs.readFileSync(`${file}.pub`, "utf8").split(" ").slice(0, 2).join(" ") };
}

/**
 * Saves a key through the page's endpoint.
 *
 * Args:
 *   body (object): the request's body.
 *
 * Returns:
 *   Promise<{ status: number, body: object }>: the answer.
 */
async function put(body) {
  const answer = { status: 200, body: null };
  const res = {
    status: (s) => ((answer.status = s), res),
    json: (b) => ((answer.body = b), res),
  };
  await controller.update({ body, headers: {} }, res);
  return answer;
}

describe.skipIf(!hasKeygen())("the app's SSH key replaced", () => {
  let first;
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "af-ssh-keep-"));
    appConfig.homePath = home;
    first = makeKey("first");
    await Ssh.update({ key: first.key });
  });
  afterEach(() => {
    appConfig.homePath = savedHome;
    process.env.PATH = savedPath;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** The first key pair is still the one in use, and nothing else was left in the folder. */
  function assertKept() {
    assert.equal(read("id_rsa"), first.key);
    assert.ok(read("id_rsa.pub").startsWith(first.pub));
    assert.deepEqual(fs.readdirSync(path.join(home, ".ssh")).sort(), ["id_rsa", "id_rsa.pub"]);
  }

  test("no usable private key : a 400, the key in use kept", async () => {
    const cut = first.key.split("\n").filter((_l, i) => i !== 2).join("\n");
    for (const key of ["not a key", cut, "", undefined, makeKey("locked", "secret").key]) {
      const { status, body } = await put({ key, publicKey: "x" });
      assert.equal(status, 400, `saved: ${key}`);
      assert.match(JSON.stringify(body), /private key is not valid/);
      assertKept();
    }
  });

  test("another private key : both files are its own, readable by this user only", async () => {
    const other = makeKey("other");
    assert.equal((await put({ key: other.key })).status, 200);
    assert.equal(read("id_rsa"), other.key);
    assert.ok(read("id_rsa.pub").startsWith(other.pub));
    assert.equal(fs.statSync(inSsh("id_rsa")).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.join(home, ".ssh")).sort(), ["id_rsa", "id_rsa.pub"]);
  });

  test("Windows line ends and no last line end : saved as ssh reads them", async () => {
    const other = makeKey("windows");
    assert.equal((await put({ key: other.key.trim().replace(/\n/g, "\r\n") })).status, 200);
    assert.equal(read("id_rsa"), other.key);
  });

  test("ssh-keygen missing : an error of the server, the key in use kept", async () => {
    const other = makeKey("later");
    process.env.PATH = home;
    assert.equal((await put({ key: other.key })).status, 500);
    assertKept();
  });
});
