// The names of the contributors in the changelog of a release (.github/scripts/credit-contributors.mjs).
import { describe, it, expect } from "vitest";
import { commitsOf, credit, newestSection } from "../../.github/scripts/credit-contributors.mjs";

const [A, B, C] = ["a", "b", "c"].map((x) => x.repeat(40));
const URL = "https://github.com/ansibleforms/ansibleforms";
const line = (text, sha) => `* ${text} ([${sha.slice(0, 7)}](${URL}/commit/${sha}))`;
const thanks = (login) => `, **thanks to [@${login}](https://github.com/${login})**`;

describe("the contributors named in the changelog", () => {
  const text = ["### Fixed", "", line("one", A), line(`two ([#7](${URL}/issues/7))`, B), line("three", A), "* no commit"].join("\n");

  it("are named in bold after the link of the commit, on every line of theirs", () => {
    expect(credit(text, new Map([[A, "someone"]])).split("\n")).toEqual([
      "### Fixed",
      "",
      line("one", A) + thanks("someone"),
      line(`two ([#7](${URL}/issues/7))`, B),
      line("three", A) + thanks("someone"),
      "* no commit",
    ]);
  });

  it("are named once, however often it runs", () => {
    const people = new Map([[A, "someone"], [B, "other"]]);
    const once = credit(text, people);
    expect(credit(once, people)).toBe(once);
    expect(commitsOf(once)).toEqual([]);
  });

  it("are looked up once for each commit, in lines ending with \\r too", () => {
    expect(commitsOf(text)).toEqual([A, B]);
    expect(credit(line("one", A) + "\r", new Map([[A, "someone"]]))).toBe(line("one", A) + thanks("someone"));
  });

  it("only change the newest version's section", () => {
    const parts = ["# Changelog\n\n", `## [2.0.0](x)\n${line("new", B)}\n\n`, `## [1.0.0](x)\n${line("old", C)}\n## [0.9.0]\n`];
    expect(newestSection(parts.join(""))).toEqual(parts);
    expect(newestSection("nothing yet")).toEqual(["nothing yet", "", ""]);
  });
});
