// The variables the app no longer has (lib/retiredEnv.js) : those still set said once at start, in one line.
import { readFileSync } from "node:fs";
import { test, expect } from "vitest";
import { RETIRED_ENV, isRetired, retiredEnvWarnings } from "../src/lib/retiredEnv.js";

test("those set are said in one line, none when none is", () => {
  expect(retiredEnvWarnings({})).toEqual([]);
  expect(retiredEnvWarnings({ JOBS_LIST_SIZE: "", LOG_LEVEL: "info" })).toEqual([]);
  const said = retiredEnvWarnings({ JOBS_LIST_SIZE: "500", LOG_CONSOLE_LEVEL: "debug" });
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/^No longer used, .*LOG_CONSOLE_LEVEL \(.*JOBS_LIST_SIZE \(/);
});

test("the start says them, and none is documented any more", () => {
  expect(readFileSync(new URL("../src/app-start.js", import.meta.url), "utf8")).toMatch(/of retiredEnvWarnings\(\)\) logger\.deprecated\(/);
  const help = readFileSync(new URL("../help.yaml", import.meta.url), "utf8");
  for (const name of Object.keys(RETIRED_ENV)) expect(help).not.toMatch(new RegExp(`name: ${name}\\b`));
  expect(isRetired("LOG_LEVEL")).toBe(false);
});
