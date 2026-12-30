// Who asks ($(__user__...)) and the form's repository ($(__repository__...)) in a form's query are
// the server's answer, never the caller's (lib/queryPolicy.js), as they are in an expression.
import { describe, test, expect } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { resolveFormQuery, substitute } = await import("../src/lib/queryPolicy.js");
const { replacePlaceholderInString } = await import("../src/lib/formEngine/placeholders.js");

const alice = { username: "alice", groups: ["ldap/a", "ldap/b"], email: null, options: { showLogs: true } };
const own = { name: "infra", path: "/repos/infra" };

/** the values and the sql of a query on a form, what the caller sent given */
async function run(query, values, { user = alice, form = {}, subformName } = {}) {
  const field = { name: "q", query, dbConfig: "cmdb" };
  const formObj = { name: "Servers", ownRepository: own, fields: subformName ? [] : [field], subforms: subformName ? [{ name: subformName, fields: [field] }] : [], ...form };
  const out = await resolveFormQuery({ user, formName: "Servers", subformName, fieldName: "q", values, formConfig: { constants: {}, forms: [formObj] } });
  return { values: out.values, sql: substitute(out.query, out.values) };
}

describe("a query reading who asks", () => {
  test("the caller's value is discarded", async () => {
    const { sql } = await run("SELECT name FROM vms WHERE owner = '$(__user__.username)'", { "__user__.username": "bob" });
    expect(sql).toBe("SELECT name FROM vms WHERE owner = 'alice'");
  });

  test("in a list row or a wizard step too, the repository as well", async () => {
    const { sql } = await run("SELECT '$(__user__.username)', '$(__repository__.name)'", { "__user__.username": "bob", "__repository__.name": "other" }, { subformName: "row" });
    expect(sql).toBe("SELECT 'alice', 'infra'");
  });

  test("one group by its place, and a value not sent at all", async () => {
    expect((await run("SELECT '$(__user__.groups[1])'", {})).sql).toBe("SELECT 'ldap/b'");
  });

  test("a property the user does not have is never the caller's", async () => {
    expect((await run("SELECT '$(__user__.team)'", { "__user__.team": "admins" })).sql).toBe("SELECT undefined");
  });

  test("a form in no repository reads both empty", async () => {
    expect((await run("SELECT '$(__repository__.path)'", { "__repository__.path": "/etc" }, { form: { ownRepository: undefined } })).sql).toBe("SELECT ''");
  });

  test("the field values are still the caller's", async () => {
    expect((await run("SELECT '$(city.name)', '$(__user__.username)'", { "city.name": "Ghent" })).sql).toBe("SELECT 'Ghent', 'alice'");
  });

  test("the text is the one the form engine gives", async () => {
    const names = ["__user__", "__user__.username", "__user__.groups", "__user__.groups[0]", "__user__.email", "__user__.options", "__repository__.path"];
    const { values } = await run(names.map((n) => `$(${n})`).join(" "), {});
    const ctx = { values: { __user__: alice, __repository__: own }, fieldOptions: { __user__: { type: "expression" }, __repository__: { type: "expression" } } };
    for (const n of names) expect(values[n], n).toEqual(replacePlaceholderInString(`$(${n})`, ctx).resolved[n]);
  });
});
