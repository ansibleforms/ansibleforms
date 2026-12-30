// The settings of Settings > System as help.yaml describes them : each shown with a help of its own that
// fits its line, its choices in words covering what is allowed, and the values warned of real ones.
import { describe, expect, test } from "vitest";
import fs from "fs";
import YAML from "yaml";

// (read from its source : the module itself wants a database)
const source = fs.readFileSync(new URL("../src/lib/envSettings.js", import.meta.url), "utf8");
const OWNED_ELSEWHERE = new RegExp(/export const OWNED_ELSEWHERE =\s*\/(.+?)\/;/.exec(source)[1]);
const doc = YAML.parse(fs.readFileSync(new URL("../help.yaml", import.meta.url), "utf8"));
const all = doc.find((section) => section.link === "environment-variable").items;
const shown = all.filter((x) => !OWNED_ELSEWHERE.test(x.name));
const allowed = (x) => String(x.allowed || "").split(",").map((name) => name.trim());

describe("the settings of Settings > System", () => {
  test("each has a title and a help of one line, a sentence", () => {
    expect(shown.length).toBeGreaterThan(60);
    expect(shown.filter((x) => !x.short || !x.hint).map((x) => x.name)).toEqual([]);
    expect(shown.filter((x) => x.hint.length > 95).map((x) => `${x.name} ${x.hint.length}`)).toEqual([]);
    expect(shown.filter((x) => !x.hint.endsWith(".")).map((x) => x.name)).toEqual([]);
  });

  test("the choices in words are all of those allowed", () => {
    for (const name of ["LOG_LEVEL", "LOG_FORMAT", "LAUNCH_VALIDATION", "EXPRESSION_SANITIZER"]) {
      const x = all.find((item) => item.name === name);
      const titled = x.choices.filter((choice) => choice.title).map((choice) => String(choice.name));
      expect(allowed(x).filter((value) => !titled.includes(value)), name).toEqual([]);
    }
  });

  test("a default is among the choices", () => {
    for (const x of all.filter((item) => item.choices?.some((choice) => choice.title))) {
      expect(x.choices.map((choice) => String(choice.name)), x.name).toContain(String(x.default));
    }
  });

  test("no default is warned of", () => {
    const risky = all.filter((x) => x.risk);
    expect(risky.length).toBeGreaterThan(5);
    for (const x of risky) expect(x.risk.values, x.name).not.toContain(String(x.default));
  });
});
