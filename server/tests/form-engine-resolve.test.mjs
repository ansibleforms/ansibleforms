// The stateless, dependency-ordered form resolution behind the MCP resolve_field tool.
import { describe, test, expect, vi } from "vitest";
import { resolveForm } from "../src/lib/formEngine/resolve.js";
import { evalSandbox } from "../src/lib/formEngine/node/sandbox.js";

const form = {
  name: "Create volume",
  fields: [
    { name: "cluster", type: "enum", runLocal: true, expression: "['c1','c2']", default: "__auto__", required: true },
    { name: "svm", type: "enum", runLocal: true, expression: "({c1:['s1','s2'], c2:['s3']})['$(cluster)']", required: true },
    { name: "volume_name", type: "text", default: "$(svm)_vol", required: true },
    { name: "size", type: "number", default: 10 },
    { name: "double", type: "number", default: "2 * $(size)", evalDefault: true },
    { name: "advanced", type: "checkbox" },
    { name: "advanced_opt", type: "text", required: true, dependencies: [{ name: "advanced", values: [true] }] },
    { name: "summary", type: "local", expression: "'$(svm)' + ':' + '$(volume_name)'" },
    { name: "upper", type: "expression", expression: "fn.upper('$(svm)')" },
    { name: "aggr", type: "enum", query: "select name from aggr where svm='$(svm)'", dbConfig: "db", valueColumn: "name" },
  ],
};

function services() {
  return {
    evalSandbox,
    serverExpression: vi.fn(async (expr) => `server:${expr}`),
    query: vi.fn(async () => [{ name: "aggr1" }, { name: "aggr2" }]),
  };
}

const byName = (res) => Object.fromEntries(res.fields.map((f) => [f.name, f]));

describe("resolveForm", () => {
  test("with nothing filled in, the first choice is asked and what hangs off it waits", async () => {
    const res = await resolveForm({ form, services: services() });
    const f = byName(res);
    expect(f.cluster.options).toEqual(["c1", "c2"]);
    expect(f.cluster.value).toBe("__auto__");
    expect(f.cluster.needsInput).toBe(true);
    expect(f.svm.status).toBe("waiting");
    expect(f.svm.waitingFor).toEqual(["cluster"]);
    expect(f.volume_name.status).toBe("waiting");
    expect(f.double.value).toBe(20);
    expect(res.missing).toEqual(["cluster"]);
    expect(res.complete).toBe(false);
  });

  test("each answer unlocks the next level", async () => {
    const res = await resolveForm({ form, values: { cluster: "c1" }, services: services() });
    const f = byName(res);
    expect(f.svm.options).toEqual(["s1", "s2"]);
    expect(f.svm.needsInput).toBe(true);
    expect(f.volume_name.waitingFor).toEqual(["svm"]);
    expect(res.missing).toEqual(["svm"]);
  });

  test("a complete form: defaults, computed fields, queries and hidden fields", async () => {
    const svc = services();
    const res = await resolveForm({ form, values: { cluster: "c1", svm: "s1" }, services: svc });
    const f = byName(res);
    expect(f.volume_name.value).toBe("s1_vol");
    expect(f.volume_name.source).toBe("default");
    expect(f.advanced.value).toBe(false);
    expect(f.advanced_opt.visible).toBe(false);
    expect(f.advanced_opt.status).toBe("hidden");
    expect(f.summary.value).toBe("s1:s1_vol");
    expect(f.upper.value).toBe('server:fn.upper("s1")');
    expect(f.aggr.options).toEqual([{ name: "aggr1" }, { name: "aggr2" }]);
    // the query gets the raw placeholder map, never finished SQL
    expect(svc.query).toHaveBeenCalledWith(expect.objectContaining({ name: "aggr" }), { svm: "s1" });
    expect(res.complete).toBe(true);
    expect(res._values.summary).toBe("s1:s1_vol");
  });

  test("a field shown by its dependencies becomes required input", async () => {
    const res = await resolveForm({ form, values: { cluster: "c1", svm: "s1", advanced: true }, services: services() });
    const f = byName(res);
    expect(f.advanced_opt.visible).toBe(true);
    expect(f.advanced_opt.needsInput).toBe(true);
    expect(res.missing).toEqual(["advanced_opt"]);
  });

  test("a choice not among the options is flagged", async () => {
    const res = await resolveForm({ form, values: { cluster: "c1", svm: "s3" }, services: services() });
    expect(byName(res).svm.notInOptions).toBe(true);
    expect(res.warnings.some((w) => w.includes("'svm'"))).toBe(true);
  });

  test("a computed field ignores a value the caller sends for it", async () => {
    const res = await resolveForm({ form, values: { cluster: "c1", svm: "s1", summary: "forged" }, services: services() });
    expect(byName(res).summary.value).toBe("s1:s1_vol");
  });

  test("`only` resolves the field and what it depends on, nothing else", async () => {
    const svc = services();
    const res = await resolveForm({ form, values: { cluster: "c2" }, only: "svm", services: svc });
    expect(res.fields.map((f) => f.name)).toEqual(["cluster", "svm"]);
    expect(byName(res).svm.options).toEqual(["s3"]);
    expect(svc.query).not.toHaveBeenCalled();
    expect(svc.serverExpression).not.toHaveBeenCalled();
  });

  test("a failing server expression falls back to the default and says why", async () => {
    const svc = services();
    svc.serverExpression.mockRejectedValue(new Error("Abuse attempt"));
    const res = await resolveForm({
      form: { name: "f", fields: [{ name: "x", type: "expression", expression: "fn.a()", default: "dflt" }] },
      services: svc,
    });
    expect(res.fields[0]).toMatchObject({ status: "error", value: "dflt", error: "Abuse attempt" });
  });

  test("constants, varsFiles data and __user__ are readable, a same-named field wins", async () => {
    const res = await resolveForm({
      form: { name: "f", fields: [
        { name: "a", type: "local", expression: "'$(CONST)-$(varkey)-$(__user__.username)'" },
        { name: "CONST", type: "text", default: "field" },
      ] },
      constants: { CONST: "constant" },
      vars: { varkey: "v" },
      user: { username: "bob", roles: ["default"] },
      services: services(),
    });
    expect(byName(res).a.value).toBe("field-v-bob");
  });

  test("a circular reference does not hang the resolution", async () => {
    const res = await resolveForm({
      form: { name: "f", fields: [
        { name: "x", type: "expression", runLocal: true, expression: "'$(y)' + 'x'" },
        { name: "y", type: "expression", runLocal: true, expression: "'$(x)' + 'y'" },
      ] },
      services: services(),
    });
    expect(res.warnings.some((w) => w.includes("circular"))).toBe(true);
    expect(res.fields.every((f) => f.status !== "pending")).toBe(true);
  });

  test("an evalDefault value from the caller is a literal, not code", async () => {
    const res = await resolveForm({
      form: { name: "f", fields: [
        { name: "name", type: "text" },
        { name: "len", type: "number", default: "'$(name)'.length", evalDefault: true },
      ] },
      values: { name: "x'.length; this.constructor.constructor('return process')(); '" },
      services: services(),
    });
    expect(byName(res).len.value).toBe("x'.length; this.constructor.constructor('return process')(); '".length);
  });

  test("password values are never echoed back", async () => {
    const res = await resolveForm({
      form: { name: "f", fields: [{ name: "pw", type: "password", required: true }] },
      values: { pw: "s3cret" },
      services: services(),
    });
    expect(byName(res).pw.value).toBe("********");
    expect(res._values.pw).toBe("s3cret");
  });

  describe("choices are normalised to the option records (MCP beta feedback)", () => {
    const clusterForm = {
      name: "f",
      fields: [
        { name: "cluster", type: "enum", runLocal: true, required: true, valueColumn: "name",
          expression: "[{name:'bb8', management_ip:'172.16.56.1'},{name:'r2d2', management_ip:'172.16.56.2'}]" },
        { name: "svm", type: "enum", query: "select * from svm where ip='$(cluster.management_ip)'", dbConfig: "db" },
        { name: "volumes", type: "enum", multiple: true, required: true, valueColumn: "name",
          runLocal: true, expression: "[{name:'vol1', size:1},{name:'vol2', size:2}]" },
        { name: "plan", type: "local", expression: "$(volumes_json)" },
      ],
    };

    test("a valueColumn value becomes the whole record, so other columns resolve", async () => {
      const svc = services();
      const res = await resolveForm({ form: clusterForm, values: { cluster: "bb8", volumes: ["vol1"] }, services: svc });
      const f = byName(res);
      expect(f.cluster.value).toEqual({ name: "bb8", management_ip: "172.16.56.1" });
      expect(svc.query).toHaveBeenCalledWith(expect.objectContaining({ name: "svm" }), { "cluster.management_ip": "172.16.56.1" });
      expect(f.volumes.value).toEqual([{ name: "vol1", size: 1 }]);
      expect(res.invalid).toEqual([]);
    });

    test("a partial record becomes the whole record", async () => {
      const res = await resolveForm({ form: clusterForm, values: { cluster: { name: "r2d2" }, volumes: [{ name: "vol2" }] }, services: services() });
      expect(byName(res).cluster.value).toEqual({ name: "r2d2", management_ip: "172.16.56.2" });
      expect(byName(res).volumes.value).toEqual([{ name: "vol2", size: 2 }]);
    });

    test("a value that is no option makes the form incomplete", async () => {
      const res = await resolveForm({ form: clusterForm, values: { cluster: "bb8", volumes: ["vol1", "nope"] }, services: services() });
      expect(res.invalid).toEqual(["volumes"]);
      expect(res.complete).toBe(false);
    });

    test("without valueColumn a scalar matches the previewColumn, not the first key", async () => {
      const res = await resolveForm({
        form: { name: "f", fields: [{ name: "cluster", type: "enum", previewColumn: "name", columns: ["name", "management_ip"],
          values: [{ management_ip: "172.16.56.1", name: "bb8" }, { management_ip: "172.16.57.1", name: "r2d2" }] }] },
        values: { cluster: "bb8" },
        services: services(),
      });
      expect(byName(res).cluster.value).toEqual({ management_ip: "172.16.56.1", name: "bb8" });
      expect(res.invalid).toEqual([]);
    });

    test("a static enum is normalised the same way", async () => {
      const res = await resolveForm({
        form: { name: "f", fields: [{ name: "size", type: "enum", valueColumn: "id", values: [{ id: "s", gb: 10 }, { id: "m", gb: 50 }] }] },
        values: { size: "m" },
        services: services(),
      });
      expect(byName(res).size.value).toEqual({ id: "m", gb: 50 });
    });
  });

  test("a fixed value is kept as it is, false, 0 and an empty string included", async () => {
    const fields = [
      { name: "enabled", type: "expression", value: false },
      { name: "count", type: "expression", value: 0 },
      { name: "suffix", type: "expression", value: "" },
      { name: "settings", type: "yaml", value: false },
      { name: "region", type: "expression", value: "eu" },
      { name: "copy", type: "expression", runLocal: true, expression: "[$(enabled), $(count)]" },
    ];
    const res = await resolveForm({ form: { name: "x", fields }, services: services() });
    const f = byName(res);
    expect(f.enabled.value).toBe(false);
    expect(f.count.value).toBe(0);
    expect(f.suffix.value).toBe("");
    expect(f.settings.value).toBe(false);
    expect(f.region.value).toBe("eu");
    expect(f.copy.value).toEqual([false, 0]);
  });
});

describe("list rows", () => {
  const rowForm = {
    name: "t",
    subforms: [{ name: "row", type: "subform", fields: [
      { name: "vol", type: "enum", query: "select name from vol where svm='$(__parent__.svm)'", dbConfig: "db", valueColumn: "name" },
    ] }],
    fields: [
      { name: "svm", type: "text" },
      { name: "rows", type: "list", subform: "row" },
    ],
  };

  test("a row's queries go to its subform's services, after the parent field they read", async () => {
    const rowQuery = vi.fn(async () => [{ name: "v1" }]);
    const svc = { ...services(), forSubform: vi.fn(() => ({ ...services(), query: rowQuery })) };
    const res = await resolveForm({ form: rowForm, values: { svm: "s1", rows: [{ vol: "v1", __output__: {} }] }, services: svc });
    expect(svc.forSubform).toHaveBeenCalledWith("row");
    expect(rowQuery).toHaveBeenCalledTimes(1);
    expect(rowQuery.mock.calls[0][1]).toEqual({ "__parent__.svm": "s1" });
    expect(res.complete).toBe(true);
    expect(res._values.rows[0].vol).toEqual({ name: "v1" });
  });

  test("a list whose rows read a parent field that reads the list back is a cycle, released - not left waiting", async () => {
    const cyc = {
      name: "t",
      subforms: [{ name: "vm", type: "subform", fields: [
        { name: "host", type: "text" },
        { name: "note", type: "local", output: true, expression: "'$(host)' + ' of ' + '$(__parent__.count)'" },
      ] }],
      fields: [
        { name: "vms", type: "list", subform: "vm" },
        { name: "count", type: "local", output: true, expression: "$(vms).length" },
      ],
    };
    const res = await resolveForm({ form: cyc, values: { vms: [{ host: "a", __output__: {} }] }, services: services() });
    expect(res.waiting).toEqual([]);
    expect(res.warnings.join("\n")).toMatch(/circular reference/);
  });

  describe("verifyUntouched: an untouched row must be one the list's own source produces", () => {
    const aclForm = {
      name: "t",
      subforms: [{ name: "acl", type: "subform", fields: [
        { name: "who", type: "text", required: true, regex: { expression: "^[a-z]+$", description: "lower case only" } },
        { name: "perm", type: "text", default: "read" },
      ] }],
      fields: [
        // existing entries - one of which breaks today's rule, as old data does
        { name: "acls", type: "list", subform: "acl", runLocal: true, expression: "[{who:'bob',perm:'full'},{who:'Old_Admin',perm:'full'}]" },
      ],
    };
    const run = (acls) => resolveForm({ form: aclForm, values: { acls }, services: services(), verifyUntouched: true });

    test("the existing rows, untouched, pass exactly as sent - even the one that breaks a rule", async () => {
      const res = await run([{ who: "bob", perm: "full" }, { who: "Old_Admin", perm: "full" }]);
      expect(res.complete).toBe(true);
      expect(res._values.acls).toEqual([{ who: "bob", perm: "full" }, { who: "Old_Admin", perm: "full" }]);
    });

    test("a plain row the source does not produce is resolved and validated", async () => {
      const res = await run([{ who: "bob", perm: "full" }, { who: "Forged!" }]);
      expect(res.rowErrors).toEqual({ acls: [{ index: 1, invalid: ["who"], validationErrors: { who: [{ type: "regex", description: "lower case only" }] } }] });
      // and a valid one is filled in by its subform, as the editor would
      const ok = await run([{ who: "carol" }]);
      expect(ok._values.acls[0]).toMatchObject({ who: "carol", perm: "read" });
    });

    test("without verifyUntouched a plain row passes as sent (browser parity)", async () => {
      const res = await resolveForm({ form: aclForm, values: { acls: [{ who: "Forged!" }] }, services: services() });
      expect(res.complete).toBe(true);
    });
  });

  test("more than 500 touched rows in one launch are refused, not resolved", async () => {
    const svc = services();
    const rows = Array.from({ length: 501 }, () => ({ vol: "v1", __output__: {} }));
    const res = await resolveForm({ form: rowForm, values: { svm: "s1", rows }, services: svc });
    const f = res.fields.find((x) => x.name === "rows");
    expect(f.error).toMatch(/too many list rows to resolve \(more than 500/);
    expect(res.invalid).toContain("rows");
    expect(res.complete).toBe(false);
    expect(svc.query).not.toHaveBeenCalled();
  });
});
