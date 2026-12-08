// The forms of a file are parsed once per content (models/form.model.js getFormsFromFile) : a
// changed file is read again, and every caller gets its own copy.
import { describe, test, expect, vi } from "vitest";
import YAML from "yaml";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));

const { getFormsFromFile } = await import("../src/models/form.model.js");

describe("the form file cache", () => {
  // a forms folder as formsFolders gives it : its path in the database, read through a snapshot
  let text = "";
  const dir = { name: null, path: "/@content/local/forms", snap: { read: () => text } };

  test("parsed once, and again when the file changes", () => {
    text = "- name: One\n  type: ansible\n";
    const parse = vi.spyOn(YAML, "parse");
    expect(getFormsFromFile(dir, "demo.yaml")[0].name).toBe("One");
    expect(getFormsFromFile(dir, "demo.yaml")[0].name).toBe("One");
    expect(parse).toHaveBeenCalledTimes(1);
    text = "- name: Two, renamed\n  type: ansible\n";
    // a new content : parsed again
    expect(getFormsFromFile(dir, "demo.yaml")[0].name).toBe("Two, renamed");
    expect(parse).toHaveBeenCalledTimes(2);
    parse.mockRestore();
  });

  test("every caller gets its own copy", () => {
    const a = getFormsFromFile(dir, "demo.yaml");
    a[0].name = "changed by a caller";
    expect(getFormsFromFile(dir, "demo.yaml")[0].name).toBe("Two, renamed");
  });

  test("the file it came from is kept on each form, never enumerated", () => {
    const [form] = getFormsFromFile(dir, "demo.yaml");
    expect(form.source).toBe("demo.yaml");
    expect(Object.keys(form)).not.toContain("__cacheKey");
    expect(JSON.stringify(form)).not.toContain("__cacheKey");
  });
});
