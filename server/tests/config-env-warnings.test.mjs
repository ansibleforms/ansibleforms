// config.yaml's variables (lib/configEnv.js) : deprecated since 7.11.0, each said once at start
// while it is set, none when none is.
import { test, expect } from "vitest";
import { configEnvWarnings } from "../src/lib/configEnv.js";

test("each one set is said, none when none is", () => {
  expect(configEnvWarnings({})).toEqual([]);
  expect(configEnvWarnings({ CONFIG_PATH: "", ENABLE_CONFIG_IN_DATABASE: "" })).toEqual([]);
  const said = configEnvWarnings({ CONFIG_PATH: "/app/config.yaml", ENABLE_CONFIG_IN_DATABASE: "1" });
  expect(said).toHaveLength(2);
  expect(said[0]).toMatch(/^CONFIG_PATH is deprecated since 7\.11\.0 \(removed in 8\.0\): .*ROLES_PATH/);
  expect(said[1]).toMatch(/^ENABLE_CONFIG_IN_DATABASE is deprecated since 7\.11\.0 \(removed in 8\.0\)/);
});

test("ENABLE_CONFIG_IN_DATABASE=0 is set too : said, as it is still read", () => {
  expect(configEnvWarnings({ ENABLE_CONFIG_IN_DATABASE: "0" })).toHaveLength(1);
});
