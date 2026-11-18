// Favourite forms (models/favouriteForm.model.js, controllers/v2/favourite.controller.js) : a user
// stars and unstars the forms they see, for themselves only ; a star given twice is one row ; a
// form they may not see is refused, an unknown one not found ; a renamed or deleted form drops out
// of the list.
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf8");

// ------------------------------------------------------------------
// the table, in memory : the three statements the model sends
// ------------------------------------------------------------------
let rows = [];
let nextId = 1;
const sent = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      sent.push({ sql, params });
      if (sql.startsWith("INSERT IGNORE INTO AnsibleForms.`favourite_forms`")) {
        const row = params;
        // the unique key (user, user_type, form)
        if (!rows.some((r) => r.user === row.user && r.user_type === row.user_type && r.form === row.form)) {
          rows.push({ id: nextId++, ...row });
        }
        return { affectedRows: 1 };
      }
      if (sql.startsWith("SELECT form FROM AnsibleForms.`favourite_forms`")) {
        const [user, type] = params;
        return rows.filter((r) => r.user === user && r.user_type === type).map((r) => ({ form: r.form }));
      }
      if (sql.startsWith("DELETE FROM AnsibleForms.`favourite_forms`")) {
        const [user, type, form] = params;
        rows = rows.filter((r) => !(r.user === user && r.user_type === type && r.form === form));
        return { affectedRows: 1 };
      }
      throw new Error(`unexpected sql: ${sql}`);
    },
  },
}));

// ------------------------------------------------------------------
// the forms : Reset password for everyone, Patch Linux for ops only
// ------------------------------------------------------------------
let forms = [
  { name: "Reset password", roles: ["public"] },
  { name: "Patch Linux", roles: ["ops"] },
];
vi.mock("../src/models/form.model.js", () => ({
  default: {
    // as Form.load : no roles is every form, admin every form, else those of the roles
    load: async (roles) => ({
      forms: forms
        .filter((f) => !roles || roles.includes("admin") || f.roles.some((r) => roles.includes(r)))
        .map((f) => ({ name: f.name })),
    }),
  },
}));

const { default: FavouriteForm } = await import("../src/models/favouriteForm.model.js");
const { default: controller } = await import("../src/controllers/v2/favourite.controller.js");

/**
 * Runs a controller handler with a signed-in user.
 *
 * Args:
 *   handler (function): the controller's handler.
 *   user (object): the signed-in user (req.user.user).
 *   params (object): the route's params.
 *
 * Returns:
 *   Promise<object>: { status, data }.
 */
function call(handler, user, params = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
        return this;
      },
    };
    handler({ params, query: {}, body: {}, headers: {}, user: { user } }, res);
  });
}

const anna = { username: "anna", type: "local", roles: ["public"] };
const annaLdap = { username: "anna", type: "ldap", roles: ["public", "ops"] };
const bob = { username: "bob", type: "local", roles: ["public", "ops"] };

beforeEach(() => {
  rows = [];
  nextId = 1;
  sent.length = 0;
  forms = [
    { name: "Reset password", roles: ["public"] },
    { name: "Patch Linux", roles: ["ops"] },
  ];
});

// ------------------------------------------------------------------
// the table and the routes
// ------------------------------------------------------------------
describe("the table and the routes", () => {
  test("the table is unique on user, user type and form, in the fresh install and its own file", () => {
    for (const file of ["src/db/create_schema_and_tables.sql", "src/db/create_favourite_forms_table.sql"]) {
      const sql = read(file);
      expect(sql, file).toMatch(/CREATE TABLE `favourite_forms`/);
      expect(sql, file).toMatch(/UNIQUE KEY `uk_favourite_forms_user_form` \(`user`, `user_type`, `form`\)/);
    }
    expect(read("src/db/create_schema_and_tables.sql")).toMatch(/DROP TABLE IF EXISTS `favourite_forms`;/);
    expect(read("src/models/schema.model.js")).toMatch(/addTable\("favourite_forms"/);
  });

  test("every signed-in user reaches them, no role option asked", () => {
    expect(read("src/app.js")).toMatch(/app\.use\(`\/api\/v2\/favourite`, cors\(\), authobj, favouriteRoutesv2\)/);
    const routes = read("src/routes/v2/favourite.routes.js");
    for (const r of ["get('/'", "put('/:form'", "delete('/:form'"]) expect(routes).toContain(`router.${r}`);
  });
});

// ------------------------------------------------------------------
// the model
// ------------------------------------------------------------------
describe("the model", () => {
  test("a star given twice is one row", async () => {
    await FavouriteForm.add(anna, "Reset password");
    await FavouriteForm.add(anna, "Reset password");
    expect(rows).toHaveLength(1);
    expect(sent[0].sql).toMatch(/^INSERT IGNORE/);
    expect(await FavouriteForm.forUser(anna)).toEqual(["Reset password"]);
  });

  test("each user has their own, by name and by type", async () => {
    await FavouriteForm.add(anna, "Reset password");
    await FavouriteForm.add(bob, "Patch Linux");
    expect(await FavouriteForm.forUser(anna)).toEqual(["Reset password"]);
    expect(await FavouriteForm.forUser(annaLdap)).toEqual([]);
    expect(await FavouriteForm.forUser(bob)).toEqual(["Patch Linux"]);
    await FavouriteForm.remove(bob, "Reset password");
    expect(await FavouriteForm.forUser(anna)).toEqual(["Reset password"]);
  });

  test("an unstar of a form not starred changes nothing", async () => {
    await FavouriteForm.remove(anna, "Reset password");
    expect(rows).toEqual([]);
  });

  test("no user, no name or a name too long is refused", async () => {
    await expect(FavouriteForm.add(null, "Reset password")).rejects.toMatchObject({ status: 403 });
    await expect(FavouriteForm.add(anna, "")).rejects.toMatchObject({ status: 400 });
    await expect(FavouriteForm.add(anna, "x".repeat(251))).rejects.toMatchObject({ status: 400 });
  });
});

// ------------------------------------------------------------------
// the controller
// ------------------------------------------------------------------
describe("the routes' answers", () => {
  test("star, list and unstar : the signed-in user's own", async () => {
    expect(await call(controller.add, anna, { form: "Reset password" })).toEqual({
      status: 200,
      data: { form: "Reset password", favourite: true },
    });
    // again : the same answer, still one row
    expect((await call(controller.add, anna, { form: "Reset password" })).status).toBe(200);
    expect(rows).toHaveLength(1);
    expect((await call(controller.find, anna)).data).toEqual({ count: 1, records: ["Reset password"] });
    // another user sees none of it
    expect((await call(controller.find, bob)).data).toEqual({ count: 0, records: [] });
    expect((await call(controller.remove, anna, { form: "Reset password" })).data).toEqual({
      form: "Reset password",
      favourite: false,
    });
    expect((await call(controller.find, anna)).data.records).toEqual([]);
  });

  test("a form the user may not see is refused, and nothing is stored", async () => {
    const res = await call(controller.add, anna, { form: "Patch Linux" });
    expect(res.status).toBe(403);
    expect(res.data.error).toMatch(/Patch Linux/);
    expect(rows).toEqual([]);
  });

  test("an unknown form is not found", async () => {
    const res = await call(controller.add, anna, { form: "Nothing like it" });
    expect(res.status).toBe(404);
    expect(rows).toEqual([]);
  });

  test("a renamed, deleted or no longer open form drops out of the list", async () => {
    await call(controller.add, bob, { form: "Reset password" });
    await call(controller.add, bob, { form: "Patch Linux" });
    // renamed
    forms[0].name = "Reset AD password";
    expect((await call(controller.find, bob)).data.records).toEqual(["Patch Linux"]);
    // no longer open to bob's roles
    bob.roles = ["public"];
    expect((await call(controller.find, bob)).data.records).toEqual([]);
    bob.roles = ["public", "ops"];
    // deleted
    forms = forms.filter((f) => f.name !== "Patch Linux");
    expect((await call(controller.find, bob)).data.records).toEqual([]);
    // the old name may still be unstarred
    expect((await call(controller.remove, bob, { form: "Reset password" })).status).toBe(200);
  });
});
