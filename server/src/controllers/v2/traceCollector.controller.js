"use strict";
// Connections > Tracing : the collectors each job's OpenTelemetry trace is sent to
// (models/traceCollector.model.js), and a test trace to one. The environment's own collector
// (OTEL_EXPORTER_OTLP_ENDPOINT) is listed with them, read only.
import TraceCollector from "../../models/traceCollector.model.js";
import CredentialModel from "../../models/credential.model.v2.js";
import RestResult from "../../models/restResult.model.v2.js";
import Errors from "../../lib/errors.js";
import i18n from "../../lib/i18n.js";
import { isAdminRequest } from "../../lib/adminGrants.js";
import { publicError } from "./publicError.js";
import RepoObjects from "../../lib/repoObjects/index.js";
import { ENVIRONMENT_ID, environmentCollector } from "../../lib/traceCollectors.js";
import { sendTestTrace } from "../../lib/tracing.js";

/**
 * Keeps a user who is not an admin from sending a login only an admin may name to an address of
 * their choosing (as registry.controller.js) : naming it on a collector, or changing the address
 * of a collector that names it.
 *
 * Args:
 *   req (object): the request.
 *   existing (object|null): the collector as it is, null on a create.
 *
 * Raises:
 *   Errors.AccessDeniedError: the credential is an admin's.
 */
async function guardCredential(req, existing) {
  if (isAdminRequest(req)) return;
  const body = req.body || {};
  const chosen = body.credential === undefined ? existing?.credential : body.credential;
  if (!chosen) return;
  const changed = ["credential", "url"].some((f) => body[f] !== undefined && String(body[f] ?? "").trim() !== String(existing?.[f] ?? ""));
  if (existing && !changed) return;
  const guarded = await CredentialModel.firstAdminGuarded([chosen]);
  if (guarded) throw new Errors.AccessDeniedError(i18n.t(req, "resources.credentialNotAllowed", { name: guarded }));
}

/**
 * A collector by its id, the environment's too.
 *
 * Args:
 *   req (object): the request.
 *
 * Returns:
 *   Promise<object>: the collector.
 *
 * Raises:
 *   Errors.NotFoundError: there is none.
 */
async function collectorOf(req) {
  const { id } = req.params;
  const collector = id === ENVIRONMENT_ID ? environmentCollector() : await TraceCollector.findById(id).catch((err) => {
    if (err instanceof Errors.NotFoundError) return null;
    throw err;
  });
  if (!collector) throw new Errors.NotFoundError(i18n.t(req, "resources.traceCollectorNotFound"));
  return collector;
}

/**
 * A collector that can be changed : the environment's is not.
 *
 * Args:
 *   req (object): the request.
 *
 * Returns:
 *   Promise<object>: the collector.
 *
 * Raises:
 *   Errors.NotFoundError: there is none.
 *   Errors.AccessDeniedError: it is the environment's.
 */
async function editable(req) {
  const collector = await collectorOf(req);
  if (collector.environment) throw new Errors.AccessDeniedError(i18n.t(req, "resources.traceCollectorEnvironment"));
  return collector;
}

const find = async (req, res) => {
  try {
    if (req.query.name) return res.json(RestResult.single(await TraceCollector.findByName(req.query.name)));
    const environment = environmentCollector();
    return res.json(RestResult.list([...(environment ? [environment] : []), ...(await TraceCollector.findAll())]));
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
    const id = await RepoObjects.holding("tracing", async () => {
      const created = await TraceCollector.create(req.body);
      // the tracing repository, when there is one : written to it as a new entry (lib/repoObjects)
      await RepoObjects.appCreated("tracing", created);
      return created;
    });
    return res.status(201).json(RestResult.single({ message: i18n.t(req, "success.created", { resource: "Trace collector" }), id }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const findById = async (req, res) => {
  try {
    return res.json(RestResult.single(await collectorOf(req)));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const update = async (req, res) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      throw new Errors.BadRequestError(i18n.t(req, "errors.requiredFields"));
    }
    const before = await editable(req);
    await guardCredential(req, before);
    await RepoObjects.holding([], async () => {
      await TraceCollector.update(req.body, req.params.id);
      // one of the tracing repository : its changed fields written to its entry
      if (before.repository) await RepoObjects.appUpdated("tracing", before, req.params.id);
    }, before);
    return res.json(RestResult.single({ message: i18n.t(req, "success.updated", { resource: "Trace collector" }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

const deleteCollector = async (req, res) => {
  try {
    const before = await editable(req);
    await RepoObjects.holding([], async () => {
      await TraceCollector.delete(req.params.id);
      // one of the tracing repository : its entry goes too, for the repository's Push
      if (before.repository) await RepoObjects.appDeleted("tracing", before);
    }, before);
    return res.json(RestResult.single({ message: i18n.t(req, "success.deleted", { resource: "Trace collector" }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

// Test connection : a test trace to the saved collector, enabled or not
const check = async (req, res) => {
  try {
    const collector = await collectorOf(req);
    try {
      await sendTestTrace(collector);
    } catch (err) {
      throw new Errors.BadRequestError(i18n.t(req, "resources.traceCollectorFailed", { name: collector.name, error: err.message }), { cause: err });
    }
    return res.json(RestResult.single({ message: i18n.t(req, "resources.traceCollectorOk", { name: collector.name }) }));
  } catch (err) {
    Errors.ReturnError(res, publicError(req, err));
  }
};

export default { find, create, findById, update, delete: deleteCollector, check };
