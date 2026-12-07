import Errors from '../../lib/errors.js';
import Audit from '../../models/audit.model.js';
import BackupModel from '../../models/backup.model.js';
import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import logger from '../../lib/logger.js';
import multer from 'multer';
import path from 'path';

/**
 * Receives an imported backup's archive (multipart, field 'file', and an optional
 * 'description') into the import's working folder, within BackupModel.importLimits.
 *
 * Args:
 *   req (object): The request.
 *   res (object): The response.
 *   work (string): The working folder (BackupModel.prepareImport).
 *
 * Returns:
 *   Promise<object>: The uploaded file, as multer describes it.
 *
 * Raises:
 *   Errors.PayloadTooLargeError: An archive over maxArchiveBytes.
 *   Errors.BadRequestError: No file, or a malformed upload.
 */
// the uploaded archive's name in the working folder : the server's own, so the path it is read
// from is built here, never taken from the upload (multer's file.path)
const UPLOAD_NAME = 'upload.tar.gz';

function receiveImport(req, res, work) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, work),
      // a fixed name : the client's own name is never a path here
      filename: (_req, _file, cb) => cb(null, UPLOAD_NAME),
    }),
    limits: { fileSize: BackupModel.importLimits.maxArchiveBytes, files: 1, fields: 4, fieldSize: 64 * 1024 },
  }).single('file');
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => {
      if (err?.code === 'LIMIT_FILE_SIZE') {
        return reject(new Errors.PayloadTooLargeError(`The backup archive is larger than ${Math.round(BackupModel.importLimits.maxArchiveBytes / 1024 ** 3)} GiB`));
      }
      if (err) return reject(new Errors.BadRequestError(`The upload failed: ${err.message || err}`));
      if (!req.file) return reject(new Errors.BadRequestError('No file was included in the request'));
      resolve(req.file);
    });
  });
}


const backupController = {
  async backup(req, res) {
    try {
      const desc = req.body?.description;
      const result = await BackupModel.doBackup(desc);
      res.json(RestResult.single({ message: i18n.t(req, 'resources.backupCreated'), ...result }));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // A backup imported from a .tar.gz its download gave (on this host or another) : unpacked
  // safely and checked in BackupModel.importBackup, kept as a new backup folder. The working
  // folder (the upload, what was unpacked of it) goes whatever the outcome.
  async importBackup(req, res) {
    let work = null;
    try {
      work = await BackupModel.prepareImport();
      const file = await receiveImport(req, res, work);
      const result = await BackupModel.importBackup(work, path.join(work, UPLOAD_NAME), req.body?.description);
      // a backup brought in from outside can replace the whole database once restored : who
      // brought it is kept
      Audit.log({
        user: req.user?.user, ip: req.ip,
        action: 'backup.import',
        targetType: 'backup', target: result.folder,
        detail: { source: result.source, size: file.size },
      });
      // the working folder goes before the answer, so a reload of the list never meets it
      await BackupModel.discardImport(work);
      res.json(RestResult.single({ message: i18n.t(req, 'resources.backupImported'), ...result }));
    } catch (err) {
      if (!(err instanceof Errors.ApiError)) logger.error(`Importing a backup failed: ${err.message || err}`);
      await BackupModel.discardImport(work);
      Errors.ReturnError(res, err);
    }
  },
  async restore(req, res) {
    try {
      const folder = req.params.folder;
      const backupFirst = req.query.backupFirst === 'true' || req.query.backupFirst === true;
      const result = await BackupModel.restore(folder, backupFirst);
      // a restore replaces the entire database : the most consequential single action
      // in the product, so it gets a semantic entry naming the snapshot used
      Audit.log({ user: req.user?.user, ip: req.ip, action: 'backup.restore', targetType: 'backup', target: folder, detail: { backupFirst } });
      res.json(RestResult.single(result));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // The environment file is captured by every backup but NOT restored with it, because
  // DB_HOST, the paths and the TLS locations in it describe the machine the backup came from.
  // This is the explicit opt-in counterpart - without it the file could be backed up and
  // never put back through the product at all.
  async restoreEnv(req, res) {
    try {
      const folder = req.params.folder;
      const result = await BackupModel.restoreManagedEnv(folder);
      Audit.log({
        user: req.user?.user, ip: req.ip,
        action: 'backup.restoreEnv',
        outcome: result.restored ? 'success' : 'failure',
        targetType: 'backup', target: folder,
        // never the values : this file holds VAULT_TOKEN and DB_PASSWORD
        detail: { restored: result.restored, reason: result.reason || null },
      });
      res.json(RestResult.single(result));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async listBackups(req, res) {
    try {
      const records = await BackupModel.listBackups();
      res.json(RestResult.list(records));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async deleteBackup(req, res) {
    try {
      const folder = req.params.folder;
      const result = await BackupModel.deleteBackup(folder);
      res.json(RestResult.single(result));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async getBackupByFolder(req, res) {
    try {
      const folder = req.params.folder;
      const record = await BackupModel.getBackupByFolder(folder);
      res.json(RestResult.single(record));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // The backup folder as a .tar.gz, streamed (BackupModel.archiveBackup) : to keep a copy off the
  // host, or to restore it on another one. The folder name is checked (and the folder looked
  // up) BEFORE anything is sent, so a bad or unknown one is still an ordinary JSON error.
  async download(req, res) {
    try {
      const folder = req.params.folder;
      const { stream, fileName } = await BackupModel.archiveBackup(folder);
      // a download carries the whole database out of the host (its stored credentials
      // encrypted, the environment file's other credentials as they are) : who took it is kept
      Audit.log({ user: req.user?.user, ip: req.ip, action: 'backup.download', targetType: 'backup', target: folder });
      res.set('Content-Type', 'application/gzip');
      res.set('Content-Disposition', `attachment; filename="${fileName}"`);
      // a failure midway (a file that cannot be read) : the status line is sent already, so
      // the connection is cut and the browser sees a failed download rather than a short archive
      stream.on('error', (err) => {
        logger.error(`Downloading backup '${folder}' failed: ${err.message || err}`);
        res.destroy(err);
      });
      stream.pipe(res);
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async reset(req, res) {
    // TODO: Implement reset logic
    res.json(RestResult.single({ message: 'Database reset (stub)' }));
  }
};

export default backupController;
