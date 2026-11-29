// Connections > Registries in the schema and the config seed.
//   - the schema : the registries table on a fresh install and on an upgrade, in the manifest, and
//     the repositories' use_for_registries usage flag
//   - the seed : a registries section, after the credentials it names
//   - a credential a registry names is in use : its delete and its rename are refused
import { describe, test, expect, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf8");

vi.mock("../src/models/db.model.js", () => ({
  default: { do: async () => [], tryDo: async () => [], transaction: async (fn) => fn(async () => []) },
}));

const { SCHEMA_MANIFEST } = await import("../src/models/schema.model.js");
const { validateSeed } = await import("../src/lib/seed-schema.js");
const { listSections } = await import("../src/lib/seed.js");
const types = await import("../src/lib/repoObjects/types.js");

// ------------------------------------------------------------------
// the schema
// ------------------------------------------------------------------
describe("the registries table", () => {
  test("a fresh install and an upgrade make the same one", () => {
    const table = (sql) => /CREATE TABLE `registries` \(([\s\S]*?)\) ENGINE/.exec(sql)?.[1].replace(/\s+/g, " ").trim();
    const fresh = table(read("src/db/create_schema_and_tables.sql"));
    expect(fresh).toBeTruthy();
    expect(fresh).toBe(table(read("src/db/create_registries_table.sql")));
    expect(fresh).toMatch(/`url` varchar\(500\) NOT NULL/);
    expect(fresh).toMatch(/`credential` varchar\(250\) DEFAULT NULL/);
    expect(fresh).toMatch(/`tls_verify` tinyint\(4\) DEFAULT 1/);
    expect(fresh).toMatch(/UNIQUE KEY .*\(`name`\)/);
  });

  test("is in the schema manifest, and the 7 patch adds it with its usage flag", () => {
    expect(SCHEMA_MANIFEST.base.tables).toContain("registries");
    expect(SCHEMA_MANIFEST.patches.patchVersion7.tables).toContain("registries");
    for (const c of ["repositories.use_for_registries", "registries.repository", "registries.repo_file"]) {
      expect(SCHEMA_MANIFEST.patches.patchVersion7.columns).toContain(c);
    }
    const patch = /async function patchVersion7\([\s\S]*?\n\}/.exec(read("src/models/schema.model.js"))[0];
    expect(patch).toMatch(/addTable\("registries"/);
    expect(read("src/db/create_schema_and_tables.sql")).toMatch(/`use_for_registries` tinyint\(4\) DEFAULT 0/);
  });
});

// ------------------------------------------------------------------
// config as code : the repositories' usage
// ------------------------------------------------------------------
describe("the registries kept in a repository", () => {
  test("a connections usage of its own, under controller_registries, read after the credentials", () => {
    const type = types.typeOf("registries");
    expect(type).toMatchObject({ flag: "use_for_registries", category: "connections", objects: true, oneOnly: true, references: ["credentials"] });
    expect(types.fileKeyOf("registries")).toBe("controller_registries");
    expect(types.APPLY_ORDER.indexOf("credentials")).toBeLessThan(types.APPLY_ORDER.indexOf("registries"));
  });
});

// ------------------------------------------------------------------
// the config seed
// ------------------------------------------------------------------
describe("the seed's registries section", () => {
  test("declares a name, a description, an address, a credential and its TLS check", () => {
    expect(() =>
      validateSeed({
        credentials: { items: [{ name: "ghcr-login", credential_type: "registry", user: "pusher", password: "${GHCR_TOKEN}" }] },
        registries: {
          items: [
            { name: "ghcr", description: "The team's images", url: "ghcr.io/myorg", credential: "ghcr-login" },
            { name: "lab", url: "registry.lab:5000", tls_verify: false },
          ],
        },
      }),
    ).not.toThrow();
  });

  test("its address is required, and nothing else is accepted", () => {
    expect(() => validateSeed({ registries: { items: [{ name: "ghcr" }] } })).toThrow(/validation failed/);
    expect(() => validateSeed({ registries: { items: [{ name: "ghcr", url: "" }] } })).toThrow(/validation failed/);
    expect(() => validateSeed({ registries: { items: [{ name: "ghcr", url: "ghcr.io", password: "x" }] } })).toThrow(/'password'/);
    expect(() => validateSeed({ registries: { items: [{ name: "a", url: "r" }, { name: "a", url: "r" }] } })).toThrow(/duplicate registries names/);
  });

  test("is applied after the credentials it names", () => {
    const keys = listSections.map((s) => s.key);
    expect(keys).toContain("registries");
    expect(keys.indexOf("credentials")).toBeLessThan(keys.indexOf("registries"));
    expect(listSections.find((s) => s.key === "registries").modelName).toBe("registry");
  });
});

// ------------------------------------------------------------------
// a credential a registry names is in use
// ------------------------------------------------------------------
describe("the credential a registry names", () => {
  test("counts as used : its delete and its rename are refused (assertUnused reads usageCounts)", () => {
    const src = read("src/models/credential.model.v2.js");
    expect(src).toMatch(/\{ table: 'registries', column: 'credential', label: 'registry'/);
  });
});
