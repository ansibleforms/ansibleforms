// The variables of the Designer's files of before 7.12.0 (config.yaml, its database copy, the local
// folders, the restore points' days) : still read once by the import, each said at start when set.
import { test, expect } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { contentEnvWarnings, DEPRECATED_CONTENT_ENV } = await import("../src/lib/contentImport.js");

test("each one set is said, none when none is", () => {
  expect(contentEnvWarnings({})).toEqual([]);
  expect(contentEnvWarnings({ CONFIG_PATH: "" })).toEqual([]);
  const said = contentEnvWarnings({ CONFIG_PATH: "/app/config.yaml", WORKFLOWS_PATH: "/w", OLD_BACKUP_DAYS: "60", PORT: "443" });
  expect(said).toHaveLength(3);
  expect(said[0]).toMatch(/^CONFIG_PATH is deprecated since 7\.12\.0 \(removed in 8\.0\)/);
  expect(said[2]).toMatch(/^OLD_BACKUP_DAYS is deprecated and ignored/);
});

test("the local inventories' folder is not one : the runners still read it", () => {
  expect(DEPRECATED_CONTENT_ENV).not.toContain("INVENTORY_PATH");
});
