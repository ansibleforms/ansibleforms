// How long a job waits for its runner (runners/common.js noteQueued, noteTaken) : noted once, and
// never a reason for a job to fail.
import { describe, it, expect, beforeEach, vi } from "vitest";

const queries = [];
let refuses = false;
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, vars) => {
      if (refuses) throw new Error("gone");
      queries.push({ sql, vars });
      return { affectedRows: 1 };
    }),
  },
}));
vi.mock("../src/models/job.model.js", () => ({ default: {} }));

const { noteQueued, noteTaken } = await import("../src/runners/common.js");

beforeEach(() => {
  queries.length = 0;
  refuses = false;
});

describe("the wait for a runner", () => {
  it("counts from the first hand-over to the first time one took it : a resume changes neither", async () => {
    await noteQueued(7);
    await noteTaken(7);
    expect(queries.map((q) => q.vars)).toEqual([[7], [7]]);
    expect(queries[0].sql).toContain("SET queued_at=UTC_TIMESTAMP() WHERE id=? AND queued_at IS NULL");
    expect(queries[1].sql).toContain("TIMESTAMPDIFF(SECOND,COALESCE(queued_at,UTC_TIMESTAMP()),UTC_TIMESTAMP())");
    expect(queries[1].sql).toContain("WHERE id=? AND waited_seconds IS NULL");
  });

  it("never fails the job", async () => {
    refuses = true;
    await expect(noteQueued(7)).resolves.toBeUndefined();
    await expect(noteTaken(7)).resolves.toBeUndefined();
  });
});
