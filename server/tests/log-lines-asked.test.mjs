// GET /api/v2/log : the last lines of the log, 1000 when none are asked and 10000 at most, so no
// request makes the server read a whole day's file (that is its download).
import { test, expect } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
const { linesToRead } = await import("../src/controllers/v2/log.controller.js");

test("the lines asked, within their bounds", () => {
  expect(linesToRead(undefined)).toBe(1000);
  expect(linesToRead("200")).toBe(200);
  expect(linesToRead("5000")).toBe(5000);
  expect(linesToRead("10000000")).toBe(10000);
  for (const none of ["0", "-5", "12.5", "abc"]) expect(linesToRead(none)).toBe(1000);
});
