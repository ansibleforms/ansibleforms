'use strict';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import logger from './logger.js';

// Live TLS certificate reload.
//
// https.config reads the key and certificate FILES at import and hands the contents to
// https.createServer, so a renewed certificate needed a restart. Node has a designed API for
// exactly this - server.setSecureContext() replaces the context for new connections - so the
// settings page can point HTTPS_KEY / HTTPS_CERT at new files, or the same files after a
// renewal, without dropping the process.
//
// An encrypted private key is opened with HTTPS_KEY_PASSPHRASE, read at every apply too.
//
// Existing connections keep the old context, which is how TLS works: only new handshakes see
// the new certificate.
const __dirname_h = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_KEY = path.resolve(__dirname_h, '../../persistent/certificates/key.pem');
const DEFAULT_CERT = path.resolve(__dirname_h, '../../persistent/certificates/cert.pem');

let server = null;

// A PEM private key protected by a passphrase : PKCS#8 (BEGIN ENCRYPTED PRIVATE KEY) or the
// older form (Proc-Type: 4,ENCRYPTED under BEGIN RSA/EC PRIVATE KEY).
const ENCRYPTED_PEM = /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/;

/**
 * Why the TLS private key cannot be opened with the passphrase (HTTPS_KEY_PASSPHRASE), or null
 * when it can. Only an encrypted key is checked : a plain key works as before, with or without a
 * passphrase set, and anything else wrong with a key is left to TLS to say, as it always did.
 * The reason never holds the passphrase.
 *
 * Args:
 *   key (Buffer|string): the private key, PEM.
 *   passphrase (string): its passphrase, empty for none.
 *
 * Returns:
 *   string|null: the reason.
 */
export function keyPassphraseProblem(key, passphrase) {
  if (!ENCRYPTED_PEM.test(String(key))) return null;
  if (!passphrase) return 'the private key is encrypted : set its passphrase in HTTPS_KEY_PASSPHRASE';
  try {
    crypto.createPrivateKey({ key, passphrase });
    return null;
  } catch {
    return 'HTTPS_KEY_PASSPHRASE does not open the private key';
  }
}

// index.js calls this once the https server exists. In http mode nothing registers, and
// applySecureContext then reports that it could not apply - which is correct: there is no
// TLS context to replace.
export function registerHttpsServer(httpsServer) {
  server = httpsServer && typeof httpsServer.setSecureContext === 'function' ? httpsServer : null;
  return !!server;
}

export function applySecureContext() {
  if (!server) return false;
  const keyPath = process.env.HTTPS_KEY || DEFAULT_KEY;
  const certPath = process.env.HTTPS_CERT || DEFAULT_CERT;
  let key, cert;
  try {
    key = fs.readFileSync(keyPath);
    cert = fs.readFileSync(certPath);
  } catch (e) {
    // the previous context stays in place : a missing file must not take TLS down
    logger.warning(`Could not read the new key/certificate, keeping the current one: ${e.message}`);
    return false;
  }
  // a wrong or missing passphrase leaves the previous context in place, said in words of our own
  const passphrase = process.env.HTTPS_KEY_PASSPHRASE || undefined;
  const problem = keyPassphraseProblem(key, passphrase);
  if (problem) {
    logger.warning(`Could not apply the new certificate, keeping the current one: ${problem}`);
    return false;
  }
  try {
    server.setSecureContext({ key, cert, passphrase });
    logger.notice(`TLS certificate reloaded from ${certPath}`);
    return true;
  } catch (e) {
    logger.warning(`Could not apply the new certificate, keeping the current one: ${e.message}`);
    return false;
  }
}

export default { registerHttpsServer, applySecureContext, keyPassphraseProblem };
