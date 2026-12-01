// The AWX workflow tracker's load on AWX (#1611) : the nodes read in one page, and a poll that
// waits longer while nothing changes, back to a second when something does.
import { test, describe, expect } from "vitest";

// the models the tracker imports read the database settings at load ; never reached here
process.env.DB_HOST ||= "localhost";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { withPageSize, nextWorkflowPoll } = await import("../src/runners/awx/api.js");
const { awxWorkflowPollMaxSeconds } = await import("../config/app.config.js");

describe("the workflow nodes : one page of up to 200", () => {
  test("a url without a query gets page_size", () => {
    expect(withPageSize("/api/v2/workflow_jobs/7/workflow_nodes/", 200)).toBe("/api/v2/workflow_jobs/7/workflow_nodes/?page_size=200");
  });
  test("a url with a query keeps it, a page_size it had replaced", () => {
    expect(withPageSize("/api/v2/workflow_jobs/7/workflow_nodes/?page=2&page_size=25", 200)).toBe(
      "/api/v2/workflow_jobs/7/workflow_nodes/?page=2&page_size=200",
    );
  });
});

describe("the wait between two polls", () => {
  test("grows half again while nothing changes, up to the most", () => {
    const waits = [];
    let s = 1;
    for (let i = 0; i < 9; i++) waits.push((s = nextWorkflowPoll(s, false, 15)));
    expect(waits).toEqual([2, 3, 5, 8, 12, 15, 15, 15, 15]);
  });
  test("drops to a second as soon as something changes", () => {
    expect(nextWorkflowPoll(15, true, 15)).toBe(1);
  });
  test("a most of 1 polls every second, as before", () => {
    expect(nextWorkflowPoll(1, false, 1)).toBe(1);
    expect(nextWorkflowPoll(5, false, 1)).toBe(1);
  });
});

describe("AWX_WORKFLOW_POLL_MAX_SECONDS", () => {
  test("15 when unset or not a number, kept between 1 and 300", () => {
    expect(awxWorkflowPollMaxSeconds(undefined)).toBe(15);
    expect(awxWorkflowPollMaxSeconds("abc")).toBe(15);
    expect(awxWorkflowPollMaxSeconds("0")).toBe(1);
    expect(awxWorkflowPollMaxSeconds("30")).toBe(30);
    expect(awxWorkflowPollMaxSeconds("9999")).toBe(300);
  });
});
