// The pool's connections have no default database (db.config.js sets none) : every statement
// names its tables AnsibleForms.<table>. A multi-table DELETE resolves the aliases it deletes
// from (DELETE c FROM AnsibleForms.`x` c JOIN ...) against the default database all the same, so
// it failed with "No database selected" : the Paused jobs task removed the checkpoints of ended
// jobs that way, and logged a query error every five minutes (and failed CI's database job when
// it ran during its log check). The statement is now a plain DELETE with a subquery, and a query
// error quotes its statement, so the next one can be found from the log alone.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ============================================================================
// A pool that answers as MySQL does on a connection without a default database
// ============================================================================

// a DELETE of an alias, or of a table the statement names without its database
const NEEDS_DEFAULT_DATABASE = /\bDELETE\s+(?!FROM\b)[`\w]+(\s*,\s*[`\w]+)*\s+FROM\b/i;

let calls = [];
vi.mock("mysql2/promise", () => ({
  default: {
    createPool: () => ({
      on() { return this; },
      end: async () => {},
      query: async (sql, vars) => {
        calls.push({ sql, vars });
        if (NEEDS_DEFAULT_DATABASE.test(sql)) {
          throw Object.assign(new Error("No database selected"), { code: "ER_NO_DB_ERROR", errno: 1046 });
        }
        return [{ affectedRows: 3 }];
      },
    }),
  },
}));

const logged = { error: [] };
// the logger the test config puts in place of ../lib/logger.js (vitest.config.js)
vi.mock("./__mocks__/logger.js", () => ({
  default: {
    error: (m) => logged.error.push(String(m)),
    warning: () => {}, notice: () => {}, info: () => {}, debug: () => {},
  },
}));

const { default: mysql, quotedSql } = await import("../src/models/db.model.js");
const { removeEndedCheckpoints } = await import("../src/lib/jobCheckpoints.js");

beforeEach(() => {
  calls = [];
  logged.error = [];
});

// ============================================================================
// The checkpoints of ended jobs
// ============================================================================

describe("the checkpoints of the jobs no longer under way", () => {
  test("are removed with a plain DELETE that needs no default database", async () => {
    assert.equal(await removeEndedCheckpoints(), 3);
    assert.equal(calls.length, 1);
    const { sql } = calls[0];
    assert.match(sql, /^DELETE FROM AnsibleForms.`job_checkpoints` WHERE /);
    assert.match(sql, /SELECT id FROM AnsibleForms.`jobs` WHERE status IN \('running','paused'\)/);
    assert.deepEqual(logged.error, []);
  });
});

// ============================================================================
// No other statement deletes through an alias
// ============================================================================

/**
 * Every .js file under a folder.
 *
 * Args:
 *   dir (string): the folder.
 *
 * Returns:
 *   string[]: the files' paths.
 */
function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return jsFiles(full);
    return e.name.endsWith(".js") ? [full] : [];
  });
}

describe("the server's statements", () => {
  test("never delete through an alias, which needs a default database", () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
    const found = [];
    for (const file of jsFiles(src)) {
      fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        // comments may say how it was done before
        const code = line.trim();
        if (code.startsWith("//") || code.startsWith("*")) return;
        if (NEEDS_DEFAULT_DATABASE.test(code)) found.push(`${path.relative(src, file)}:${i + 1}`);
      });
    }
    assert.deepEqual(found, []);
  });
});

// ============================================================================
// A query error quotes its statement
// ============================================================================

describe("a query error", () => {
  test("quotes the statement, never its parameters", async () => {
    await assert.rejects(
      mysql.do("DELETE c FROM AnsibleForms.`job_checkpoints` c WHERE c.job_id = ?", ["s3cret"]),
      /No database selected/
    );
    assert.equal(logged.error.length, 1);
    assert.match(logged.error[0], /Query error: Error: No database selected \(in: DELETE c FROM AnsibleForms.`job_checkpoints` c WHERE c.job_id = \?\)/);
    assert.doesNotMatch(logged.error[0], /s3cret/);
  });

  test("a long statement is quoted on one line and cut", () => {
    const long = "SELECT a,\n  b\n FROM AnsibleForms.`jobs` WHERE " + "x = 1 AND ".repeat(50) + "1";
    const quoted = quotedSql(long);
    assert.ok(quoted.startsWith("SELECT a, b FROM AnsibleForms.`jobs` WHERE x = 1"));
    assert.equal(quoted.length, 201);
    assert.ok(quoted.endsWith("…"));
    assert.equal(quotedSql({ sql: "SELECT 1" }), "SELECT 1");
  });
});
