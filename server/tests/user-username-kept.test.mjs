// A local user's username stays the one it was made with (#1797) : the roles, its jobs and its API
// tokens name it. Another one sent was dropped and the save reported as done ; it is refused now,
// and nothing of the request is written.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const calls = [];
vi.mock("../src/models/user.model.js", () => ({
  default: {
    findById: async (id) => ({ id: Number(id), username: "jdoe", email: "j@x.y" }),
    update: async (data) => { calls.push({ ...data }); return true; },
  },
}));
vi.mock("../src/lib/adminGrants.js", async (original) => ({ ...(await original()), assertMayTouchAdmin: async () => {} }));
vi.mock("../src/lib/repoObjects/index.js", () => ({ default: { holding: async (_types, write) => write() } }));
vi.mock("../src/lib/repoObjects/access.js", () => ({
  groupsBefore: async () => [], groupIdsOfUser: async () => [], membersSaved: async () => {}, userBefore: async () => null, userSaved: async () => {},
}));

const { default: controller } = await import("../src/controllers/v2/user.controller.js");

function put(body) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(data) { resolve({ status: this.statusCode, data }); return this; },
    };
    controller.update({ body, params: { id: "2" }, headers: {}, user: { user: { username: "admin", roles: ["admin"] } } }, res);
  });
}

beforeEach(() => { calls.length = 0; });

describe("saving a local user", () => {
  test.each(["bob", "JDOE", "", ["jdoe"], 5])("another username (%j) is refused, saying so, and nothing is written", async (username) => {
    for (const body of [{ username }, { username, email: "new@x.y" }]) {
      const r = await put(body);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.data)).toContain("cannot be changed");
    }
    expect(calls).toEqual([]);
  });

  test("its own username sent back is no change, the rest is saved", async () => {
    expect((await put({ username: "jdoe", email: "new@x.y" })).status).toBe(200);
    expect(calls).toEqual([{ email: "new@x.y" }]);
  });

  test("without a username, as its page saves it", async () => {
    expect((await put({ description: "", email: "new@x.y" })).status).toBe(200);
    expect(calls).toEqual([{ description: "", email: "new@x.y" }]);
  });

  test("nothing to change : the required fields, as before", async () => {
    for (const body of [{}, { username: "jdoe" }, { username: null }]) {
      const r = await put(body);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.data)).not.toContain("cannot be changed");
    }
  });
});
