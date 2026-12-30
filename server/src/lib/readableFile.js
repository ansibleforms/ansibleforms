'use strict';
// The files a form may read (fn.fnReadYamlFile, fn.fnReadJsonFile, a form's varsFiles) : any file
// of the server but the ones holding its own secrets. A designer writes the path, and the secrets
// the app starts with (ACCESS_TOKEN_SECRET signs every session) would make them an admin.
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import appConfig from "../../config/app.config.js";
import Errors from "./errors.js";
import { MANAGED_ENV_PATH } from "./envSettings.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// what the system shows of the processes (their environment) and of itself, and the token
// Kubernetes gives the pod
const SYSTEM_FOLDERS = ["/proc", "/sys", "/run/secrets/kubernetes.io"];

// an environment file, with its copies (.env, .env.production, .env.bak), and a backup's copy of
// the managed one (models/backup.model.js)
const ENV_FILE = /^(\.env(\..*)?|managed\.env)$/;

/**
 * A path with its links followed ; the path itself, made absolute, when it is not there.
 *
 * Args:
 *   file (string): the path.
 *
 * Returns:
 *   string: the absolute path.
 */
function realOf(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/**
 * Whether a file holds the server's own secrets : the environment of a process, an environment
 * file, an SSH key of the app's user, the private key of its https certificate.
 *
 * Args:
 *   real (string): the file, absolute, its links followed.
 *
 * Returns:
 *   boolean: true when it does.
 */
function holdsServerSecrets(real) {
  const homes = [appConfig.homePath, os.homedir()].filter(Boolean);
  const folders = [...SYSTEM_FOLDERS, ...homes.map((home) => realOf(path.join(home, ".ssh")))];
  if (folders.some((folder) => real === folder || real.startsWith(folder + path.sep))) return true;
  // the managed env file may have any name (MANAGED_ENV_PATH) : itself, its .bak and its .tmp
  const managed = realOf(MANAGED_ENV_PATH);
  if (real === managed || real.startsWith(`${managed}.`) || ENV_FILE.test(path.basename(real))) return true;
  return real === realOf(process.env.HTTPS_KEY || path.join(__dirname, "../../persistent/certificates/key.pem"));
}

/**
 * The file a form's path names, checked before it is read : its links are followed first, so a link
 * to a secret is refused as the secret is. The caller reads the path returned, not the one given.
 *
 * Args:
 *   file (string): the path, as the form gives it.
 *
 * Returns:
 *   string: the absolute path to read, its links followed.
 *
 * Raises:
 *   BadRequestError: the path is no text (a number would read an open file).
 *   AccessDeniedError: the file holds the server's own secrets.
 *   Error: there is no such file.
 */
export function readableFile(file) {
  if (typeof file !== "string") throw new Errors.BadRequestError("The path of a file to read must be a text");
  const real = fs.realpathSync(file);
  if (holdsServerSecrets(real)) throw new Errors.AccessDeniedError(`The file '${file}' cannot be read by a form: it can hold the server's own secrets`);
  return real;
}

export default { readableFile };
