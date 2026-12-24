// The expression examples of help.yaml (the app's help and the documentation), run as a form runs
// them : put on one line, their placeholders replaced, then evaluated. People paste them as they
// are, so each must give what it says.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import yaml from "yaml";

// the credential the examples name, without a database
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: { findByName: async () => ({ user: "me", password: "secret" }) },
}));

const { default: Expression } = await import("../src/models/expression.model.js");
const { evalSandbox } = await import("../src/lib/formEngine/node/sandbox.js");
const { spliceExpressionValues } = await import("../src/lib/formEngine/placeholders.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const help = yaml.parse(fs.readFileSync(path.join(here, "../help.yaml"), "utf8"));
const RECORDS = [
  { name: "bob", age: 5, email: "b@x", relations: { spouse: "eve" } },
  { name: "Tom", age: 4, email: "t@x", relations: { spouse: "ann" } },
];
const HEROES = [
  { name: "Spiderman", has_ability: true, ability: "Can do whatever a spider can" },
  { name: "Superman", has_ability: true, ability: "Superstrong,Flying,Laserbeams" },
  { name: "FamilyGuy", has_ability: false },
  { name: "Wolverine", has_ability: true, ability: "Enhanced healing" },
];

/**
 * An example of the Expressions chapter.
 *
 * Args:
 *   section (string): Local Expressions or Remote Expressions.
 *   name (string): the example's name.
 *
 * Returns:
 *   string: its code.
 */
function example(section, name) {
  const chapter = help.find((x) => x.name === "Expressions");
  return chapter.help.find((x) => x.name === section).examples.find((x) => x.name === name).code;
}

/**
 * Runs a local example as a runLocal field does.
 *
 * Args:
 *   code (string): the expression.
 *   values (object): the fields its placeholders name.
 *
 * Returns:
 *   any: its result.
 */
const local = (code, values) => evalSandbox(spliceExpressionValues(code, values, Object.keys(values)));

let server;
let dir;
let base;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-help-"));
  fs.writeFileSync(path.join(dir, "file.json"), JSON.stringify(RECORDS));
  fs.writeFileSync(path.join(dir, "file.yaml"), yaml.stringify(RECORDS));
  fs.writeFileSync(path.join(dir, "a.log"), "");
  fs.writeFileSync(path.join(dir, "catalog"), "");
  server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ records: RECORDS }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs a remote example's call (what stands before its first comment) as a server expression does,
 * on this test's files and web server.
 *
 * Args:
 *   name (string): the example's name.
 *
 * Returns:
 *   Promise<any>: its result.
 */
function remote(name) {
  const call = example("Remote Expressions", name).split(/\n\s*\n/)[0]
    .replace("https://resturl/api/", base).replace("'/tmp/file", `'${dir}/file`).replace("'/tmp'", `'${dir}'`);
  return Expression.execute(spliceExpressionValues(call, {}), true);
}

describe("the local examples of help.yaml", () => {
  test("object-array manipulation", () => {
    expect(local(example("Local Expressions", "object-array manipulation"), { mylist: HEROES })).toEqual([
      { name: "Superman", ability: "Superstrong,Flying,Laserbeams" },
      { name: "Spiderman", ability: "Can do whatever a spider can" },
    ]);
  });

  test("filter and sort of the expression property", () => {
    const text = fs.readFileSync(path.join(here, "../help.yaml"), "utf8");
    const code = /name: Filter and sort an array of objects\n\s+code: \|\n[\s\S]*?expression: \|\n([\s\S]*?)\n\s+runLocal/.exec(text)[1];
    const result = local(code, { mylist: HEROES });
    expect(result.map((x) => x.name)).toEqual(["Spiderman", "Superman", "Wolverine"]);
    expect(result[2]).toEqual({ name: "Wolverine", ability: "Enhanced healing" });
  });

  test("vanilla javascript over several lines", () => {
    const code = example("Local Expressions", "object-array manipulation with vanilla javascript");
    const people = [{ name: "Bob", age: 5 }, { name: "Tom", age: 10 }, { name: "Paul", age: 30 }, { name: "Tom", age: 40 }];
    const part = (title) => code.split(`// ${title}\n`)[1].split("/* result")[0];
    expect(local(part("filter and addition"), { mylist: people })).toEqual([
      { name: "Bob", age: 5, diff: 15 }, { name: "Tom", age: 10, diff: 10 },
    ]);
    expect(local(part("make temp function"), { mylist: people })).toEqual([
      { name: "Paul", age: 30, preview: "Paul (30)" }, { name: "Tom", age: 40, preview: "Tom (40)" },
    ]);
  });

  test("calculation and html table", () => {
    expect(local(example("Local Expressions", "calculation"), { field1: 1, field2: 2 })).toBe(6);
    expect(local(example("Local Expressions", "convert array of objects to html-table"), { my_array_field: [{ a: 1 }] })).toContain("<td>1</td>");
  });
});

describe("the remote examples of help.yaml", () => {
  test("a file gives a list of names", async () => {
    expect(await remote("read json file")).toEqual(["bob", "Tom"]);
    expect(await remote("read yaml file")).toEqual(["bob", "Tom"]);
  });

  test("a directory gives its .log files only", async () => {
    expect((await remote("list files in a directory")).map((x) => x.name)).toEqual(["a.log"]);
  });

  test("the rest calls give a sorted list", async () => {
    expect(await remote("rest api with basic authentication")).toEqual([
      { name: "Tom", email: "t@x", spouse: "ann" }, { name: "bob", email: "b@x", spouse: "eve" },
    ]);
    for (const name of ["rest api with token authentication", "rest api with secured token authentication"]) {
      expect(await remote(name)).toEqual([{ name: "Tom", age: 4 }, { name: "bob", age: 5 }]);
    }
    expect(await remote("rest api with custom headers")).toEqual([{ name: "Tom" }, { name: "bob" }]);
  });
});
