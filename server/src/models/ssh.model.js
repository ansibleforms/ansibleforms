'use strict';
import logger from "../lib/logger.js";
import config from "../../config/app.config.js";
import fs from "fs";
import path from "path";
import ssh_keygen from "../lib/ssh-keygen.js";
import { normalizeKey } from "../rte/sshKey.js";
// Computed when used, not at import, so HOME_PATH can change without a restart. The value
// is identical unless the setting changes, so nothing moves for an instance that never
// touches it - and existing keys stay at the old path (the settings page says so).
const privateKeyPath = () => path.join(config.homePath, '/.ssh/id_rsa');
const publicKeyPath = () => path.join(config.homePath, '/.ssh/id_rsa.pub');

// constructor for ssh config
var Ssh=function(ssh){
    this.key = ssh.key;
};
// generate new keys (used only once during startup of ansibleforms (in the init/index.js))
Ssh.generate = function(force){
  // the .ssh folder of the home path may not exist yet (a fresh install with HOME_PATH on a new
  // volume, a home made without one) : made first, readable by this user only, as Ssh.update
  // does - ssh-keygen does not make it, and the key was never made
  try {
    fs.mkdirSync(path.dirname(privateKeyPath()), { recursive: true, mode: 0o700 })
  } catch (err) {
    return Promise.reject(err)
  }
  return ssh_keygen.keygen({
    path: privateKeyPath(),
    read: true,
    force: force,
    destroy: false,
    comment: 'info@ansibleguy.com',
    password: false,
    size: '2048',
    format: 'PEM'
  })
  .then((keys)=>{
    // the private key is never logged, at any level : a debug log is read and shipped (syslog)
    // by more people than may sign in as AnsibleForms on every server
    logger.warning('SSH Keys created!');
    logger.notice('public key: '+keys.pubKey);
  })
}

/**
 * Replaces the app's private key with another one, its public key made from it. The new key is
 * tried first in a folder of its own beside the key in use, which is only written over once its
 * public key could be made : a key that cannot be used never costs the working one.
 *
 * Args:
 *   record (object): { key } : the private key (PEM or OpenSSH), without a passphrase.
 *
 * Returns:
 *   Promise<void>: settles once both keys are written.
 *
 * Raises:
 *   BadRequestError: the key is no usable private key ; the key in use stays.
 *   Error: the keys could not be written.
 */
Ssh.update = async function (record) {
  logger.info(`Updating ssh key`)
  const sshDir = path.dirname(privateKeyPath())
  let tryDir
  try {
    // step 1 : the .ssh folder of the home path may not exist yet (a fresh install, a new
    // HOME_PATH) : made first, private to the app, or the key could not be written
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 })
    // step 2 : the new key in a private folder of its own (mkdtemp : 0700), as ssh reads it
    tryDir = fs.mkdtempSync(path.join(sshDir, 'new-key-'))
    const tryPath = path.join(tryDir, 'id_rsa')
    const key = normalizeKey(record.key)
    fs.writeFileSync(tryPath, key, { mode: 0o600 })
    // step 3 : its public key, which only a usable private key gives
    await ssh_keygen.keygen({ publicOnly: true, path: tryPath, read: false })
    const publicKey = fs.readFileSync(`${tryPath}.pub`)
    // step 4 : both over the ones in use, written in place (a key file may be a mount or a link).
    // The public one first : should it fail, the private key in use is still untouched
    fs.writeFileSync(publicKeyPath(), publicKey)
    fs.writeFileSync(privateKeyPath(), key, { mode: 0o600 })
    logger.notice('Public SSH Key created!')
    logger.debug('public key: ' + publicKey.toString().trim())
  } catch (e) {
    logger.error(`The SSH key was not updated: ${e.message || e}`)
    throw e
  } finally {
    if (tryDir) fs.rmSync(tryDir, { recursive: true, force: true })
  }
};
/**
 * The app's private key, as its file holds it : what a repository holding the SSH page compares
 * a file's key with (lib/repoObjects/ssh.js), never written to it.
 *
 * Returns:
 *   Promise<string>: the key ; empty when there is none.
 */
Ssh.privateKey = async function () {
  try {
    return await fs.promises.readFile(privateKeyPath(), 'utf8')
  } catch {
    return ''
  }
}

// get private & public key info
Ssh.find = function () {
  logger.info("Reading sshkey key")
  return ssh_keygen.keygen({              // get random art for private key
    randomArt: true,
    path: privateKeyPath()
  })
  .then((out)=>{
    // logger.debug("Private key found")
    return fs.promises.readFile(publicKeyPath())  // read public key
      .then((pubkey)=>{
        return {art:out.art,publicKey:pubkey.toString()}
      })
      .catch(()=>{
        logger.error("No public key found")
        return Promise.resolve({art:out.art,publicKey:""})
      })

  })

};
export default  Ssh;
