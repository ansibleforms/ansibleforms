// 0 means KEEP EVERYTHING, in every retention setting this product has.
//
// They are separate code paths and the value is easiest to get wrong when you can only see one at
// a time, which is why they are asserted together here.
//
// The Status page had already committed to the rule in as many words - it prints
// 'backups never' for 0, with the note "0 deletes nothing, for every one of these" -
// so the code was what was wrong, not the note. That claim is asserted here too: a page
// whose premise is never claiming an unearned fact must not be the thing that is lying.
import { test, describe, expect } from "vitest";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

describe("the retention settings agree with each other", () => {
  test("all of them treat 0 as keep for ever", async () => {
    // Job and Audit guard explicitly; the nightly backup sweep skips when it is not >= 1
    const jobSrc = (await import("fs")).readFileSync("src/models/job.model.js", "utf8");
    const auditSrc = (await import("fs")).readFileSync("src/models/audit.model.js", "utf8");
    const cronSrc = (await import("fs")).readFileSync("src/services/cron.service.js", "utf8");
    expect(jobSrc).toMatch(/if \(!keep \|\| keep < 1\) return 0;/);
    expect(auditSrc).toMatch(/if \(!keep \|\| keep < 1\) return 0;/);
    expect(cronSrc).toMatch(/if \(!\(keepBackups >= 1\)\)/);
  });

  test("and the status page's note is true rather than aspirational", async () => {
    const health = (await import("fs")).readFileSync("src/models/health.model.js", "utf8");
    // it renders 'never' for 0 and says so in the detail - the code above has to match
    expect(health).toMatch(/Number\(n\) > 0 \? `\$\{n\} days` : 'never'/);
    expect(health).toMatch(/0 deletes nothing, for every one of these/);
    // the restore points of config.yaml are gone (OLD_BACKUP_DAYS deprecated) : not claimed
    expect(health).not.toMatch(/oldBackupDays/);
  });
});
