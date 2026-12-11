// The Designer reads the forms one file at a time (lib/formsIndex.js) : an index of the forms,
// each file's forms when it is opened, and a save of the files read with every other file's forms
// put back from the disk.
import { test, expect } from "vitest";
import yaml from "yaml";
import { formsIndex, formsOfFile, sentFileKeys, withUnsentFiles, formsFileKey } from "../src/lib/formsIndex.js";

const shown = [
  { name: "Deploy", type: "ansible", icon: "rocket", categories: ["Ops"], fields: [{ name: "host", type: "text" }], source: "ops.yaml" },
  { name: "Restart", type: "ansible", icon: "redo", fields: [], source: "ops.yaml" },
  { name: "Hello", type: "ansible", icon: "hand", order: 2, fields: [], source: "team/hello.yaml", repository: "teamforms" },
  { name: "Shared", type: "subform", fields: [], source: "shared.yaml", readOnly: true },
];

test("the index gives each form's summary, never its fields", () => {
  const index = formsIndex(shown);
  expect(index).toHaveLength(4);
  expect(index[0]).toEqual({ summary: true, name: "Deploy", type: "ansible", icon: "rocket", categories: ["Ops"], source: "ops.yaml" });
  expect(index[2]).toEqual({ summary: true, name: "Hello", type: "ansible", icon: "hand", order: 2, source: "team/hello.yaml", repository: "teamforms" });
  expect(index[3].readOnly).toBe(true);
  for (const f of index) expect(f.fields).toBeUndefined();
});

test("a file's forms, in their order, told apart by their repository", () => {
  expect(formsOfFile(shown, null, "ops.yaml").map((f) => f.name)).toEqual(["Deploy", "Restart"]);
  expect(formsOfFile(shown, "teamforms", "team/hello.yaml").map((f) => f.name)).toEqual(["Hello"]);
  expect(formsOfFile(shown, null, "team/hello.yaml")).toEqual([]);
});

test("the files a save names, as keys ; none named : a save of every form", () => {
  expect(sentFileKeys(undefined)).toBeNull();
  expect([...sentFileKeys([{ source: "ops.yaml" }, { repository: "teamforms", source: "team/hello.yaml" }, { source: "" }, null])]).toEqual([
    formsFileKey(null, "ops.yaml"),
    formsFileKey("teamforms", "team/hello.yaml"),
  ]);
});

test("a save of one file : the other files' forms put back, its own as sent, comments kept", () => {
  const sent = [
    "categories: []",
    "forms:",
    "  # the one edited",
    "  - name: Deploy",
    "    type: ansible",
    "    source: ops.yaml",
    "",
  ].join("\n");
  const out = withUnsentFiles(sent, shown, sentFileKeys([{ source: "ops.yaml" }]));
  expect(out).toContain("# the one edited");
  const forms = yaml.parse(out).forms;
  // Restart is gone from ops.yaml (deleted in the Designer) ; the other files' forms are back
  expect(forms.map((f) => f.name)).toEqual(["Deploy", "Hello", "Shared"]);
  // whole, as on disk, without the server's readOnly
  expect(forms[1].fields).toEqual([]);
  expect(forms[1].repository).toBe("teamforms");
  expect(forms[2].readOnly).toBeUndefined();
});

test("a form moved into a file not read : that file's forms put back next to it", () => {
  const sent = "forms:\n  - name: Deploy\n    source: shared.yaml\n";
  const forms = yaml.parse(withUnsentFiles(sent, shown, sentFileKeys([{ source: "ops.yaml" }]))).forms;
  expect(forms.filter((f) => f.source === "shared.yaml").map((f) => f.name)).toEqual(["Deploy", "Shared"]);
  expect(forms.some((f) => f.name === "Restart")).toBe(false);
});

test("a document without forms gets them ; one that does not parse is refused", () => {
  const forms = yaml.parse(withUnsentFiles("categories: []\n", shown, new Set())).forms;
  expect(forms).toHaveLength(4);
  expect(() => withUnsentFiles("forms: [\n", shown, new Set())).toThrow();
});
