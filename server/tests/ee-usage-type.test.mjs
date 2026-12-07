// The EE images' usage type : given by runner_execution_environments: (not controller_), runner_rte:
// (its name before 7.10.0) still read, read by its own reader
import { describe, test } from "vitest";
import assert from "node:assert/strict";
import * as types from "../src/lib/repoObjects/types.js";

describe("the EE images' usage type", () => {
  test("its files give it by runner_execution_environments:, the others keep controller_", () => {
    assert.equal(types.fileKeyOf("rte"), "runner_execution_environments");
    assert.equal(types.typeKeyOf("runner_execution_environments"), "rte");
    assert.ok(types.FILE_KEYS.includes("runner_execution_environments"));
    assert.equal(types.fileKeyOf("credentials"), "controller_credentials");
    assert.equal(types.typeKeyOf("runner_rte"), "rte");
    assert.equal(types.typeKeyOf("controller_rte"), null);
    assert.equal(types.typeKeyOf("runner_credentials"), null);
    assert.ok(types.FILE_KEYS.includes("runner_rte"));
  });

  test("runner_rte:, its name before, still read : the key a file gives is found", () => {
    assert.deepEqual(types.fileKeysOf("rte"), ["runner_execution_environments", "runner_rte"]);
    assert.equal(types.fileKeyIn("rte", { runner_rte: [] }), "runner_rte");
    assert.equal(types.fileKeyIn("rte", { runner_execution_environments: [] }), "runner_execution_environments");
    assert.equal(types.fileKeyIn("rte", {}), "runner_execution_environments");
    assert.equal(types.fileKeyIn("rte", null), "runner_execution_environments");
    assert.deepEqual(types.fileKeysOf("credentials"), ["controller_credentials"]);
  });

  test("any number of repositories, a designer type no engine descriptor reads", () => {
    const rte = types.typeOf("rte");
    assert.equal(rte.flag, "use_for_rte");
    assert.equal(rte.category, "designer");
    assert.ok(!rte.oneOnly);
    assert.ok(!rte.objects);
    assert.ok(types.CONTENT_KEYS.includes("rte"));
  });
});
