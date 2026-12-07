"use strict";
// Connections > Registries : the container registries the EE images are pushed to and pulled
// from (models/registry.model.js), and a test of the login of one against its v2 API. A registry
// holds no secret : its login is its credential's, which no answer here hands out. A registry of
// the registries repository (lib/repoObjects : its controller_registries: entries) is saved the
// same way, its file following each save.
import Registry from "../../models/registry.model.js";
import CredentialModel from "../../models/credential.model.v2.js";
import RestResult from "../../models/restResult.model.v2.js";
import Errors from "../../lib/errors.js";
import i18n from "../../lib/i18n.js";
import logger from "../../lib/logger.js";
import { isAdminRequest } from "../../lib/adminGrants.js";
import { publicError } from "./publicError.js";
import RepoObjects from "../../lib/repoObjects/index.js";

/**
 * Keeps a user who is not an admin from sending a login only an admin may name somewhere else
 * (models/credential.model.v2.js isAdminGuarded : a registry credential is one) : naming it on a
 * registry, or changing the address of a registry that names it, would send it to a server of
 * their choosing on the next Test connection, build or pull. What a registry already names, sent
 * back unchanged, is not checked again ; an admin's write is left as it is.
 *
 * Args:
 *   req (object): the request.
 *   existing (object|null): the registry as it is, null on a create.
 *
 * Returns:
 *   Promise<void>: settles when the write may go on.
 *
 * Raises:
 *   Errors.AccessDeniedError: the credential chosen is an admin's, or the address of a registry
 *     naming one changes.
 */
async function guardCredential(req, existing) {
  if (isAdminRequest(req)) return;
  const body = req.body || {};
  const chosen = body.credential === undefined ? existing?.credential : body.credential;
  if (!chosen) return;
  const credentialChanged = body.credential !== undefined && body.credential !== existing?.credential;
  const urlChanged = body.url !== undefined && String(body.url ?? "").trim() !== String(existing?.url ?? "");
  if (existing && !credentialChanged && !urlChanged) return;
  const guarded = await CredentialModel.firstAdminGuarded([chosen]);
  if (guarded) throw new Errors.AccessDeniedError(i18n.t(req, "resources.credentialNotAllowed", { name: guarded }));
}

/**
 * The registries with how many execution environment definitions name each (used_by_count), as
 * its page's Used by tab lists them. A count that cannot be read (the repositories do not load)
 * leaves them at 0.
 *
 * Args:
 *   list (object[]): the registries.
 *
 * Returns:
 *   Promise<object[]>: copies, each with used_by_count.
 */
async function withUsage(list) {
  let counts = new Map();
  try {
    counts = await Registry.usageCounts();
  } catch (err) {
    logger.debug(`The execution environments are left out of the registries' Used by count: ${err?.message || err}`);
  }
  return list.map((r) => ({ ...r, used_by_count: counts.get(r.name) || 0 }));
}

const find = async (req, res) => {
  try {
    if (req.query.name) {
      return res.json(RestResult.single(await Registry.findByName(req.query.name)));
    }
    return res.json(RestResult.list(await withUsage(await Registry.findAll())));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const create = async (req, res) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      throw new Errors.BadRequestError(i18n.t(req, "errors.requiredFields"));
    }
    await guardCredential(req, null);
    const created = await RepoObjects.holding("registries", async () => {
      const created = await Registry.create(req.body);
      // the registries repository, when there is one : written to it as a new entry (lib/repoObjects)
      await RepoObjects.appCreated("registries", created);
      return created;
    });
    // { message, id }, as the other records answer a create
    return res.status(201).json(RestResult.single({ message: i18n.t(req, "resources.registryAdded"), id: created }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// one registry, with the execution environments that name it (its page's Used by tab)
const findById = async (req, res) => {
  try {
    const registry = await Registry.findById(req.params.id).catch(() => null);
    if (!registry) throw new Errors.NotFoundError(i18n.t(req, "resources.registryNotFound"));
    let usedBy = [];
    try {
      usedBy = await Registry.usedBy(registry.name);
    } catch (err) {
      logger.debug(`The execution environments are left out of registry '${registry.name}': ${err?.message || err}`);
    }
    return res.json(RestResult.single({ ...registry, used_by: usedBy }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const update = async (req, res) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      throw new Errors.BadRequestError(i18n.t(req, "errors.requiredFields"));
    }
    const before = await Registry.findById(req.params.id).catch(() => null);
    if (!before) throw new Errors.NotFoundError(i18n.t(req, "resources.registryNotFound"));
    await guardCredential(req, before);
    await RepoObjects.holding([], async () => {
      await Registry.update(req.body, req.params.id);
      // one of the registries repository : its changed fields written to its entry
      if (before.repository) await RepoObjects.appUpdated("registries", before, req.params.id);
    }, before);
    return res.json(RestResult.single({ message: i18n.t(req, "success.updated", { resource: "Registry" }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const deleteRegistry = async (req, res) => {
  try {
    const before = await Registry.findById(req.params.id).catch(() => null);
    if (!before) throw new Errors.NotFoundError(i18n.t(req, "resources.registryNotFound"));
    await RepoObjects.holding([], async () => {
      // refused while an execution environment names it (Registry.delete)
      const deleted = await Registry.delete(req.params.id);
      if (!deleted) throw new Errors.NotFoundError(i18n.t(req, "resources.registryNotFound"));
      // one of the registries repository : its entry goes too, for the repository's Push
      if (before.repository) await RepoObjects.appDeleted("registries", before);
    }, before);
    return res.json(RestResult.single({ message: i18n.t(req, "success.deleted", { resource: "Registry" }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// Test connection : its v2 API with its credential's login (none : anonymously)
const check = async (req, res) => {
  try {
    const registry = await Registry.findById(req.params.id).catch(() => null);
    if (!registry) throw new Errors.NotFoundError(i18n.t(req, "resources.registryNotFound"));
    await Registry.check(registry.name);
    return res.json(RestResult.single({ message: i18n.t(req, "success.connectionOk", { resource: registry.name }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

export default { find, create, findById, update, delete: deleteRegistry, check };
