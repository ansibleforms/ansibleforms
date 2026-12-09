// The local Designer files in the app's backups (lib/contentBackup.js) : each backup holds them in
// content.json.gz, the Designer's Restore lists the backups holding them and puts them back. A
// backup name comes straight from the restore URL : one that is not a backup folder's is refused as
// a bad request (400), never read as a path.
import { describe, test, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
// the content_files table : there, unless a test takes it away (a schema of before 7.11.0)
const schema = vi.hoisted(() => ({ hasContentTable: true }));
vi.mock("../src/models/db.model.js", () => ({
  default: { do: async (sql) => (/^SHOW TABLES/.test(sql) && schema.hasContentTable ? [{ Tables_in_AnsibleForms: "content_files" }] : []) },
}));
// the Designer's files : in the test's folders (helpers/diskContent.mjs)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "af-content-backup-"));
const appConfig = (await import("./__mocks__/app.config.js")).default;
const { isolateRealConfig } = await import("./helpers/realConfig.mjs");
const real = isolateRealConfig(ROOT, path.join(ROOT, "config.yaml"));
const { default: Errors } = await import("../src/lib/errors.js");
const backup = await import("../src/lib/contentBackup.js");
const { default: Form } = await import("../src/models/form.model.js");

const FOLDER = "20261209101500";
const local = (...p) => path.join(real.formsFolderPath, ...p);

beforeEach(() => {
  schema.hasContentTable = true;
  appConfig.backupPath = path.join(ROOT, "backups");
  fs.rmSync(appConfig.backupPath, { recursive: true, force: true });
  fs.mkdirSync(path.join(appConfig.backupPath, FOLDER), { recursive: true });
  fs.rmSync(real.formsFolderPath, { recursive: true, force: true });
  fs.mkdirSync(local("team"), { recursive: true });
  fs.writeFileSync(local("deploy.yaml"), "name: Deploy\n");
  fs.writeFileSync(local("team", "remove.yaml"), "name: Remove\n");
});

describe("a backup name", () => {
  test.each(["bogus", "config.yaml.bak.20261018120000000", "../20261209101500", "", undefined])("'%s' is a BadRequestError", (name) => {
    expect(() => backup.readContentBackup(name)).toThrow(Errors.BadRequestError);
  });

  test("a backup without Designer files : not found, and not listed", () => {
    expect(() => backup.readContentBackup(FOLDER)).toThrow(Errors.NotFoundError);
    expect(backup.contentBackups()).toEqual([]);
  });
});

describe("written, listed and restored", () => {
  test("the backup before the upgrade of a schema of before 7.11.0 : no table, no file, no error", async () => {
    schema.hasContentTable = false;
    expect(await backup.writeContentBackup(path.join(appConfig.backupPath, FOLDER))).toBe(0);
    expect(fs.existsSync(path.join(appConfig.backupPath, FOLDER, backup.CONTENT_BACKUP_NAME))).toBe(false);
  });

  test("the local files written with their kind, listed with the backup's date and description", async () => {
    fs.writeFileSync(path.join(appConfig.backupPath, FOLDER, "meta.yaml"), "description: before the upgrade\n");
    const n = await backup.writeContentBackup(path.join(appConfig.backupPath, FOLDER));
    expect(n).toBe(2);
    expect((fs.statSync(path.join(appConfig.backupPath, FOLDER, backup.CONTENT_BACKUP_NAME)).mode & 0o777).toString(8)).toBe("600");
    const files = backup.readContentBackup(FOLDER);
    expect(files.map((f) => [f.kind, f.path, f.content.toString()])).toEqual([
      ["forms", "deploy.yaml", "name: Deploy\n"],
      ["forms", "team/remove.yaml", "name: Remove\n"],
    ]);
    expect(Form.backups()).toEqual([{ file: FOLDER, date: "2026-12-09 10:15:00", description: "before the upgrade" }]);
  });

  test("a restore puts the backup's files back : one edited since rewritten, one added since removed", async () => {
    await backup.writeContentBackup(path.join(appConfig.backupPath, FOLDER));
    fs.writeFileSync(local("deploy.yaml"), "name: Deploy, edited\n");
    fs.writeFileSync(local("new.yaml"), "name: New\n");
    fs.rmSync(local("team", "remove.yaml"));
    expect(await Form.restore(FOLDER, false, "admin")).toBe(true);
    expect(fs.readFileSync(local("deploy.yaml"), "utf8")).toBe("name: Deploy\n");
    expect(fs.readFileSync(local("team", "remove.yaml"), "utf8")).toBe("name: Remove\n");
    expect(fs.existsSync(local("new.yaml"))).toBe(false);
  });

  test("the roles a backup gives, for the check of a designer who is no admin", async () => {
    const rolesDir = path.join(path.dirname(real.categoriesPath), "roles-local");
    fs.mkdirSync(rolesDir, { recursive: true });
    fs.writeFileSync(path.join(rolesDir, "roles.yaml"), "controller_roles:\n  - name: admin\n    groups: [local/admins]\n");
    await backup.writeContentBackup(path.join(appConfig.backupPath, FOLDER));
    expect(await Form.backupRoles(FOLDER)).toEqual([{ name: "admin", groups: ["local/admins"] }]);
    fs.rmSync(rolesDir, { recursive: true, force: true });
  });
});
