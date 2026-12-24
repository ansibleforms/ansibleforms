// #1865 : no stored job holds a password, at any depth.
//   - written (lib/storedJobValues.js, for the routes and MCP) : filtered by the form
//   - from before : cleaned once ; one whose form cannot be loaded is kept, but read by nobody
//   - what the browser filters with is the same function (formEngine/output.js filterStoredFormData)
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const SECRET = "FAKE-1234";

let rows = [];
let forms = {};
const log = { debug: vi.fn(), info: vi.fn(), notice: vi.fn(), warning: vi.fn(), error: vi.fn() };
vi.mock("../src/lib/logger.js", () => ({ default: log }));
vi.mock("../src/lib/i18n.js", () => ({ default: { t: (_req, key) => key } }));
vi.mock("../src/models/crud.model.js", () => ({
  default: {
    findAll: vi.fn(async () => rows.map((r) => ({ ...r }))),
    findById: vi.fn(async (_m, id) => ({ ...rows.find((r) => String(r.id) === String(id)) })),
    create: vi.fn(async (_m, data) => { rows.push({ id: 99, ...data }); return 99; }),
    update: vi.fn(async (_m, data, id) => Object.assign(rows.find((r) => String(r.id) === String(id)), data)),
    delete: vi.fn(async () => true),
  },
}));
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, params) => {
      if (/^SELECT/.test(sql)) return rows.filter((r) => !r.passwords_removed).map((r) => ({ ...r }));
      const row = rows.find((r) => r.id === params[1] && !r.passwords_removed);
      if (row) Object.assign(row, { form_data: params[0], passwords_removed: 1 });
      return { affectedRows: row ? 1 : 0 };
    }),
  },
}));
vi.mock("../src/models/form.model.js", () => ({
  default: {
    load: vi.fn(async (_roles, name) => ({ forms: forms[name] ? [forms[name]] : [] })),
    checkFormRole: (form, roles) => (form.roles || []).some((r) => roles.includes(r)),
  },
}));

const mysql = (await import("../src/models/db.model.js")).default;
const CrudModel = (await import("../src/models/crud.model.js")).default;
const { default: StoredJobs, cleanStoredPasswords } = await import("../src/lib/storedJobValues.js");
const { filterStoredFormData } = await import("../src/lib/formEngine/output.js");
const controller = (await import("../src/controllers/v2/stored-jobs.controller.js")).default;

// a password in a row, in the yaml subform of a row, and in the rows of a list of that one
const key = { name: "key", type: "subform", fields: [{ name: "id", type: "text" }, { name: "secret", type: "password" }] };
const login = { name: "login", type: "subform", fields: [{ name: "user", type: "text" }, { name: "pw", type: "password", model: "auth.pw" }, { name: "keys", type: "list", subform: "key" }] };
const host = { name: "host", type: "subform", fields: [{ name: "ip", type: "text" }, { name: "root", type: "password" }, { name: "login", type: "yaml", subform: "login", model: "cfg.login" }] };
const subforms = [host, login, key];

const loginRow = { user: "u", pw: SECRET, keys: [{ id: "k", secret: SECRET, __output__: { id: "k", secret: SECRET } }], __output__: { user: "u", auth: { pw: SECRET }, keys: [{ id: "k", secret: SECRET }] } };
const hostRow = () => ({ ip: "1", root: SECRET, login: loginRow, __inserted__: true, __output__: { ip: "1", root: SECRET, cfg: { login: loginRow.__output__ } } });
const cleanRow = {
  ip: "1",
  login: { user: "u", keys: [{ id: "k", __output__: { id: "k" } }], __output__: { user: "u", auth: {}, keys: [{ id: "k" }] } },
  __inserted__: true,
  __output__: { ip: "1", cfg: { login: { user: "u", auth: {}, keys: [{ id: "k" }] } } },
};
const values = () => ({ team: "ops", admin_pw: SECRET, hosts: [hostRow()], main: hostRow() });
const cleaned = { team: "ops", hosts: [cleanRow], main: cleanRow };

const row = (over) => ({ id: 1, name: "n", form_name: "Hosts", username: "local/alice", visibility: "private", form_data: JSON.stringify(values()), ...over });
const stored = () => JSON.parse(rows[0].form_data);

async function call(handler, { params = {}, query = {}, body = {}, options = {}, roles = ["default"] } = {}) {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await controller[handler]({ user: { user: { type: "local", username: "alice", roles, options } }, params, query, body }, res);
  return res;
}

// the first record of a list, or the one record answered
const record = (res) => res.body.records?.[0] ?? res.body;

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  forms = {
    Hosts: { name: "Hosts", roles: ["default"], fields: [{ name: "team", type: "text" }, { name: "admin_pw", type: "password" }, { name: "hosts", type: "list", subform: "host" }, { name: "main", type: "yaml", subform: "host" }], subforms },
    Wizard: { name: "Wizard", roles: ["default"], wizard: [{ name: "one", subform: "host" }, { subform: "login", optional: true }, { summary: true }], subforms },
    host: { ...host, subforms: [login, key] },
    Closed: { name: "Closed", roles: ["ops"], fields: [{ name: "team", type: "text" }], subforms: [] },
  };
});

describe("the values a stored job keeps", () => {
  test("no password of a list row or a yaml subform, at any depth, and everything else", () => {
    expect(filterStoredFormData(forms.Hosts, values())).toEqual(cleaned);
  });

  test("a wizard's drafts are filtered, its skipped and completed steps kept", () => {
    const draft = { __wizard__: true, drafts: { one: hostRow(), login: loginRow }, skipped: { login: true }, completed: { one: true, gone: true } };
    const kept = filterStoredFormData(forms.Wizard, draft);
    expect(JSON.stringify(kept)).not.toContain(SECRET);
    expect(kept).toMatchObject({ __wizard__: true, drafts: { one: { ip: "1" }, login: { user: "u" } }, skipped: { login: true } });
    expect(kept.completed).toEqual({ one: true });
  });

  test("the browser filters what it stores, of a form, a wizard and a subform's dialog", () => {
    const page = readFileSync(new URL("../../client/src/pages/form.vue", import.meta.url), "utf8");
    expect(page.match(/filterStoredFormData\(/g)).toHaveLength(3);
    expect(page).not.toMatch(/getData: \(\) => value\b/);
  });
});

describe("the stored jobs api", () => {
  test("a create stores no password, of a form or of a subform's dialog", async () => {
    expect((await call("create", { body: { name: "n", form_name: "Hosts", form_data: JSON.stringify(values()) } })).statusCode).toBe(201);
    expect(stored()).toEqual(cleaned);
    expect(rows[0].passwords_removed).toBe(1);
    rows = [];
    expect((await call("create", { body: { name: "n", form_name: "host", form_data: JSON.stringify(hostRow()) } })).statusCode).toBe(201);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(stored().ip).toBe("1");
  });

  test("a create for a form that is not there, lacks a subform or is not the user's is a 400", async () => {
    forms.Broken = { ...forms.Hosts, name: "Broken", subforms: [host] };
    for (const form_name of ["Gone", "Broken", "Closed"]) {
      const res = await call("create", { body: { name: "n", form_name, form_data: "{}" } });
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.body)).toContain("storedJobFormNotLoaded");
    }
    const res = await call("create", { body: { name: "n", form_name: "Hosts", form_data: "not json" } });
    expect(res.statusCode).toBe(400);
    expect(CrudModel.create).not.toHaveBeenCalled();
  });

  test("an update stores no password, and passwords_removed is not the caller's to set or see", async () => {
    rows = [row({ form_data: "{}", passwords_removed: 1 })];
    await call("update", { params: { id: 1 }, body: { form_data: JSON.stringify(values()) } });
    expect(stored()).toEqual(cleaned);
    await call("update", { params: { id: 1 }, body: { passwords_removed: 0 } });
    expect(rows[0].passwords_removed).toBe(1);
    const res = await call("findById", { params: { id: 1 } });
    expect(record(res)).not.toHaveProperty("passwords_removed");
    expect(JSON.parse(record(res).form_data)).toEqual(cleaned);
  });
});

describe("the stored jobs from before", () => {
  test("are cleaned once, a second run does nothing", async () => {
    rows = [row(), row({ id: 2, form_name: "host", form_data: JSON.stringify(hostRow()) })];
    expect(await cleanStoredPasswords()).toEqual({ cleaned: 2, left: 0 });
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(stored()).toEqual(cleaned);
    mysql.do.mockClear();
    expect(await cleanStoredPasswords()).toEqual({ cleaned: 0, left: 0 });
    expect(mysql.do).toHaveBeenCalledTimes(1);
  });

  test("before they are cleaned nobody reads a password, the owner and an admin neither", async () => {
    rows = [row()];
    for (const options of [{}, { showSettings: true }]) {
      for (const res of [await call("find", { options }), await call("find", { options, query: { form_name: "Hosts" } }), await call("find", { options, query: { name: "n" } }), await call("findById", { options, params: { id: 1 } })]) {
        expect(JSON.parse(record(res).form_data)).toEqual(cleaned);
      }
    }
  });

  describe("one whose form cannot be loaded", () => {
    beforeEach(() => { rows = [row({ form_name: "Gone" })]; });

    test("is left as it is, named in the log without its values, and read without values", async () => {
      expect(await cleanStoredPasswords()).toEqual({ cleaned: 0, left: 1 });
      expect(stored()).toEqual(values());
      const said = JSON.stringify(log.warning.mock.calls);
      expect(said).toContain("Gone");
      expect(said).not.toContain(SECRET);
      expect((await StoredJobs.findById(1)).form_data).toBe("{}");
    });

    test("keeps its values when it is renamed with the empty ones it was read with, refuses others", async () => {
      expect((await call("update", { params: { id: 1 }, body: { name: "new", form_data: "{}" } })).statusCode).toBe(200);
      expect(rows[0].name).toBe("new");
      expect(stored()).toEqual(values());
      expect((await call("update", { params: { id: 1 }, body: { form_data: '{"team":"x"}' } })).statusCode).toBe(400);
      expect(stored()).toEqual(values());
    });

    test("is cleaned once its form is back, or moved to one that loads", async () => {
      const again = { ...rows[0] };
      forms.Gone = { ...forms.Hosts, name: "Gone" };
      await cleanStoredPasswords();
      expect(stored()).toEqual(cleaned);
      rows = [again];
      delete forms.Gone;
      await call("update", { params: { id: 1 }, body: { form_name: "Hosts" } });
      expect(stored()).toEqual(cleaned);
      expect(rows[0].passwords_removed).toBe(1);
    });

    test("the same for a missing subform, and for values of the other kind of form", async () => {
      forms.Gone = { ...forms.Hosts, name: "Gone", subforms: [host, key] };
      expect((await cleanStoredPasswords()).left).toBe(1);
      forms.Gone = { ...forms.Wizard, name: "Gone" };
      expect((await cleanStoredPasswords()).left).toBe(1);
      expect(stored()).toEqual(values());
    });
  });

  test("the start and the daily cleanup clean them, after the repositories' objects are read", () => {
    const init = readFileSync(new URL("../src/init/index.js", import.meta.url), "utf8");
    expect(init.indexOf("await cleanStoredPasswords()")).toBeGreaterThan(init.indexOf("await RepoObjects.syncAll()"));
    expect(readFileSync(new URL("../src/services/cron.service.js", import.meta.url), "utf8")).toContain("await cleanStoredPasswords()");
  });
});
