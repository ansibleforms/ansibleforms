'use strict';
// The Designer's EE images (lib/eeImages.js) : reading is open to every designer user, a change
// (save, new, delete, push) only to the one holding the designer lock, as a change of the forms.
// The Dockerfile preview builds nothing : it shows what a builder would be handed.
import RestResult from '../../models/restResult.model.v2.js';
import Lock from '../../models/lock.model.js';
import Errors from '../../lib/errors.js';
import i18n from '../../lib/i18n.js';
import { appVersion } from '../../lib/version.js';
import RteImages from '../../lib/eeImages.js';
import { readKeyedFile, writeKeyedFile } from '../../lib/keyedFiles.js';
import { baseImageOf, buildContextOf, imageRefOf, versionsOf } from '../../lib/eeDockerfile.js';
import RteBuilds from '../../lib/eeBuilds.js';
import { allowedImages, runsJobImages } from '../../lib/jobImages.js';
import Runner from '../../models/runner.model.js';
import { socketState } from '../../runners/rteHub.js';

/**
 * Answers 423 (and returns false) unless the caller holds the designer lock.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response.
 *
 * Returns:
 *   boolean: true when the caller may change the images.
 */
async function holdsLock(req, res) {
  const lock = await Lock.status(req.user.user);
  if (lock.match) return true;
  res
    .status(423)
    .json(
      RestResult.error(
        i18n.t(req, 'config.designerLocked'),
        lock.free ? 'Start the designer first' : i18n.t(req, 'config.designerLockedBy', { username: lock.lock.username }),
      ),
    );
  return false;
}

/**
 * What a definition builds : its Dockerfile, the files it copies, and where it is pushed to (the
 * registry's address left out : it is the Registry's it names, read at the build).
 *
 * Args:
 *   image (object): the definition (normalized).
 *
 * Returns:
 *   object: { dockerfile, files, ref }.
 */
function previewOf(image) {
  const files = buildContextOf(image, appVersion);
  const { Dockerfile: dockerfile, ...rest } = files;
  return { dockerfile, files: rest, ref: imageRefOf(image, '', appVersion) };
}

const eeImageController = {
  async list(req, res) {
    try {
      // each with whether it needs a build : changed since its last good build, or never built
      const [list, builds] = await Promise.all([RteImages.listImages(), RteBuilds.listBuilds().catch(() => [])]);
      res.json(RestResult.list(list.map((f) => ({ ...f, needsBuild: RteImages.needsBuild(f, builds, appVersion) }))));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // the pythons and the ansible-core releases, and which run together (the editor's dropdowns), and
  // the image every one is built on
  async versions(req, res) {
    res.json(RestResult.single({ ...versionsOf(), baseImage: baseImageOf(appVersion) }));
  },
  async repositories(req, res) {
    try {
      res.json(RestResult.list(await RteImages.rteRepositories()));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async get(req, res) {
    try {
      const found = await RteImages.getImage(req.params.name);
      res.json(RestResult.single({ ...found, ...(found.error ? {} : previewOf(found.image)) }));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // its earlier versions (the designer's Restore) : the git history of the file holding it
  async history(req, res) {
    try {
      res.json(RestResult.single(await RteImages.imageVersions(req.params.name)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async historyVersion(req, res) {
    try {
      res.json(RestResult.single(await RteImages.imageVersion(req.params.name, req.query.id)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // a definition not saved yet (the editor's) : its Dockerfile, or why it is not valid
  async preview(req, res) {
    try {
      res.json(RestResult.single(previewOf(RteImages.normalizeImage(req.body?.image))));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // a file of the execution environments as it is on disk, whole (the designer's YAML tab of a file :
  // runner_execution_environments:, every image, its comments), with the hash its save sends back (lib/keyedFiles.js)
  async file(req, res) {
    try {
      res.json(RestResult.single(await readKeyedFile({ usage: 'rte', repository: req.query.repository, file: req.query.file })));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // the file written whole as the designer's YAML tab has it, once checked : body { text, hash }
  async saveFile(req, res) {
    try {
      if (!(await holdsLock(req, res))) return;
      const where = { usage: 'rte', repository: req.query.repository, file: req.query.file };
      res.json(RestResult.single(await writeKeyedFile(where, req.body?.text, req.body?.hash, req.user?.user?.username)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async create(req, res) {
    try {
      if (!(await holdsLock(req, res))) return;
      res.json(RestResult.single(await RteImages.saveImage(req.body?.image, { repository: req.body?.repository, folder: req.body?.folder, user: req.user?.user?.username })));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async update(req, res) {
    try {
      if (!(await holdsLock(req, res))) return;
      res.json(RestResult.single(await RteImages.saveImage(req.body?.image, { original: req.params.name, user: req.user?.user?.username })));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async remove(req, res) {
    try {
      if (!(await holdsLock(req, res))) return;
      res.json(RestResult.single(await RteImages.removeImage(req.params.name, req.user?.user?.username)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // a build of an image : a job handed to a builder (lib/eeBuilds.js)
  async build(req, res) {
    try {
      res.json(RestResult.single(await RteBuilds.startBuild(req.params.name, req.user?.user)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async builds(req, res) {
    try {
      res.json(RestResult.list(await RteBuilds.listBuilds(req.query.limit)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  // the builders, with whether each can take a build now
  // the images a form may run its jobs in (its executionEnvironment), by name, and for each
  // runner of type rte whether it runs a job in the image the job names (its RTE said so in its
  // hello) ; unknown while it is not connected
  async jobImages(req, res) {
    try {
      const images = (await allowedImages()).map((i) => ({ name: i.name, label: i.label, published: i.published }));
      const rows = (await Runner.findAll()).filter((r) => r.type === 'rte');
      const runners = await Promise.all(
        rows.map(async (r) => {
          const st = await socketState(r.name).catch(() => null);
          const known = !!(st?.alive && st.info);
          return { name: r.name, default: !!r.is_default, jobImage: known ? runsJobImages(st.info) : null };
        }),
      );
      res.json(RestResult.single({ images, runners }));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async builders(req, res) {
    try {
      const list = await RteBuilds.builders();
      res.json(RestResult.list(list.map((b) => ({ id: b.runner.id, name: b.runner.name, description: b.runner.description, enabled: b.runner.enabled, pending: b.runner.pending, pending_info: b.runner.pending_info, online: b.online, running: b.running }))));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
  async push(req, res) {
    try {
      if (!(await holdsLock(req, res))) return;
      res.json(RestResult.single(await RteImages.pushImages(req.user?.user?.username)));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },
};

export default eeImageController;
