/******************************************************************/
/*                                                                */
/*  What a job's custom credentials give it besides extra vars    */
/*  (lib/credentialTypeDefs.js) : files, written in the job's own */
/*  private folder and removed with it, the environment of its    */
/*  playbook, and the extra vars naming a file. The controller    */
/*  sends them sealed with the job's secrets, every value filled  */
/*  in but the files' paths, only known here.                     */
/*                                                                */
/******************************************************************/
import fs from "fs";
import path from "path";

// the capability this runner says it has (its hello, its health) : the controller refuses to hand a
// job with such credentials to a runner without it (lib/jobSecrets.js assertInjects)
export const INJECTORS_CAPABILITY = "credentialInjectors";

/**
 * Writes a job's credential files and fills their paths in what names them.
 *
 * Args:
 *   inject (object|null): what the controller sent : { vars, env, files: [{ name, content }] }, a
 *     value or a content that names a file given as its parts.
 *   jobFolder (string): the job's own folder (ansible-core.js makeJobFolder).
 *
 * Returns:
 *   object: { vars, env }, ready for the playbook ; both empty without any.
 *
 * Raises:
 *   Error: a file cannot be written.
 */
export function makeInjections(inject, jobFolder) {
  if (!inject) return { vars: {}, env: {} };
  // step 1 : the files' paths, all of them first as a file may name another ; named here, never by
  // what was sent
  const files = inject.files || [];
  const dir = path.join(jobFolder, "credentials");
  const paths = new Map(files.map(({ name }, i) => [name, path.join(dir, `file_${i}`)]));
  // step 2 : a path, where a value names one ({ $parts: [text | { file }] })
  const fill = (value) => {
    if (Array.isArray(value)) return value.map(fill);
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value.$parts)) return value.$parts.map((p) => (typeof p === "string" ? p : paths.get(p.file) || "")).join("");
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
  };
  // step 3 : the files, readable by this user only
  if (files.length) fs.mkdirSync(dir, { mode: 0o700 });
  for (const { name, content } of files) {
    fs.writeFileSync(paths.get(name), String(fill(content ?? "")), { mode: 0o600, flag: "wx" });
  }
  const env = Object.fromEntries(Object.entries(inject.env || {}).map(([k, v]) => [k, String(fill(v))]));
  return { vars: fill(inject.vars || {}), env };
}

export default { INJECTORS_CAPABILITY, makeInjections };
