// The changed notification trigger (notifications.onStatus: changed), as Ascender's : sent when a
// job ended in success, warning or failed and changed something on a host (its recap's changed
// count ; an AWX, AAP or Ascender job's job host summaries), never for an aborted job. A workflow
// or a multistep counts when one of its jobs did. One message, not two, when its status matches
// too ; the changed hosts are named in it, 20 at most, the rest counted.
import { describe, test, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf8");

// each job's events and children, as the database answers them
let events = {};
let children = {};
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/FROM AnsibleForms\.`job_events` WHERE job_id=\? AND type IN \('stats','changed'\)/.test(sql)) {
        return (events[params[0]] || []).map((e) => ({ ...e, data: e.data ? JSON.stringify(e.data) : null }));
      }
      if (/FROM AnsibleForms\.`jobs` WHERE parent_id=\?/.test(sql)) return children[params[0]] || [];
      return [];
    },
  },
}));

const { changedHostsFromEvents } = await import("../src/lib/failedHosts.js");
const { default: Job } = await import("../src/models/job.model.js");

const recap = (counts) => ({ order: 9, type: "stats", host: null, data: counts });
const ended = (over = {}) => ({
  id: 1, form: "Patch", job_type: "ansible", status: "success", output: "PLAY RECAP", status_message: null,
  notifications: JSON.stringify({ onStatus: ["changed"], recipients: ["ops@example.com"] }), ...over,
});

beforeEach(() => {
  events = {};
  children = {};
  vi.restoreAllMocks();
  vi.spyOn(Job, "_splitChannels").mockResolvedValue({ mail: [], others: [] });
  vi.spyOn(Job, "_notifyChannels").mockResolvedValue(false);
  vi.spyOn(Job, "_sendMails").mockResolvedValue(true);
});

describe("the hosts a job changed", () => {
  test("its last recap's changed counts", () => {
    expect(changedHostsFromEvents([
      recap({ web01: { changed: 9 }, web02: { changed: 0 } }),
      recap({ web03: { changed: 2, failures: 1 }, web01: { changed: 0 }, web02: { ok: 4 } }),
    ])).toEqual(["web03"]);
  });

  test("without a recap, the hosts of its changed results", () => {
    expect(changedHostsFromEvents([
      { type: "changed", host: "db2" }, { type: "ok", host: "db1" }, { type: "changed", host: "db2" },
    ])).toEqual(["db2"]);
    expect(changedHostsFromEvents([])).toEqual([]);
  });

  test("a workflow : the hosts its jobs changed, together", async () => {
    children[7] = [{ id: 71, job_type: "ansible" }, { id: 72, job_type: "ansible" }];
    events[71] = [recap({ a: { changed: 1 } })];
    events[72] = [recap({ b: { changed: 3 }, a: { changed: 1 } })];
    await expect(Job.changedHostsOf({ id: 7, job_type: "workflow" })).resolves.toEqual(["a", "b"]);
  });

  test("an AWX workflow job cannot say", async () => {
    await expect(Job.changedHostsOf({ id: 3, job_type: "awx", awx_id: 5, runner_kind: "awx", awx_workflow: '{"nodes":[]}' })).resolves.toBeNull();
  });

  test("an AWX job : its job host summaries with a changed count", () => {
    const api = read("src/runners/awx/api.js");
    expect(api).toMatch(/Awx\.changedHosts = async function \(awx, awxId\)/);
    expect(api).toMatch(/job_host_summaries\/\?changed__gt=0&page_size=200/);
  });
});

describe("the notification", () => {
  test("a job that changed hosts : one message, Changed its subject, the hosts named", async () => {
    events[1] = [recap({ web02: { changed: 1 }, web01: { changed: 2 } })];
    vi.spyOn(Job, "findById").mockResolvedValue(ended());
    await expect(Job.sendStatusNotification(1)).resolves.toBe(true);
    expect(Job._sendMails).toHaveBeenCalledTimes(1);
    const mail = Job._sendMails.mock.calls[0][1];
    expect(mail.subject).toMatch(/ - Changed$/);
    expect(mail.replacements.message).toMatch(/^Changed hosts \(2\): web01, web02<br><br>PLAY RECAP$/);
    expect(Job._notifyChannels.mock.calls[0][0].text).toMatch(/\nChanged hosts \(2\): web01, web02$/);
  });

  test("a job that changed nothing : none", async () => {
    events[1] = [recap({ web01: { changed: 0, ok: 3 } })];
    vi.spyOn(Job, "findById").mockResolvedValue(ended());
    await expect(Job.sendStatusNotification(1)).resolves.toBe(false);
    expect(Job._sendMails).not.toHaveBeenCalled();
  });

  test("failed counts, aborted never", async () => {
    events[1] = [recap({ web01: { changed: 1, failures: 1 } })];
    vi.spyOn(Job, "findById").mockResolvedValue(ended({ status: "failed" }));
    await expect(Job.sendStatusNotification(1)).resolves.toBe(true);
    Job._sendMails.mockClear();
    Job.findById.mockResolvedValue(ended({ status: "aborted" }));
    await expect(Job.sendStatusNotification(1)).resolves.toBe(false);
    expect(Job._sendMails).not.toHaveBeenCalled();
  });

  test("with a status that matches too : one message, its status the subject, the hosts named", async () => {
    events[1] = [recap({ web01: { changed: 1 } })];
    vi.spyOn(Job, "findById").mockResolvedValue(ended({ notifications: JSON.stringify({ onStatus: ["success", "changed"], recipients: ["ops@example.com"] }) }));
    await Job.sendStatusNotification(1);
    expect(Job._sendMails).toHaveBeenCalledTimes(1);
    const mail = Job._sendMails.mock.calls[0][1];
    expect(mail.subject).toMatch(/ - Success$/);
    expect(mail.replacements.message).toMatch(/^Changed hosts \(1\): web01<br><br>/);
  });

  test("without changed asked, the events are not read and the message is as before", async () => {
    const reads = vi.spyOn(Job, "changedHostsOf");
    vi.spyOn(Job, "findById").mockResolvedValue(ended({ notifications: JSON.stringify({ onStatus: ["success"], recipients: ["ops@example.com"] }) }));
    await Job.sendStatusNotification(1);
    expect(reads).not.toHaveBeenCalled();
    expect(Job._sendMails.mock.calls[0][1].replacements.message).toBe("PLAY RECAP");
  });

  test("20 hosts named at most, the rest counted ; names escaped in the mail", async () => {
    const many = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`h${String(i).padStart(2, "0")}`, { changed: 1 }]));
    events[1] = [recap({ ...many, "<b>x</b>": { changed: 1 } })];
    vi.spyOn(Job, "findById").mockResolvedValue(ended());
    await Job.sendStatusNotification(1);
    const message = Job._sendMails.mock.calls[0][1].replacements.message;
    expect(message).toMatch(/^Changed hosts \(24\): &lt;b&gt;x&lt;\/b&gt;, h00, .*, h18 and 4 more<br>/);
  });
});

describe("the form", () => {
  test("the schema takes changed", () => {
    const text = JSON.stringify(JSON.parse(read("schema/form_schema.json")));
    expect(text.match(/"enum":\["any","success","failed","aborted","abandoned","warning","changed"\]/g)).toHaveLength(2);
  });

  test("its texts in every language", async () => {
    for (const l of ["en", "de", "fr", "it", "es", "nl", "ca", "pt", "ja", "zh", "pl"]) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      expect(m.notifications.changedHosts, l).toMatch(/\{count\}[\s\S]*\{hosts\}/);
      expect(m.notifications.changedMore, l).toMatch(/\{hosts\}[\s\S]*\{more\}|\{more\}[\s\S]*\{hosts\}/);
      expect(m.email.subject.status.changed, l).toBeTruthy();
    }
  });
});
