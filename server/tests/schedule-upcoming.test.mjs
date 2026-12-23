// The runs a schedule still has today (GET /api/v2/schedule/upcoming, the Summary page's
// "Scheduled for today") : one per run, in the schedule's own zone, none after its end.
import { describe, test, expect, vi, afterAll } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { runsUntil, RUNS_MAX } = await import("../src/lib/scheduleUpcoming.js");
const { rruleThreads } = await import("../src/lib/scheduleRrule.js");
const { default: Schedule } = await import("../src/models/schedule.model.js");
const { default: controller } = await import("../src/controllers/v2/schedule.controller.js");

afterAll(() => Object.values(rruleThreads()).forEach((worker) => worker?.terminate()));

const at = (time, day = "2030-05-06") => `${day}T${time}:00.000Z`;
const midnight = new Date("2030-05-07T00:00:00.000Z");
const runs = async (row, until = midnight, zone = "UTC") => (await runsUntil(row, until, zone)).map((d) => d.toISOString());

describe("the runs of a schedule up to a moment", () => {
  test("an hourly cron : each hour left, midnight not among them", async () => {
    expect(await runs({ cron: "0 * * * *", next_run: at("21:00") })).toEqual([at("21:00"), at("22:00"), at("23:00")]);
  });

  test("a cron in the scheduler's timezone", async () => {
    // 01:00 and 13:00 in Brussels (UTC+2 in May)
    expect(await runs({ cron: "0 1,13 * * *", next_run: at("11:00") }, midnight, "Europe/Brussels")).toEqual([at("11:00"), at("23:00")]);
  });

  test("an rrule, in its own zone", async () => {
    const rrule = "DTSTART;TZID=Europe/Brussels:20300501T000000 RRULE:FREQ=HOURLY;INTERVAL=6";
    expect(await runs({ rrule, next_run: at("04:00") })).toEqual([at("04:00"), at("10:00"), at("16:00"), at("22:00")]);
  });

  test("an rrule that runs often : all of them, not the first ones only", async () => {
    const rrule = "DTSTART;TZID=UTC:20300506T000000 RRULE:FREQ=MINUTELY;INTERVAL=5";
    expect(await runs({ rrule, next_run: at("00:05") })).toHaveLength(287);
  });

  test("a one time run : that one", async () => {
    expect(await runs({ one_time_run: at("20:00"), next_run: at("20:00") })).toEqual([at("20:00")]);
  });

  test("none after its end : its date, or the runs it has left", async () => {
    const row = { cron: "0 * * * *", next_run: at("20:00") };
    expect(await runs({ ...row, ends: "date", end_at: "2030-05-06 21:30:00" })).toEqual([at("20:00"), at("21:00")]);
    expect(await runs({ ...row, ends: "count", end_count: 5, run_count: 4 })).toEqual([at("20:00")]);
  });

  test("turned off, or its next run later : none ; every minute : never without end", async () => {
    expect(await runs({ cron: "0 * * * *", next_run: null })).toEqual([]);
    expect(await runs({ cron: "0 * * * *", next_run: at("01:00", "2030-05-07") })).toEqual([]);
    expect((await runs({ cron: "* * * * *", next_run: at("00:00") }, new Date("2031-01-01"))).length).toBe(RUNS_MAX + 1);
  });
});

describe("GET /schedule/upcoming", () => {
  const ask = async (query) => {
    const res = { json: vi.fn((body) => body), status: vi.fn(() => res) };
    await controller.upcoming({ query }, res);
    return res;
  };

  test("the runs of every schedule in order, each its schedule's id, name and form only", async () => {
    const soon = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
    const [a, b] = [soon(20), soon(10)];
    vi.spyOn(Schedule, "findAll").mockResolvedValue([
      { id: 1, name: "A", form: "F", one_time_run: a, next_run: a, extra_vars: "secret: 1" },
      { id: 2, name: "B", form: "G", one_time_run: b, next_run: b },
      { id: 3, name: "off", form: "G", cron: "* * * * *", next_run: null },
    ]);
    const res = await ask({ until: soon(60) });
    expect(res.json.mock.calls[0][0].records).toEqual([
      { id: 2, name: "B", form: "G", next_run: b },
      { id: 1, name: "A", form: "F", next_run: a },
    ]);
  });

  test("without a moment, one that is none, passed or too far : refused", async () => {
    for (const until of [undefined, "soon", "2001-01-01", "2999-01-01"]) {
      const res = await ask({ until });
      expect(res.status).toHaveBeenCalledWith(400);
    }
  });
});
