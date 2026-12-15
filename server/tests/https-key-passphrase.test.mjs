// An encrypted TLS private key, opened with HTTPS_KEY_PASSPHRASE (issue #1714).
//
// Pinned here, at the start (config/https.config.js) and on a live reload (lib/httpsContext.js):
//  - an encrypted key with its passphrase serves TLS : a real handshake against a server built
//    from what https.config.js hands out, as the app, the worker and the runner build theirs
//  - an encrypted key without a passphrase, or with a wrong one, stops the start in words of our
//    own, and a reload keeps the running certificate
//  - a plain key works as before, with or without a passphrase set
//  - the passphrase is in no message, is masked on the settings page, is set by a repository only
//    as ${ENV}, and is not handed to a playbook
import { test, describe, beforeEach, afterAll, expect, vi } from "vitest";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "fs";
import crypto from "crypto";
import https from "https";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const serverRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// https.config.js and httpsContext.js both import the real logger (not one of the aliased
// specifiers), so this mock catches every line they log
const logged = vi.hoisted(() => ({ all: [] }));
vi.mock("../src/lib/logger.js", () => {
  const keep = (m) => logged.all.push(String(m));
  return { default: { warning: keep, notice: keep, error: keep, info: keep, debug: keep } };
});

const PASSPHRASE = "s3cret-Passphrase-1714";

// the sample pair shipped in the image : its key, encrypted both ways a PEM can be
const cert = readFileSync(path.join(serverRoot, "templates/seed/cert.pem.template"));
const plainKey = readFileSync(path.join(serverRoot, "templates/seed/key.pem.template"));
const keyObject = crypto.createPrivateKey(plainKey);
const pkcs8Key = keyObject.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: PASSPHRASE });
const pkcs1Key = keyObject.export({ type: "pkcs1", format: "pem", cipher: "aes-256-cbc", passphrase: PASSPHRASE });

const tmp = mkdtempSync(path.join(os.tmpdir(), "af-tls-pass-"));
const certPath = path.join(tmp, "cert.pem");
const keyPath = path.join(tmp, "key.pem");
writeFileSync(certPath, cert);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const { keyPassphraseProblem, registerHttpsServer, applySecureContext } = await import("../src/lib/httpsContext.js");

/** https.config.js as a fresh start reads it : HTTPS=1, the key given, the passphrase or none. */
async function startConfig(key, passphrase) {
  writeFileSync(keyPath, key);
  process.env.HTTPS = "1";
  process.env.HTTPS_KEY = keyPath;
  process.env.HTTPS_CERT = certPath;
  if (passphrase === undefined) delete process.env.HTTPS_KEY_PASSPHRASE;
  else process.env.HTTPS_KEY_PASSPHRASE = passphrase;
  vi.resetModules();
  return (await import("../config/https.config.js")).default;
}

/** Serves TLS with the options as the servers build them, and makes one request to it, the
 *  sample certificate trusted and checked (its CN is ansibleforms). */
async function handshake(httpsConfig) {
  const server = https.createServer(
    { key: httpsConfig.httpsKey, cert: httpsConfig.httpsCert, passphrase: httpsConfig.httpsPassphrase },
    (req, res) => res.end("ok")
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await new Promise((resolve, reject) => {
      https
        .get({ host: "127.0.0.1", port: server.address().port, ca: cert, servername: "ansibleforms" }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve(body));
        })
        .on("error", reject);
    });
  } finally {
    server.close();
  }
}

beforeEach(() => {
  logged.all.length = 0;
});

describe("the key and its passphrase", () => {
  test.each([
    ["PKCS#8", pkcs8Key],
    ["Proc-Type", pkcs1Key],
  ])("an encrypted %s key opens with its passphrase only", (_, key) => {
    expect(keyPassphraseProblem(key, PASSPHRASE)).toBeNull();
    expect(keyPassphraseProblem(key, "")).toMatch(/encrypted.*HTTPS_KEY_PASSPHRASE/);
    expect(keyPassphraseProblem(key, undefined)).toMatch(/encrypted.*HTTPS_KEY_PASSPHRASE/);
    expect(keyPassphraseProblem(key, "wrong")).toMatch(/does not open/);
  });

  test("a plain key needs no passphrase and ignores one", () => {
    expect(keyPassphraseProblem(plainKey, undefined)).toBeNull();
    expect(keyPassphraseProblem(plainKey, PASSPHRASE)).toBeNull();
  });

  test("anything else wrong with a key is left to TLS, as before", () => {
    expect(keyPassphraseProblem("KEY-ONE", undefined)).toBeNull();
  });
});

describe("the start", () => {
  test("an encrypted key with its passphrase serves TLS", async () => {
    const config = await startConfig(pkcs8Key, PASSPHRASE);
    expect(config.httpsPassphrase).toBe(PASSPHRASE);
    expect(await handshake(config)).toBe("ok");
  });

  test("an encrypted key without its passphrase stops the start, saying so", async () => {
    await expect(startConfig(pkcs8Key, undefined)).rejects.toThrow(/encrypted.*HTTPS_KEY_PASSPHRASE/);
    await expect(startConfig(pkcs1Key, "")).rejects.toThrow(/encrypted.*HTTPS_KEY_PASSPHRASE/);
  });

  test("a wrong passphrase stops the start, and is not in the message", async () => {
    const wrong = "Wrong-Passphrase-42";
    const failed = await startConfig(pkcs8Key, wrong).catch((e) => e);
    expect(failed).toBeInstanceOf(Error);
    expect(failed.message).toMatch(/HTTPS_KEY_PASSPHRASE does not open the private key/);
    expect(failed.message).not.toContain(wrong);
    expect(logged.all.join("\n")).not.toContain(wrong);
  });

  test("a plain key starts as before, with or without a passphrase set", async () => {
    const none = await startConfig(plainKey, undefined);
    expect(none.httpsPassphrase).toBeUndefined();
    expect(await handshake(none)).toBe("ok");
    expect(await handshake(await startConfig(plainKey, PASSPHRASE))).toBe("ok");
  });

  test("the passphrase is in no line the start logs", async () => {
    await startConfig(pkcs8Key, PASSPHRASE);
    expect(logged.all.join("\n")).not.toContain(PASSPHRASE);
  });
});

describe("a reload", () => {
  let server;
  beforeEach(() => {
    server = {
      applied: [],
      setSecureContext(ctx) {
        // as node does : the key must open with what it is given
        crypto.createPrivateKey({ key: ctx.key, passphrase: ctx.passphrase });
        this.applied.push(ctx);
      },
    };
    registerHttpsServer(server);
    process.env.HTTPS_KEY = keyPath;
    process.env.HTTPS_CERT = certPath;
    writeFileSync(keyPath, pkcs8Key);
  });

  test("opens an encrypted key with HTTPS_KEY_PASSPHRASE", () => {
    process.env.HTTPS_KEY_PASSPHRASE = PASSPHRASE;
    expect(applySecureContext()).toBe(true);
    expect(server.applied.at(-1).passphrase).toBe(PASSPHRASE);
  });

  test("keeps the running certificate on a missing or wrong passphrase, saying why", () => {
    delete process.env.HTTPS_KEY_PASSPHRASE;
    expect(applySecureContext()).toBe(false);
    process.env.HTTPS_KEY_PASSPHRASE = "Wrong-Passphrase-42";
    expect(applySecureContext()).toBe(false);
    expect(server.applied).toHaveLength(0);
    const said = logged.all.join("\n");
    expect(said).toMatch(/keeping the current one: the private key is encrypted/);
    expect(said).toMatch(/keeping the current one: HTTPS_KEY_PASSPHRASE does not open/);
    expect(said).not.toContain("Wrong-Passphrase-42");
  });

  test("a plain key reloads as before", () => {
    writeFileSync(keyPath, plainKey);
    delete process.env.HTTPS_KEY_PASSPHRASE;
    expect(applySecureContext()).toBe(true);
  });
});

describe("the wiring", () => {
  test("every https server gets the passphrase", () => {
    for (const file of ["src/app-start.js", "src/worker/server.js", "src/rte/server.js", "src/rte/socket/rte-socket.js"]) {
      const src = readFileSync(path.join(serverRoot, file), "utf8");
      expect(src, file).toContain("passphrase: httpsConfig.httpsPassphrase");
    }
  });

  test("changing it on the settings page applies it at once", () => {
    const env = readFileSync(path.join(serverRoot, "src/lib/envSettings.js"), "utf8");
    const line = env.split("\n").find((l) => l.trim().startsWith("HTTPS_KEY_PASSPHRASE:"));
    expect(line).toContain("applySecureContext");
  });

  test("it is masked, a repository sets it only as ${ENV}, and a playbook does not get it", async () => {
    const { SECRET_ENV_NAME, isServerOwnVariable } = await import("../src/lib/envSettings.js");
    const { repositoryRefusal } = await import("../src/lib/envSave.js");
    const { APP_ENV } = await import("../src/lib/playbookEnv.js");
    expect(SECRET_ENV_NAME.test("HTTPS_KEY_PASSPHRASE")).toBe(true);
    expect(isServerOwnVariable("HTTPS_KEY_PASSPHRASE")).toBe(true);
    expect(repositoryRefusal("HTTPS_KEY_PASSPHRASE")).toBeTruthy();
    expect(APP_ENV.has("HTTPS_KEY_PASSPHRASE")).toBe(true);
  });
});
