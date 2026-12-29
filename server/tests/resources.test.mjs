// What the server uses of its processor, memory and disk (lib/resources.js) : the machine's own
// numbers, or a container's against its limits.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import os from "os";
import { promises as fs } from "fs";

// the control group's files, by name ; none : not in a container
let cgroup = {};
const realRead = fs.readFile;
vi.spyOn(fs, "readFile").mockImplementation(async (file, ...rest) => {
  const name = /^\/sys\/fs\/cgroup\/(.+)$/.exec(String(file))?.[1];
  if (!name) return realRead(file, ...rest);
  if (cgroup[name] === undefined) throw new Error("ENOENT");
  return cgroup[name];
});
const { counterOf, cpuLimit, percentOf, readMemory, readDisk, readSwap, sample, describeResources, HISTORY_MS, SAMPLE_MS } = await import(
  "../src/lib/resources.js"
);
const GB = 1073741824;

describe("the server's resources", () => {
  beforeEach(() => {
    cgroup = {};
  });

  test("a percentage stays between 0 and 100, and nothing of nothing is 0", () => {
    assert.equal(percentOf(1, 3), 33.3);
    assert.equal(percentOf(5, 4), 100);
    assert.equal(percentOf(-1, 4), 0);
    assert.equal(percentOf(1, 0), 0);
  });

  test("a container's processors are its limit's, when it has one under the machine's", () => {
    assert.equal(cpuLimit("150000 100000", 8), 1.5);
    assert.equal(cpuLimit("max 100000", 8), null);
    assert.equal(cpuLimit("1600000 100000", 8), null);
    assert.equal(cpuLimit(null, 8), null);
  });

  test("a counter is read by its whole name", () => {
    assert.equal(counterOf("active_file 1\ninactive_file 7", "inactive_file"), 7);
    assert.equal(counterOf("inactive_file_x 7", "inactive_file"), null);
    assert.equal(counterOf(null, "usage_usec"), null);
  });

  test("the memory is the machine's without a limit, the container's with one", async () => {
    const machine = await readMemory();
    assert.equal(machine.totalBytes, os.totalmem());
    assert.equal(machine.limited, false);
    cgroup = { "memory.max": "max" };
    assert.equal((await readMemory()).limited, false);
    vi.spyOn(os, "totalmem").mockReturnValue(16 * GB);
    cgroup = { "memory.max": `${2 * GB}`, "memory.current": `${1.5 * GB}`, "memory.stat": `inactive_file ${0.5 * GB}` };
    assert.deepEqual(await readMemory(), { usedBytes: GB, totalBytes: 2 * GB, usedPercent: 50, limited: true });
  });

  test("the container's swap is its own ; AnsibleForms' own use comes with it", async () => {
    assert.equal(await readSwap(true), null);
    cgroup = { "memory.swap.current": "4096" };
    assert.equal(await readSwap(true), 4096);
    const { process: own, cpu } = await describeResources();
    assert.equal(cpu.load.length, 3);
    assert.ok(own.heapUsedBytes > 0 && own.heapUsedBytes < own.heapLimitBytes && own.usedBytes > own.heapUsedBytes);
    assert.equal(own.node, process.version);
  });

  test("the disk's used and free are its size", async () => {
    const disk = await readDisk();
    assert.equal(disk.usedBytes + disk.freeBytes, disk.totalBytes);
    assert.ok(disk.usedPercent > 0 && disk.usedPercent <= 100);
  });

  test("samples : the first starts the count, one asked for is taken at once, the oldest go", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    // a machine of one processor, busy a quarter of the time, then all of it
    let share = 0.25;
    let busy = 0;
    let idle = 0;
    const pass = (ms) => {
      vi.advanceTimersByTime(ms);
      busy += ms * share;
      idle += ms * (1 - share);
    };
    vi.spyOn(os, "cpus").mockImplementation(() => [{ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }]);
    try {
      pass(SAMPLE_MS);
      await sample();
      assert.equal((await describeResources()).cpu.usedPercent, null);
      pass(SAMPLE_MS);
      await sample();
      assert.equal((await describeResources()).cpu.usedPercent, 25);
      // Refresh : what it did since the last sample ; an ordinary reading waits for the next one
      share = 1;
      pass(2000);
      assert.equal((await describeResources()).cpu.usedPercent, 25);
      const [one, two] = await Promise.all([describeResources(true), describeResources(true)]);
      assert.equal(one.cpu.usedPercent, 100);
      assert.equal(two.history.length, 2);
      for (const key of ["appCpu", "thread", "appMemory", "heap"]) assert.ok(two.history[1][key] >= 0 && two.history[1][key] <= 100, key);
      // again at once : too short to say anything, the last one holds
      pass(200);
      assert.equal((await describeResources(true)).history.length, 2);
      for (let ms = 0; ms < HISTORY_MS * 1.5; ms += SAMPLE_MS) {
        pass(SAMPLE_MS);
        await sample();
      }
      const { history } = await describeResources();
      assert.equal(history.length, HISTORY_MS / SAMPLE_MS + 1);
      assert.equal(Date.now() - Date.parse(history[0].at), HISTORY_MS);
    } finally {
      vi.useRealTimers();
    }
  });
});
