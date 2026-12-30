// Observability > Connections > Repositories : each pull and push kept (models/repositoryOperation.model.js)
// and what a period's come to (lib/repositoryHistory.js).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import appConfig from "./__mocks__/app.config.js";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const queries = [];
let answers = [];
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, vars) => {
      queries.push({ sql, vars });
      const hit = answers.find(([part]) => sql.includes(part));
      if (hit?.[1] instanceof Error) throw hit[1];
      return hit ? hit[1] : [];
    }),
  },
}));

const { default: RepositoryOperation, operationError } = await import("../src/models/repositoryOperation.model.js");
const { describeRepositories, operationsKeptSince } = await import("../src/lib/repositoryHistory.js");
const { MAX_ROWS } = await import("../src/lib/insightLists.js");

const ago = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
beforeEach(() => {
  queries.length = 0;
  answers = [];
});

describe("why one failed", () => {
  it("is git's first error, in a line", () => {
    const output = "Cloning into 'forms'...\nremote: Not here\nfatal: repository not found\nfatal: gone";
    expect(operationError(output)).toBe("repository not found");
    expect(operationError("ssh: connect timed out\n\n")).toBe("ssh: connect timed out");
    expect(operationError("")).toBe("");
    expect(operationError(null)).toBe("");
  });

  it("has no user nor token of an address", () => {
    expect(operationError("fatal: unable to access 'https://ann:s3cret@git.example/x.git/': 403")).toBe("unable to access 'https://git.example/x.git/': 403");
    expect(operationError("fatal: could not read from https://ghp_token@git.example/x")).not.toContain("ghp_token");
    // a password with the same sign in it
    expect(operationError("fatal: https://ann:s3@cret@git.example/x")).toBe("https://git.example/x");
  });
});

describe("an operation kept", () => {
  const shown = appConfig.showObservability;
  afterEach(() => { appConfig.showObservability = shown; });
  const one = { repository: "forms", action: "pull", startedAt: Date.now() - 1500, status: "success", output: "Already up to date." };
  const insert = () => queries.find((q) => q.sql.includes("INSERT"));

  it("has who started it and how long it took, no reason when it went well", async () => {
    await RepositoryOperation.record({ ...one, by: { user: "ann" } });
    const [startedAt, repository, action, source, user, took, status, error] = insert().vars;
    expect([startedAt, repository, action, source, user, status, error]).toEqual([new Date(one.startedAt), "forms", "pull", "user", "ann", "success", null]);
    expect(took).toBeGreaterThanOrEqual(1500);
  });

  it("has what started it when no user did", async () => {
    for (const [by, source] of [["schedule", "schedule"], [undefined, "settings"], [{ user: undefined }, "settings"]]) {
      queries.length = 0;
      await RepositoryOperation.record({ ...one, by });
      expect(insert().vars.slice(3, 5)).toEqual([source, null]);
    }
  });

  it("interrupted, has no time", async () => {
    await RepositoryOperation.record({ ...one, by: "unknown", status: "failed", interrupted: true });
    expect(insert().vars.slice(5)).toEqual([null, "failed", "interrupted"]);
  });

  it("is not kept while the observability is off, and never fails the pull", async () => {
    appConfig.showObservability = false;
    await RepositoryOperation.record(one);
    expect(insert()).toBeUndefined();
    appConfig.showObservability = true;
    answers = [["INSERT", new Error("gone")]];
    await expect(RepositoryOperation.record(one)).resolves.toBeUndefined();
  });
});

describe("the old ones", () => {
  it("go also while the observability is off", async () => {
    vi.resetModules();
    const { default: config } = await import("./__mocks__/app.config.js");
    const kept = config.showObservability;
    config.showObservability = false;
    try {
      const { default: Operation } = await import("../src/models/repositoryOperation.model.js");
      const { default: Decision } = await import("../src/models/approvalDecision.model.js");
      const { default: Delivery } = await import("../src/models/notificationDelivery.model.js");
      await Operation.record({ repository: "forms", action: "pull", startedAt: Date.now(), status: "success" });
      await Decision.record({ job: { id: 1, form: "Deploy" }, approval: { title: "Go", round: "r1" }, result: "approve" });
      await Delivery.record({ channel: "ops", outcome: "sent" });
    } finally {
      config.showObservability = kept;
    }
    expect(queries.map((q) => q.sql.match(/^(\w+) FROM .*`(\w+)` WHERE/)?.slice(1))).toEqual([
      ["DELETE", "repository_operations"],
      ["DELETE", "approval_decisions"],
      ["DELETE", "notification_deliveries"],
    ]);
  });
});

describe("the operations of a period", () => {
  it("are counted by the hour, the time of those that succeeded", async () => {
    const from = ago(1);
    answers = [
      ["COUNT(*)", [
        { hour: 2, push: 0, status: "success", count: 3, milliseconds: "900" },
        { hour: 2, push: 0, status: "failed", count: 1, milliseconds: "5000" },
        { hour: 5, push: 1, status: "success", count: 2, milliseconds: "100" },
      ]],
    ];
    const read = await describeRepositories({}, from);
    expect(read.totals).toEqual({ pulls: 4, pushes: 2, failed: 1, succeeded: 5, milliseconds: 1000 });
    const at = (hour) => new Date(Date.parse(from) + hour * 60 * 60 * 1000).toISOString();
    expect(read.hours).toEqual([{ at: at(2), pulled: 3, pushed: 0, failed: 1 }, { at: at(5), pulled: 0, pushed: 2, failed: 0 }]);
    expect(read).toMatchObject({ from, more: false, operations: [] });
  });

  it("list the last ones, and say when there are more", async () => {
    answers = [["SELECT id", Array.from({ length: MAX_ROWS + 1 }, (_, id) => ({ id }))]];
    const read = await describeRepositories({}, ago(7), ago(1));
    expect(read.more).toBe(true);
    expect(read.operations).toHaveLength(MAX_ROWS);
    for (const { sql, vars } of queries) {
      expect(sql).toContain("started_at < ?");
      expect(vars).toHaveLength((sql.match(/\?/g) || []).length);
    }
  });

  it("are all kept since the first one, 90 days at most", async () => {
    expect(await operationsKeptSince()).toBe(null);
    answers = [["MIN(started_at)", [{ at: ago(200) }]]];
    expect(Math.round((Date.now() - Date.parse(await operationsKeptSince())) / (24 * 60 * 60 * 1000))).toBe(90);
  });
});
