// The files a form reads (fn.fnReadYamlFile, fn.fnReadJsonFile, varsFiles) : never the ones holding
// the server's own secrets, whatever the way the path leads there (lib/readableFile.js).
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "af-readable-"));
process.env.MANAGED_ENV_PATH = path.join(tmp, "app-settings");
process.env.HTTPS_KEY = path.join(tmp, "tls.pem");
const appConfig = (await import("./__mocks__/app.config.js")).default;
const homeBefore = appConfig.homePath;
appConfig.homePath = path.join(tmp, "home");

const fns = (await import("../src/functions/default.js")).default;
const { readableFile } = await import("../src/lib/readableFile.js");

const at = (name) => path.join(tmp, name);
const SECRET = "ACCESS_TOKEN_SECRET=hidden\n";

beforeAll(() => {
  fs.mkdirSync(at("home/.ssh"), { recursive: true });
  for (const name of [".env", ".env.production", "managed.env", "app-settings", "app-settings.bak", "tls.pem", "home/.ssh/id_rsa"]) fs.writeFileSync(at(name), SECRET);
  fs.writeFileSync(at("servers.yaml"), "- name: web1\n");
  fs.writeFileSync(at("servers.json"), '[{"name":"web1"}]');
  fs.symlinkSync(at("servers.yaml"), at("link.yaml"));
  fs.symlinkSync(at(".env"), at("secret.yaml"));
  fs.symlinkSync(at("home/.ssh"), at("keys"));
});
afterAll(() => {
  appConfig.homePath = homeBefore;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("a form's file", () => {
  test("is read, through a link too", async () => {
    expect(await fns.fnReadYamlFile(at("servers.yaml"))).toEqual([{ name: "web1" }]);
    expect(await fns.fnReadYamlFile(at("link.yaml"))).toEqual([{ name: "web1" }]);
    expect(await fns.fnReadJsonFile(at("servers.json"))).toEqual([{ name: "web1" }]);
  });

  test("no path gives nothing, as before", async () => {
    expect(await fns.fnReadYamlFile("")).toBeUndefined();
    expect(await fns.fnReadJsonFile(undefined)).toBeUndefined();
  });

  test("one that is not there says so", () => {
    expect(() => readableFile(at("nope.yaml"))).toThrow(/ENOENT/);
  });
});

describe("the server's own secrets", () => {
  test.each([".env", ".env.production", "managed.env", "app-settings", "app-settings.bak", "tls.pem", "home/.ssh/id_rsa", "secret.yaml", "keys/id_rsa", "home/../.env"])("%s is refused", async (name) => {
    await expect(fns.fnReadYamlFile(path.join(tmp) + path.sep + name)).rejects.toThrow(/server's own secrets/);
    await expect(fns.fnReadJsonFile(path.join(tmp) + path.sep + name)).rejects.toThrow(/server's own secrets/);
  });

  test.runIf(fs.existsSync("/proc/self/environ"))("the environment of a process is refused", async () => {
    for (const p of ["/proc/self/environ", "//proc/self/environ", "/proc/self/../self/environ", `/proc/${process.pid}/environ`, "/proc/self/root/proc/self/environ"]) {
      await expect(fns.fnReadYamlFile(p), p).rejects.toThrow(/server's own secrets/);
    }
  });

  test("an open file's number is no path", async () => {
    const fd = fs.openSync(at("servers.yaml"), "r");
    await expect(fns.fnReadYamlFile(fd)).rejects.toThrow(/must be a text/);
    fs.closeSync(fd);
  });
});
