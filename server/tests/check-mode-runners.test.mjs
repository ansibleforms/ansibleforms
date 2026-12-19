// A dry run on a template that would ignore it (lib/checkMode.js, #1728) : the runners refuse it
// and launch nothing ; the same template without the toggle runs as before.
import { describe, test, expect, beforeEach, vi } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));

const { default: Job } = await import("../src/models/job.model.js");
const { default: Runner } = await import("../src/models/runner.model.js");
const { Awx } = await import("../src/runners/awx/api.js");
const { RUNNERS } = await import("../src/runners/index.js");
const { dispatch } = await import("../src/runners/orchestrator.js");

const dry = { __template__: "t", __check__: true, __checkMode__: true };
let ended;
beforeEach(() => {
  ended = [];
  Job.printJobOutput = async () => {};
  Job.lastOrder = async () => 0;
  Job.endJobStatus = async (...args) => ended.push(args);
  Awx.launchTemplate = vi.fn(async () => true);
});

describe("an AWX template that does not prompt for its job type", () => {
  beforeEach(() => {
    Awx.findJobTemplateByName = async () => ({ id: 1, type: "job_template", job_type: "run", ask_job_type_on_launch: false });
  });

  test("a dry run is refused, nothing is launched", async () => {
    await expect(Awx.launch({}, dry, {}, 5, 0)).rejects.toThrow(/Prompt on launch/);
    expect(Awx.launchTemplate).not.toHaveBeenCalled();
    expect(ended[0][3]).toBe("failed");
  });

  test("a form's own check runs as before", async () => {
    await Awx.launch({}, { __template__: "t", __check__: true }, {}, 5, 0);
    expect(Awx.launchTemplate).toHaveBeenCalled();
  });
});

test.each(["rundeck", "jenkins"])("a dry run never reaches %s", async (type) => {
  Runner.findDefault = async () => ({ name: "r", type, enabled: 1 });
  const launch = vi.spyOn(RUNNERS[type], "launch").mockResolvedValue(true);
  await dispatch({ jobId: 5, jobType: "awx", formType: type, extravars: dry }).catch(() => {});
  expect(launch).not.toHaveBeenCalled();
  expect(ended[0][3]).toBe("failed");
  expect(ended[0][4]).toMatch(/has no check mode/);
});
