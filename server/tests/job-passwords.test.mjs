// A form's password fields, encrypted in jobs.extravars (lib/jobPasswords.js) : what is sealed,
// what opens it, and what is masked on the way out.
import { describe, test, expect, beforeEach, afterAll } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { isSealed, sealValue, openValue, sealPasswords, openPasswords, maskSealed, maskSealedText } = await import("../src/lib/jobPasswords.js");
const { buildFormOutput, maskPasswords } = await import("../src/lib/formEngine/output.js");
const appConfig = (await import("./__mocks__/app.config.js")).default;

const before = { ...appConfig };
const KEY = "a".repeat(32);
beforeEach(() => Object.assign(appConfig, { encryptionSecret: KEY, encryptionSecretPrevious: null, encryptionSecretDefault: "d".repeat(32) }));
afterAll(() => Object.assign(appConfig, before));

const subforms = [
  { name: "user", fields: [{ name: "name", type: "text" }, { name: "token", type: "password" }, { name: "keys", type: "list", subform: "key" }] },
  { name: "key", fields: [{ name: "k", type: "password" }] },
  { name: "cfg", fields: [{ name: "key", type: "password" }, { name: "host", type: "text" }] },
];
const fields = [
  { name: "top", type: "password" },
  { name: "dotted.name", type: "password" },
  { name: "nested", type: "password", model: "secrets . pw" },
  { name: "indexed", type: "password", model: "servers[1].pw" },
  { name: "twice", type: "password", model: ["one.pw", "two"] },
  { name: "empty", type: "password" },
  { name: "users", type: "list", subform: "user" },
  { name: "config", type: "yaml", subform: "cfg" },
  { name: "host", type: "text" },
];
const raw = {
  top: "PLAIN-1", "dotted.name": "PLAIN-2", nested: "PLAIN-3", indexed: "PLAIN-4", twice: "PLAIN-5", empty: "",
  users: [{ name: "bob", token: "PLAIN-6", keys: [{ k: "PLAIN-7" }] }],
  config: { key: "PLAIN-8", host: "web1" },
  host: "prod-1",
};
// as the form engine writes them, so the paths sealed are the ones really used
const extravars = () => buildFormOutput(fields, raw, { subforms });

describe("the password fields of a form", () => {
  test("are all sealed at the paths the form engine writes, the rest untouched, and open as they were", () => {
    const given = extravars();
    const sealed = sealPasswords(given, fields, subforms);
    expect(JSON.stringify(sealed)).not.toContain("PLAIN");
    expect(sealed).toMatchObject({ host: "prod-1", empty: "", users: [{ name: "bob" }], config: { host: "web1" } });
    expect(given).toEqual(extravars()); // on a copy
    const opened = openPasswords(sealed);
    expect(opened.extravars).toEqual(JSON.parse(JSON.stringify(given)));
    expect([...new Set(opened.secrets)].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `PLAIN-${n}`));
    // whole top-level keys, and only those that held one
    expect(Object.keys(opened.passwords).sort()).toEqual(["config", "dotted.name", "one", "secrets", "servers", "top", "two", "users"]);
  });

  test("are all masked at those paths too : an index, a spaced dot or a dot in the name leaked", () => {
    expect(JSON.stringify(maskPasswords(extravars(), fields, subforms))).not.toContain("PLAIN");
  });

  test("keep their type", () => {
    const sealed = sealPasswords({ top: 1234 }, fields);
    expect(isSealed(sealed.top)).toBe(true);
    expect(openPasswords(sealed)).toMatchObject({ extravars: { top: 1234 }, secrets: ["1234"] });
  });

  test("stay readable under a key the launch reads itself", () => {
    const limit = [{ name: "__limit__", type: "password" }];
    expect(sealPasswords({ __limit__: "web1" }, limit, [], { readable: new Set(["__limit__"]) })).toEqual({ __limit__: "web1" });
  });

  test("sealed again, trusted, are left as they are", () => {
    const sealed = sealPasswords(extravars(), fields, subforms);
    expect(sealPasswords(sealed, fields, subforms, { trusted: true })).toEqual(sealed);
  });
});

describe("text typed like a sealed value", () => {
  test("is sealed as the text it is : a value copied from the database is never opened", () => {
    const copied = sealValue("someone else's");
    const sealed = sealPasswords({ host: copied, top: copied, list: ["$AFSEALED$1$x"] }, fields);
    expect(openPasswords(sealed).extravars).toEqual({ host: copied, top: copied, list: ["$AFSEALED$1$x"] });
  });
});

describe("the key", () => {
  test("the previous one and the default one still open what they sealed", () => {
    const sealed = sealValue("PLAIN");
    Object.assign(appConfig, { encryptionSecret: "b".repeat(32), encryptionSecretPrevious: KEY });
    expect(openValue(sealed)).toBe("PLAIN");
    Object.assign(appConfig, { encryptionSecretPrevious: null, encryptionSecretDefault: KEY });
    expect(openValue(sealed)).toBe("PLAIN");
  });

  test("one that is gone, or a changed byte, is refused ; lenient leaves the value sealed", () => {
    const sealed = sealValue("PLAIN");
    const changed = sealed.slice(0, -1) + (sealed.endsWith("A") ? "B" : "A");
    expect(() => openValue(changed.slice(0, -4))).toThrow(/cannot be decrypted/);
    appConfig.encryptionSecret = "b".repeat(32);
    expect(() => openPasswords({ a: sealed })).toThrow(/another ENCRYPTION_SECRET/);
    expect(openPasswords({ a: sealed }, { lenient: true })).toEqual({ extravars: { a: sealed }, passwords: {}, secrets: [] });
  });
});

describe("what leaves the server", () => {
  test("every sealed value is masked, whatever the form says", () => {
    const data = { a: { b: [sealValue("PLAIN")] }, c: "x" };
    const masked = { a: { b: ["********"] }, c: "x" };
    expect(maskSealed(data)).toEqual(masked);
    expect(JSON.parse(maskSealedText(JSON.stringify(data)))).toEqual(masked);
    expect(maskSealedText(undefined)).toBeUndefined();
  });
});
