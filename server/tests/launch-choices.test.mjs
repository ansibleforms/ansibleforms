// A launch only carries choices the form offers : a radio's values, an option that can be picked,
// and options that could be loaded (formEngine/resolve.js checkChoice).
import { describe, test, expect } from "vitest";
import { resolveForm } from "../src/lib/formEngine/resolve.js";
import { evalSandbox } from "../src/lib/formEngine/node/sandbox.js";

const services = {
  evalSandbox,
  query: async () => { throw new Error("no connection"); },
  serverExpression: async (e) => {
    if (e.includes("down")) throw new Error("no connection");
    return [{ name: "a", full: "no" }, { name: "b", full: "1" }];
  },
};
const run = (field, values, more = []) => resolveForm({ form: { name: "F", fields: [...more, field] }, values, services });
const ok = async (field, value) => (await run(field, { f: value })).complete;

describe("a radio", () => {
  const radio = { name: "f", type: "radio", disabledColumn: "off", values: ["dev", { label: "Test", value: "test" }, { label: "Two", value: 2 }, { label: "Prod", value: "prod", off: "yes" }] };

  test("takes one of its values", async () => {
    for (const v of ["dev", "test", 2]) expect(await ok(radio, v), String(v)).toBe(true);
    // a number sent as a text is the choice's own value
    expect((await run(radio, { f: "2" }))._values.f).toBe(2);
  });

  test("refuses any other value, a label, and one that cannot be picked", async () => {
    for (const v of ["nope", "Test", "prod", ["dev"], { value: "dev" }]) expect(await ok(radio, v), JSON.stringify(v)).toBe(false);
    expect((await run(radio, { f: "nope" })).invalid).toEqual(["f"]);
  });

  test("may stay empty, unless it is required", async () => {
    for (const v of [undefined, null, ""]) expect(await ok(radio, v)).toBe(true);
    expect((await run({ ...radio, required: true }, {})).missing).toEqual(["f"]);
  });

  test("keeps the default its author wrote ; one built from a field is checked", async () => {
    expect(await ok({ ...radio, default: "legacy" }, "legacy")).toBe(true);
    const text = { name: "t", type: "text" };
    expect((await run({ ...radio, default: "$(t)" }, { t: "nope", f: "nope" }, [text])).complete).toBe(false);
  });

  test("hidden, is not checked", async () => {
    const show = { name: "show", type: "checkbox" };
    expect((await run({ ...radio, dependencies: [{ name: "show", values: [true] }] }, { show: false, f: "nope" }, [show])).complete).toBe(true);
  });
});

describe("an enum", () => {
  const loaded = { name: "f", type: "enum", expression: "list()", disabledColumn: "full" };
  const down = { name: "f", type: "enum", expression: "down()" };

  test("refuses an option that cannot be picked, one of several too", async () => {
    expect(await ok(loaded, { name: "a", full: "no" })).toBe(true);
    expect(await ok(loaded, { name: "b", full: "1" })).toBe(false);
    expect(await ok(loaded, "b")).toBe(false);
    expect(await ok({ ...loaded, multiple: true }, ["a", "b"])).toBe(false);
  });

  test("whose options did not load : a value is refused, nothing chosen passes", async () => {
    const res = await run(down, { f: "x" });
    expect(res.complete).toBe(false);
    expect(res.invalid).toEqual(["f"]);
    expect(res.fields[0].unverified).toBe(true);
    for (const v of [undefined, null, "", [], "__auto__"]) expect(await ok(down, v), JSON.stringify(v)).toBe(true);
    expect(await ok({ name: "f", type: "query", query: "select 1", dbConfig: "d" }, "x")).toBe(false);
    expect(await ok({ ...down, expression: "list('$(gone)')" }, "x")).toBe(false);
  });

  test("whose options did not load keeps the default its author wrote", async () => {
    expect(await ok({ ...down, default: "small" }, "small")).toBe(true);
    expect((await run({ ...down, default: "small" }, {})).complete).toBe(true);
  });

  test("with no list at all offers nothing", async () => {
    expect(await ok({ name: "f", type: "enum" }, "x")).toBe(false);
  });
});
