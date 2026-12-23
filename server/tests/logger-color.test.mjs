// winston's syslog levels call the warning level `warning`, not `warn`. The colour map and the
// live LOG_COLOR_WARN applier used the short name, so warning lines never matched an entry and
// stayed uncoloured even when LOG_COLOR_WARN was set.
import { test, expect, afterAll } from "vitest";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
process.env.MANAGED_ENV_PATH ||= path.join(os.tmpdir(), `af-logger-color-${process.pid}.env`);
delete process.env.LOG_FORMAT;
delete process.env.LOG_SYSLOG_HOST;
process.env.LOG_COLOR_WARN = "\x1b[35m";

const { default: logger } = await import("../src/lib/logger.js");
const { default: Env } = await import("../src/lib/envSettings.js");

const consoleTransport = logger.transports.find((t) => t.constructor?.name === "Console");
const formatted = async (level) => {
  const info = await consoleTransport.format.transform({ level, message: "probe" });
  return info[Symbol.for("message")];
};

test("LOG_COLOR_WARN colours warning lines from the start", async () => {
  expect(await formatted("warning")).toContain("\x1b[35mwarning: probe");
});

test("changing LOG_COLOR_WARN applies its colour to warning lines live", async () => {
  expect(Env.applyLive("LOG_COLOR_WARN", "\x1b[36m")).toBe(true);
  expect(await formatted("warning")).toContain("\x1b[36mwarning: probe");
});

afterAll(() => logger.close());
