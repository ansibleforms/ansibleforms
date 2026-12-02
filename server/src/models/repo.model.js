'use strict';
import Cmd from "../lib/cmd.js";
import { spawn } from "child_process";
import { playbookEnv } from "../lib/playbookEnv.js";
import { stripTrailingSlashes } from "../lib/url.js";
import logger from "../lib/logger.js";
import path from "path";
import fs from "fs";
import os from "os";
import config from '../../config/app.config.js';
import quote from 'shell-quote/quote.js'; // quote values put in a command line : Cmd splits it as a shell would (Cmd.splitCommand), never running one

const SAFE_NAME_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
const SAFE_BRANCH_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._\-/]*$/;
const SAFE_URI_REGEX = /^(https?:\/\/|git:\/\/|ssh:\/\/|[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:)/;
const SAFE_HOST_REGEX = /^[a-zA-Z0-9._-]+$/;

function validateRepoName(name) {
  if (!name || typeof name !== 'string' || !SAFE_NAME_REGEX.test(name) || name.includes('..')) {
    throw new Error(`Invalid repository name: ${name}. Only alphanumeric characters, hyphens, underscores, and dots are allowed.`);
  }
}

/**
 * Whether a repository name is one its folder can carry : letters, digits, dots, dashes and
 * underscores, not starting with a dot, never `..`.
 *
 * Args:
 *   name (string): the name.
 *
 * Returns:
 *   boolean: true when it is.
 */
function isValidRepoName(name) {
  return !!name && typeof name === 'string' && SAFE_NAME_REGEX.test(name) && !name.includes('..');
}

/**
 * A repository's checkout, its git working tree : its name checked, and the folder resolved inside
 * the repositories folder (REPO_PATH), so a name can never reach a folder outside it. git runs
 * here (Repo.checkoutOf) ; what the app reads and writes is under its content root (Repo.folderOf,
 * contentFolder), the same folder unless the repository reads one of its folders as its root.
 *
 * Args:
 *   name (string): the repository's name.
 *
 * Returns:
 *   string: the folder.
 *
 * Raises:
 *   Error: an invalid name, or a folder outside the repositories folder.
 */
function repoFolder(name) {
  validateRepoName(name);
  const root = path.resolve(config.repoPath);
  const folder = path.resolve(root, name);
  if (!folder.startsWith(root + path.sep)) {
    throw new Error(`Invalid repository name: ${name}. Its folder would be outside the repositories folder.`);
  }
  return folder;
}

// ─── the folder a repository is read from ───────────────────────────────────────
// A repository may read one of its folders as its root (its `path` : dev, envs/prod) : the app
// then treats <checkout>/<path> as if it were the whole repository - its forms, playbooks,
// inventories, workflows and the objects it holds are read from there, and everything the app
// writes back goes there. git itself still works on the whole checkout (clone, pull, push,
// status, the history). Two roots, then :
//   checkoutOf(name)  the git working tree, REPO_PATH/<name> : what git runs in
//   folderOf(name)    the content root, the checkout and its path : what everything else reads
// The path of each repository is kept here, in memory, by the repository model (every read of a
// record, every save, pull, clone and push sets it, and every process refreshes it on a change
// notice, models/repository.model.js rememberPaths) : folderOf is synchronous and called
// everywhere, it never waits for the database.

// one folder of the path : as a repository's name, never starting with a dot (.git, a hidden one)
const SAFE_SEGMENT_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
// the longest path kept (the column's size)
const MAX_PATH_LENGTH = 250;
// the path of each repository, by its name ; none : its whole checkout
const contentPaths = new Map();

/**
 * A repository's path as it is stored : trimmed, without a trailing slash ; empty for its whole
 * checkout. Refused when it is not a folder inside the repository : absolute, `..` or `.` in it, an
 * empty folder (a//b), a hidden one (.git), or characters a folder name of the app never has.
 *
 * Args:
 *   value (any): the path given (null, undefined or '' : the whole checkout).
 *
 * Returns:
 *   string: the path, normalised ('' : none).
 *
 * Raises:
 *   Error: a path that is not a folder inside the repository, saying why.
 */
function normalizeRepoPath(value) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") throw new Error("Invalid repository folder: it must be a text, such as dev or envs/prod.");
  // step 1 : trimmed, its trailing slashes dropped (prod/ is prod)
  const text = stripTrailingSlashes(value.trim());
  if (!text) return "";
  // step 2 : relative, each folder a plain name
  if (text.startsWith("/")) throw new Error(`Invalid repository folder: ${text}. It is relative to the repository: no leading /.`);
  if (text.length > MAX_PATH_LENGTH) throw new Error(`Invalid repository folder: it is longer than ${MAX_PATH_LENGTH} characters.`);
  for (const part of text.split("/")) {
    if (!part) throw new Error(`Invalid repository folder: ${text}. It has an empty folder (//).`);
    if (part === ".." || part === ".") throw new Error(`Invalid repository folder: ${text}. It must stay inside the repository: no . nor .. in it.`);
    if (!SAFE_SEGMENT_REGEX.test(part) || part.includes("..")) {
      throw new Error(`Invalid repository folder: ${text}. Each folder has letters, digits, dots, dashes and underscores only, not starting with a dot.`);
    }
  }
  return text;
}

/**
 * Whether a path is one a repository can read as its root (normalizeRepoPath accepts it).
 *
 * Args:
 *   value (any): the path.
 *
 * Returns:
 *   boolean: true when it is (an empty one too : the whole checkout).
 */
function isValidRepoPath(value) {
  try {
    normalizeRepoPath(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The path a repository reads as its root, as kept in memory : '' for its whole checkout (and for
 * a repository this process has not read yet).
 *
 * Args:
 *   name (string): the repository.
 *
 * Returns:
 *   string: its path.
 */
function contentPathOf(name) {
  return contentPaths.get(String(name ?? "")) || "";
}

/**
 * Keeps a repository's path in memory : what folderOf reads from now on. A path that is not valid
 * (a row written by hand) is kept as none, said in the log : never a folder outside the checkout.
 *
 * Args:
 *   name (string): the repository.
 *   value (any): its path, as stored (null or '' : its whole checkout).
 */
function setContentPath(name, value) {
  if (!isValidRepoName(name)) return;
  let normalized = "";
  try {
    normalized = normalizeRepoPath(value);
  } catch (e) {
    logger.error(`Repository '${name}': its folder is not valid, its whole checkout is read meanwhile: ${e.message}`);
  }
  if (normalized) contentPaths.set(name, normalized);
  else contentPaths.delete(name);
}

/**
 * Keeps the paths of every repository in memory at once, from the rows of the repositories table :
 * a repository no longer there is forgotten.
 *
 * Args:
 *   rows (object[]): every repository ({ name, path }).
 */
function setContentPaths(rows) {
  contentPaths.clear();
  for (const row of rows || []) setContentPath(row?.name, row?.path);
}

/**
 * A repository's content root : its checkout, and its path in it when it reads one of its folders
 * as its root. Every read and write of its files (forms, playbooks, objects, the designer's
 * explorers) goes through here ; git runs in its checkout (checkoutOf).
 *
 * Args:
 *   name (string): the repository.
 *   sub (string): its path, when the caller has it (an RTE told by the controller) ; the one kept
 *     in memory by default.
 *
 * Returns:
 *   string: the folder.
 *
 * Raises:
 *   Error: an invalid name or path, or a folder outside the checkout.
 */
function contentFolder(name, sub = contentPathOf(name)) {
  const checkout = repoFolder(name);
  const rel = normalizeRepoPath(sub);
  if (!rel) return checkout;
  const folder = path.resolve(checkout, rel);
  if (!folder.startsWith(checkout + path.sep)) {
    throw new Error(`Invalid repository folder: ${rel}. It would be outside the repository.`);
  }
  return folder;
}

/**
 * Refuses to read a repository whose folder is not in its checkout : a pull that worked on a branch
 * without that folder (a typo, a folder renamed in git) is never read as an empty repository, which
 * would remove every object it holds. A repository not cloned yet, or read whole, passes.
 *
 * Args:
 *   name (string): the repository.
 *
 * Raises:
 *   Error: its checkout is there and its folder is not, naming both.
 */
function assertContentFolder(name) {
  const rel = contentPathOf(name);
  if (!rel) return;
  const checkout = repoFolder(name);
  if (!fs.existsSync(checkout)) return;
  const folder = contentFolder(name);
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Repository '${name}' reads its folder '${rel}', which is not in the branch it pulled: nothing was read, its objects stay as they are. Add the folder in git, or change the repository's folder.`);
  }
}

function validateBranch(branch) {
  if (!branch || typeof branch !== 'string' || !SAFE_BRANCH_REGEX.test(branch) || branch.includes('..')) {
    throw new Error(`Invalid branch name: ${branch}. Only alphanumeric characters, hyphens, underscores, dots, and slashes are allowed.`);
  }
}

function validateUri(uri) {
  if (!uri || typeof uri !== 'string' || !SAFE_URI_REGEX.test(uri)) {
    throw new Error(`Invalid repository URI. URI must start with http://, https://, git://, ssh://, or be an SSH-style path (user@host:path).`);
  }
  if (/[;|&$`\\!(){}[\]<>\n\r]/.test(uri.replace(/https?:\/\/[^@]*@/, ''))) {
    throw new Error(`Repository URI contains invalid characters.`);
  }
}

function validateHostname(host) {
  if (!host || typeof host !== 'string' || !SAFE_HOST_REGEX.test(host)) {
    throw new Error(`Invalid hostname: ${host}. Only alphanumeric characters, dots, hyphens, and underscores are allowed.`);
  }
}

const Repo={

}

// the content root (what the app reads and writes) and the checkout (what git runs in)
Repo.folderOf = contentFolder;
Repo.checkoutOf = repoFolder;
Repo.isValidName = isValidRepoName;
// the folder a repository reads as its root : checked, kept, read back
Repo.normalizePath = normalizeRepoPath;
Repo.isValidPath = isValidRepoPath;
Repo.pathOf = contentPathOf;
Repo.setPath = setContentPath;
Repo.setPaths = setContentPaths;
Repo.assertFolder = assertContentFolder;

// ─── signing in to git ──────────────────────────────────────────────────────────
// A repository's address is cloned as it is : no user and no token in it, so none in its
// .git/config, in the command, or in git's errors. git asks GIT_ASKPASS for them when the server
// wants them : a small script, written once per process, that prints what the app put in the
// environment of that one command (AF_GIT_USERNAME, AF_GIT_PASSWORD, from the repository's
// credential). GIT_TERMINAL_PROMPT=0 : git never waits for someone to type them.
const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
  Username*) printf '%s\\n' "$AF_GIT_USERNAME" ;;
  *) printf '%s\\n' "$AF_GIT_PASSWORD" ;;
esac
`;
let askpassPath = null;

/**
 * The askpass script's path : written the first time, in a folder of its own only this process
 * can read (a fixed name in the shared temp folder could be someone else's file).
 *
 * Returns:
 *   string: the script's path.
 */
Repo.askpass = () => {
  if (askpassPath && fs.existsSync(askpassPath)) return askpassPath;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-git-"));
  const file = path.join(dir, "askpass.sh");
  fs.writeFileSync(file, ASKPASS_SCRIPT, { mode: 0o700 });
  askpassPath = file;
  return file;
};

/**
 * The environment a git command that talks to the server runs with : the askpass script and the
 * user and token it answers with, when the repository signs in with them over http(s).
 *
 * Args:
 *   auth (object|null): { user, password } of the repository's credential, or none.
 *
 * Returns:
 *   object: the variables to add to the command's environment.
 */
Repo.authEnv = (auth) => {
  const env = { GIT_TERMINAL_PROMPT: "0" };
  if (!auth?.user || !auth?.password) return env;
  return { ...env, GIT_ASKPASS: Repo.askpass(), AF_GIT_USERNAME: String(auth.user), AF_GIT_PASSWORD: String(auth.password) };
};

/**
 * A clone made before the askpass sign-in carries the user and token in its remote's address
 * (.git/config) : that address is set back to the repository's own, without them. Once : a
 * remote without them is left as it is.
 *
 * Args:
 *   name (string): the repository.
 *   uri (string): its address, as stored (none : nothing to set back to).
 */
Repo.cleanRemote = async (name, uri) => {
  if (!uri) return;
  const directory = repoFolder(name);
  let current;
  try {
    current = String(await Cmd.executeSilentCommand({ command: "git remote get-url origin", directory, description: "Reading the remote" }, true, true) || "");
  } catch (e) {
    return; // no remote (yet) : nothing to clean
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^@\s]+@/i.test(current.trim())) return;
  validateUri(uri);
  await Cmd.executeSilentCommand({ command: `git remote set-url origin ${quote([uri])}`, directory, description: "Removing the credentials from the remote's address", maskedCommand: "git remote set-url origin <address>" }, true);
  logger.notice(`Repository '${name}': the user and token are no longer kept in its remote's address`);
};

Repo.maskGitToken =(data)=>{
  if(data){
    try{
      // console.log(data.toString())
      var masked = data.toString().replace(/(http[s]{0,1}):\/\/([^:]+):([^@]+)@(.*)/gm,"$1://$2:*******@$4")
      // console.log("==> " + rep)
      return masked
    }catch(e){
      logger.error("Failed to maskGitToken: ",e)
      return data
    }
  }else{
    return data
  }
}

Repo.color = function(t){
  return ([].concat(t)).map(x=> x.replace(/^([^:\n\r]+:)/gm,"<strong class='has-text-info'>$1</strong>")).join("\r\n")
}

/**
 * Move a repository's working tree when the record is renamed.
 *
 * `name` is an editable field and the tree lives at repoPath/<name>, so renaming the row
 * alone orphaned the clone: the renamed repository had no working tree at all and every
 * pull answered "not cloned yet", while the old directory stayed behind. Both names are
 * validated because both become path segments.
 *
 * A repository whose clone never ran has no directory, which is not an error - there is
 * simply nothing to move.
 *
 * @returns {boolean} whether a directory was actually moved. The caller needs this to
 *   know if it has anything to undo when the database write that follows fails: reversing
 *   a move that never happened would be a second no-op at best, and misleading at worst.
 */
Repo.rename = function (oldName, newName) {
    // both folders as every other : the names checked and the folders kept inside the
    // repositories folder (repoFolder), so neither can reach a folder outside it
    const from = repoFolder(oldName);
    const to = repoFolder(newName);
    if (!fs.existsSync(from)) {
        logger.notice(`Repository '${oldName}' has no working tree to move`);
        return false;
    }
    if (fs.existsSync(to)) {
        throw new Error(`Cannot rename repository to '${newName}': a working tree already exists at that name`);
    }
    logger.notice(`Moving repository working tree ${oldName} -> ${newName}`);
    fs.renameSync(from, to);
    // the folder it reads as its root goes with it
    setContentPath(newName, contentPathOf(oldName));
    return true;
};

Repo.delete = async function (name) {
    validateRepoName(name);
    logger.notice("Deleting repository " + name)
    var directory = config.repoPath

    // A repository whose clone never succeeded has no directory on disk. accessSync
    // threw ENOENT for exactly that case, and since Repository.delete does not await
    // this it surfaced as an unhandled rejection while the record was removed anyway.
    // rmSync with force is already a no-op on a missing path, so the check was pure
    // downside.
    fs.rmSync(path.join(directory,name),{force:true,recursive:true})
    return

}

// run git clone
Repo.info = async function (name) {

    validateRepoName(name);
    // logger.notice(`Git repository info : ${name}`)
    var directory = repoFolder(name)

    var cmd
    if(name){
      cmd = `git rev-parse --short HEAD`
    }else{
      throw new Error("No name given")
    }
    return await Cmd.executeSilentCommand({command:cmd,directory:directory,description:"Getting repository info"},true,true)

};

// run git clone
Repo.clone = async function (uri,name,branch=undefined,auth=null) {

    validateRepoName(name);
    validateUri(uri);
    if (branch) {
      validateBranch(branch);
    }

    var directory = config.repoPath
    var exists = true
    try{
      fs.accessSync(path.join(directory,name))
    }catch(e){
      exists=false
    }
    if(exists){
      logger.notice("Repository already exists, pulling instead")
      return await Repo.pull(name, auth, uri)
    }else{
      logger.notice(`Cloning repository: ${Repo.maskGitToken(uri)}`)
      try{
        fs.accessSync(config.repoPath)
      }catch(e){
        try{
          logger.notice("Force creating path: " + directory)
          fs.mkdirSync(directory, { recursive: true,force:true });
        }catch(err){
          logger.error("Failed to create the path: ", err)
          throw err
        }
      }

      var cmd
      if(uri){
        if(branch){
          cmd = `${config.gitCloneCommand} -b ${quote([branch])} --verbose ${quote([uri])} ${quote([name])}`
        }else{
          cmd = `${config.gitCloneCommand} --verbose ${quote([uri])} ${quote([name])}`
        }
      }else{
        throw new Error("No uri given")
      }

      var hostRegex = new RegExp(".*@([^:]+):.*", "g");

      // extract the ssh host from the RAW uri (not the shell-escaped command,
      // where the escaping would corrupt the captured host) e.g. git@host:repo
      var match = hostRegex.exec(uri);
      if(match && uri){
        var host = match[1]
        validateHostname(host);
        logger.notice(`Found host in command: ${host}; adding it to known_hosts`)
        // before the clone, as `ssh-keyscan ... ; git clone` did : a scan that fails does not stop it
        await Repo.addKnownHosts(host).catch((e) => logger.warning(`Could not add the keys of ${host}: ${e.message}`))
      }else{
        logger.warning(`No host found in command`)
      }
      // shown as typed, not as quoted for splitting (http\://host\:3003 read badly)
      var maskedCommand = Repo.maskGitToken(`${config.gitCloneCommand}${branch ? ` -b ${branch}` : ""} --verbose ${uri} ${name}`)
      return await Cmd.executeSilentCommand({command:cmd,directory:directory,description:"Cloning repository",maskedCommand:maskedCommand,env:Repo.authEnv(auth)})

    }
};
// add ssh known hosts
/**
 * Add the host keys for `hosts` to ~/.ssh/known_hosts.
 *
 * A PROMISE, deliberately. This used to register listeners and fall off the end, so the
 * async function resolved `undefined` before ssh-keyscan had run - the `return` on the
 * success branch returned from the 'exit' LISTENER, where nothing reads it, so a caller's
 * `await` never saw success or failure. Worse, the failure branch threw from inside that
 * listener: there is no frame above a child-process event handler, so it was an uncaught
 * exception that would terminate the server. `ssh-keyscan ... >> ~/.ssh/known_hosts`
 * exits non-zero whenever ~/.ssh does not exist or ssh-keyscan is not installed, so that
 * was not a remote possibility.
 *
 * Nothing calls this today - knownhosts.model.js has its own promisified implementation -
 * but it is exported, so the first caller added would have crashed the process.
 */
// Stays `async` on purpose: validateHostname below throws SYNCHRONOUSLY, and callers
// (and tests/repo-integration.test.js) expect a rejected promise, not a thrown error.
// where ssh reads the known host keys : the user's own (a test points it elsewhere)
Repo.knownHostsFile = () => path.join(os.homedir(), ".ssh", "known_hosts");

Repo.addKnownHosts = async function (hosts) {
    if(!hosts){
      throw new Error("No hosts given")
    }
    var hostList = hosts.split(/[\s,]+/).filter(Boolean);
    hostList.forEach(function(h) {
      validateHostname(h);
    });
    logger.notice(`Adding keys for hosts ${hosts}`)
    // ssh-keyscan's own output is the keys, appended to known_hosts here (no shell, no >>)
    const knownHosts = Repo.knownHostsFile()
    logger.notice(`Running: ssh-keyscan ${hostList.join(" ")} >> ${knownHosts}`)
    return new Promise((resolve, reject) => {
      var known_hosts = Cmd.runCommand("ssh-keyscan", ["--", ...hostList])
      var keys = []
      var output = []
      known_hosts.stdout.on('data', function(a){
        logger.info(a)
        keys.push(String(a))
      });
      known_hosts.stderr.on('data', function(a){
        output.push(a)
        logger.error('stderr:'+a);
      });
      // spawn can fail before the process exists (ENOENT); without this the promise
      // would never settle and the caller would hang for ever
      known_hosts.on('error', function(e){
        reject(new Error(`Adding keys failed to start: ${e.message}`))
      });
      known_hosts.on('close', function(code){
        logger.debug('exit')
        if(code==0){
          try {
            fs.mkdirSync(path.dirname(knownHosts), { recursive: true, mode: 0o700 })
            fs.appendFileSync(knownHosts, keys.join(""))
          } catch (e) {
            reject(new Error(`Adding keys failed: ${e.message}`))
            return
          }
          resolve(`Adding keys ran succesfully\n${keys.concat(output).join("\n")}`)
        }else{
          reject(new Error(`\nAdding keys failed with code ${code}\n${output.join("\n")}`))
        }
      });
    });
};


// run a playbook
// auth : the repository's user and token (Repo.authEnv) ; uri : its address, to take a user and
// token out of the remote of a clone made before (Repo.cleanRemote)
Repo.pull = async function (name, auth = null, uri = null) {
      validateRepoName(name);
      await Repo.cleanRemote(name, uri)
      var command = `${config.gitPullCommand} --verbose`
      var directory = repoFolder(name)
      return await Cmd.executeSilentCommand({directory:directory,command:command,description:"Pulling from git",env:Repo.authEnv(auth)},true)
};

/**
 * The pathspec a git command that stages or lists changes is given : the folder a repository reads
 * as its root, quoted, after `--` ; nothing for one read whole.
 *
 * Args:
 *   name (string): the repository.
 *
 * Returns:
 *   string: ' -- <path>', or ''.
 */
function pathspecOf(name) {
  const rel = contentPathOf(name);
  return rel ? ` -- ${quote([rel])}` : "";
}

// does the working tree have uncommitted changes, or local commits not yet
// pushed to the remote ? (issue #414, used to flag unpushed designer work)
Repo.hasChanges = async function (name) {
    const directory = repoFolder(name)
    const clean = (out) => String(out).split("\n").filter(l => l.trim() && !l.startsWith("Running command"))
    // `git status` is the FACT this function exists to establish, so it is not in the
    // catch. It used to be: any failure - the tree not cloned, the 60s command timeout,
    // a stale index.lock, git missing from PATH - was answered as "no local changes".
    // That is the one answer that must never be invented here, because cron.service
    // guards the scheduled pull with `else if (await hasLocalChanges(name))`: a false
    // `false` skips the guard and runs `git pull` over a working tree the designer has
    // uncommitted work in, which is exactly the race it was added for (issue #414). It
    // also made the settings page report a dirty repository as clean.
    // a repository reading one of its folders as its root : the changes in that folder only, the
    // only ones its Push stages (Repo.sync)
    const dirty = await Cmd.executeSilentCommand({ directory, command: `git status --porcelain${pathspecOf(name)}`, description: "Checking status" }, true)
    if (clean(dirty).length > 0) return true
    try {
      // count commits ahead of the upstream. THIS one is genuinely allowed to fail: a
      // branch with no upstream makes `@{u}` an error, and that means "nothing to push".
      const ahead = await Cmd.executeSilentCommand({ directory, command: "git rev-list --count @{u}..HEAD", description: "Checking ahead" }, true)
      return parseInt(clean(ahead)[0] || "0", 10) > 0
    } catch (e) {
      return false
    }
};

// commit local changes and push them, with a fetch/rebase/push retry loop
// (issue #414) ; on a persistent conflict the rebase is aborted and the
// conflicted files are reported in the error
Repo.sync = async function (name, message, auth = null, uri = null) {
    const directory = repoFolder(name)
    const out = []
    // the fetch, the rebase and the push sign in as the repository (Repo.authEnv)
    const env = Repo.authEnv(auth)
    await Repo.cleanRemote(name, uri)
    const attempts = 5

    // commits are made as the application, the triggering user is part of the
    // message ; shell-escape it (the username is user-controlled, no injection)
    const safeMessage = quote([message || "AnsibleForms forms sync"])
    const gitCommit = `git -c user.name="AnsibleForms" -c user.email="ansibleforms@localhost" commit -m ${safeMessage}`

    // stage everything (the working tree of a forms repo is fully managed by AnsibleForms) ; of a
    // repository reading one of its folders as its root, that folder only : the app never commits
    // another one
    out.push(await Cmd.executeSilentCommand({ command: `git add -A${pathspecOf(name)}`, directory, description: "Staging changes" }, true))

    // commit ; "nothing to commit" is not an error, the push may still be needed
    try {
      out.push(await Cmd.executeSilentCommand({ command: gitCommit, directory, description: "Committing changes" }, true))
    } catch (e) {
      if (/nothing (added )?to commit|working tree clean/i.test(e.message)) {
        out.push("Nothing new to commit")
      } else {
        throw e
      }
    }

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        out.push(await Cmd.executeSilentCommand({ command: "git fetch origin", directory, description: "Fetching from git", env }, true))
        try {
          // the identity is needed here too : a rebase rewrites the local commits
          out.push(await Cmd.executeSilentCommand({ command: `git -c user.name="AnsibleForms" -c user.email="ansibleforms@localhost" pull --rebase`, directory, description: "Rebasing on remote", env }, true))
        } catch (e) {
          // a clone of an empty repository has no upstream yet ; nothing to rebase on
          if (/couldn't find remote ref|no such ref was fetched|no tracking information|unknown revision/i.test(e.message)) {
            out.push("Remote branch does not exist yet, skipping rebase")
          } else {
            throw e
          }
        }
        out.push(await Cmd.executeSilentCommand({ command: `${config.gitPushCommand} -u origin HEAD`, directory, description: "Pushing to git", env }, true))
        return out.join("\n")
      } catch (e) {
        // a rebase conflict can not be solved by retrying ; abort and report
        var conflicts = ""
        try {
          conflicts = await Cmd.executeSilentCommand({ command: "git diff --name-only --diff-filter=U", directory, description: "Listing conflicts" }, true)
          // strip the command banner, keep only the actual file list
          conflicts = conflicts.split("\n").filter(l => l.trim() && !l.startsWith("Running command")).join("\n")
        } catch (e2) { /* ignore */ }
        try {
          await Cmd.executeSilentCommand({ command: "git rebase --abort", directory, description: "Aborting rebase" }, true)
        } catch (e2) { /* no rebase in progress */ }
        if (conflicts && conflicts.trim()) {
          throw new Error(`${out.join("\n")}\nSync failed, the rebase has been aborted.\nConflicted files :\n${conflicts.trim()}\nFix the conflicts manually or reset the repository.`, { cause: e })
        }
        if (attempt === attempts) {
          throw new Error(`${out.join("\n")}\nSync failed after ${attempts} attempts :\n${e.message}`, { cause: e })
        }
        out.push(`Sync attempt ${attempt} failed, retrying in 2 seconds...`)
        await new Promise(r => setTimeout(r, 2000))
      }
    }
};
// ─── git with its arguments as a list ───────────────────────────────────────────
// What reads a repository's history (lib/fileVersions.js) : git started with its arguments as an
// array, never a command line split nor a shell, so a path or a commit id given by a request stays
// one argument. Its output is kept as bytes, whole (a file's text read from a commit), up to a size.

// how long a read of the history may take, and the most output it keeps
const GIT_TIMEOUT_MS = 30000;
const GIT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The folder git reads a history in : the repositories folder (REPO_PATH) or one below it, anything
 * else refused.
 *
 * Args:
 *   directory (string): the folder asked for.
 *
 * Returns:
 *   string: the folder, resolved.
 *
 * Raises:
 *   Error: a folder outside the repositories folder.
 */
function gitFolder(directory) {
  const root = path.resolve(config.repoPath);
  const resolved = path.resolve(String(directory || ""));
  if (resolved === root || resolved.startsWith(root + path.sep)) return resolved;
  throw new Error(`git can not run in '${resolved}': only in a repository's folder`);
}

/**
 * Runs git in a folder with its arguments as they are given, and gives its output.
 *
 * Args:
 *   directory (string): where it runs : in the repositories folder (gitFolder), anything else
 *     refused.
 *   args (string[]): git's arguments, each one argument (no shell, no splitting).
 *   opts (object): { maxBytes (the most output kept, GIT_MAX_BYTES by default ; more : refused),
 *     timeoutMs (GIT_TIMEOUT_MS by default) }.
 *
 * Returns:
 *   Promise<Buffer>: what it wrote on its standard output.
 *
 * Raises:
 *   Error: a folder outside those, an argument that is not text, git could not start, ended with
 *     another code than 0, ran out of time, or wrote more than maxBytes ; the message is its error
 *     output.
 */
Repo.git = function (directory, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let cwd;
    try {
      // step 1 : where it runs, and every argument a string of its own
      cwd = gitFolder(directory);
      if (!Array.isArray(args) || args.some((a) => typeof a !== "string" || a.includes("\0"))) {
        throw new Error("git is given its arguments as a list of texts");
      }
    } catch (e) {
      reject(e);
      return;
    }
    const maxBytes = opts.maxBytes || GIT_MAX_BYTES;
    // step 2 : started without a shell, with the environment a playbook gets (none of the app's
    // secrets) and never waiting for a password
    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...playbookEnv(process.env), GIT_TERMINAL_PROMPT: "0" } });
    const out = [];
    const err = [];
    let size = 0;
    let failed = null;
    const timer = setTimeout(() => {
      failed = new Error("git ran out of time");
      child.kill("SIGKILL");
    }, opts.timeoutMs || GIT_TIMEOUT_MS);
    // step 3 : its output kept whole, up to the size
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        if (!failed) failed = new Error("git's output is too big");
        child.kill("SIGKILL");
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(e?.code === "ENOENT" ? "git was not found" : e.message, { cause: e }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failed) return reject(failed);
      if (code !== 0) return reject(new Error(Cmd.maskUrlCredentials(Buffer.concat(err).toString("utf8").trim()) || `git ended with code ${code}`));
      resolve(Buffer.concat(out));
    });
  });
};

export default  Repo;
export { validateRepoName, isValidRepoName, repoFolder, contentFolder, normalizeRepoPath, isValidRepoPath, validateBranch, validateUri, validateHostname };
