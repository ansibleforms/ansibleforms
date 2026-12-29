// The logger's own level, deprecated : for what still works but goes in a later version. It ranks
// with a warning (a LOG_LEVEL that keeps warnings keeps it), is written as deprecated in the log,
// and reaches a syslog server as a warning - winston-syslog refuses a level syslog does not have.
import { describe, test, expect, vi } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
delete process.env.LOG_SYSLOG_HOST;

vi.unmock("../src/lib/logger.js");
const { default: logger, syslogTransportFor } = await vi.importActual("../src/lib/logger.js");
const MESSAGE = Symbol.for("message");
const LEVEL = Symbol.for("level");

/**
 * What a transport is handed for a call of the logger.
 *
 * Args:
 *   transport (object): the transport, its log() replaced.
 *   write (function): the call.
 *
 * Returns:
 *   Promise<object[]>: the entries it got.
 */
async function entriesOf(transport, write) {
  const got = [];
  transport.log = (info, done) => { got.push(info); done(); };
  logger.add(transport);
  write();
  await new Promise((resolve) => setTimeout(resolve, 20));
  logger.remove(transport);
  return got;
}

describe("logger.deprecated", () => {
  test("is kept by every level that keeps warnings, and by none above", () => {
    const { levels } = logger;
    expect(levels.deprecated).toBe(levels.warning);
    expect(levels.deprecated).toBeGreaterThan(levels.error);
    expect(typeof logger.deprecated).toBe("function");
  });

  test("a syslog server gets it as a warning", async () => {
    const transport = syslogTransportFor({ name: "siem", host: "127.0.0.1", port: 9, protocol: "udp4" }, "warning");
    const got = await entriesOf(transport, () => logger.deprecated("x is deprecated"));
    expect(got).toHaveLength(1);
    expect(got[0][LEVEL]).toBe("warning");
    expect(got[0][MESSAGE]).toMatch(/ warning: x is deprecated$/);
  });
});
