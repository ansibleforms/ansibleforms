'use strict';
/******************************************************************/
/*                                                                */
/*  The builds of the EE images : each one a job (job_type       */
/*  build), so its live log, its abort, its history and its       */
/*  retention are a job's. A build is handed to a builder that is */
/*  connected and approved (runners of type builder,              */
/*  runners/rteHub.js), the least busy one ; what it builds is    */
/*  in the job's extravars (__build__ : the definition, its       */
/*  Dockerfile and files, the reference it is pushed to, the      */
/*  registry and the signing credential by name - resolved and   */
/*  sealed for the builder when it is handed over, never stored). */
/*                                                                */
/******************************************************************/
import mysql from "../models/db.model.js";
import Job from "../models/job.model.js";
import Runner from "../models/runner.model.js";
import Credential from "../models/credential.model.v2.js";
import Registry from "../models/registry.model.js";
import Errors from "./errors.js";
import logger from "./logger.js";
import { appVersion } from "./version.js";
import { getImage, listImages } from "./eeImages.js";
import { buildContextOf, imageRefOf, imageTagOf } from "./eeDockerfile.js";
import { kick, socketState } from "../runners/rteHub.js";
import { noteQueued } from "../runners/common.js";
import { assertEnabled } from "./enabledRecords.js";

// the job type of a build
export const BUILD_JOB_TYPE = "build";

/**
 * The builders, each with whether it can take a build now : approved, turned on, its socket
 * alive, and how many it builds.
 *
 * Returns:
 *   Promise<object[]>: { runner, online, running }.
 */
export async function builders() {
  const rows = (await Runner.findAll()).filter((r) => r.type === "builder");
  return Promise.all(
    rows.map(async (runner) => {
      const st = await socketState(runner.name).catch(() => null);
      const online = !!(st?.alive && st.rte_id) && !Number(runner.pending) && !!Number(runner.enabled ?? 1);
      return { runner, online, running: Number(st?.info?.capacity?.running || 0) };
    }),
  );
}

/**
 * The builder a build goes to : the least busy one online.
 *
 * Returns:
 *   Promise<object>: its runner.
 *
 * Raises:
 *   ConflictError: no builder is online.
 */
export async function pickBuilder() {
  const online = (await builders()).filter((b) => b.online).sort((a, b) => a.running - b.running);
  if (!online.length) throw new Errors.ConflictError("No builder is online: start one and approve it under Connections > Builders");
  return online[0].runner;
}

/**
 * Starts a build of an image : a job handed to a builder.
 *
 * Args:
 *   name (string): the image.
 *   user (object): who builds it ({ username, type }).
 *
 * Returns:
 *   Promise<object>: { jobId, ref, builder }.
 *
 * Raises:
 *   NotFoundError: no such image.
 *   BadRequestError: the image is not valid, or names no registry (or one that is not there), or
 *     its signing credential is no signing key.
 *   ConflictError: no builder is online.
 */
export async function startBuild(name, user) {
  const found = await getImage(name);
  if (found.error) throw new Errors.BadRequestError(`Execution environment '${name}' cannot be built: ${found.error}`);
  const image = found.image;
  // the registry it is pushed to, by its name (Connections > Registries) : its address here, its
  // login resolved when the build is handed to the builder (runners/rteHub.js buildSecrets)
  const registryName = image.registry?.name;
  if (!registryName) throw new Errors.BadRequestError(`Execution environment '${name}' names no registry to push to`);
  const registry = await Registry.findByName(registryName).catch(() => null);
  if (!registry) throw new Errors.BadRequestError(`Execution environment '${name}' names the registry '${registryName}', which is not there: add it under Connections > Registries`);
  // one turned off is built to by nothing : the build is refused, saying so
  assertEnabled("registry", registry);
  const signingName = image.sign?.credential || null;
  if (signingName) {
    const signing = await Credential.findByName(signingName).catch(() => null);
    if (!signing || signing.credential_type !== "signing_key") throw new Errors.BadRequestError(`'${signingName}' is no signing key credential`);
  }
  const builder = await pickBuilder();
  const ref = imageRefOf(image, registry.url, appVersion);
  const build = { image, files: buildContextOf(image, appVersion), ref, tag: imageTagOf(image, appVersion), arch: image.arch || "all", appVersion, registry: registryName, signing: signingName, sbom: !!image.sbom };
  const jobId = await Job.create({
    // its name in the jobs list and on its page : what it is and which image
    form: `RTE build: ${name}`,
    target: name,
    user: user?.username || "AnsibleForms",
    user_type: user?.type || "local",
    status: "running",
    job_type: BUILD_JOB_TYPE,
    runner: builder.name,
    runner_kind: "builder",
    extravars: JSON.stringify({ __build__: build }),
    credentials: "{}",
    notifications: "{}",
  });
  await Job.printJobOutput(`ok: [Building execution environment ${name} as ${ref} on builder ${builder.name}]`, "stdout", jobId, 1);
  logger.notice(`Execution environment '${name}': build ${jobId} handed to builder '${builder.name}' (${ref})`);
  await noteQueued(jobId);
  kick(jobId, builder);
  return { jobId, ref, builder: builder.name };
}

/**
 * The newest successful build of each image ever built : what its jobs run in (lib/jobImages.js),
 * so the retention never removes these jobs (Job.removeOlderThan). An image that is not there now
 * counts too : a repository being cloned again has none for a moment.
 *
 * Returns:
 *   Promise<number[]>: their job ids.
 */
export async function lastGoodBuildIds() {
  const rows = await mysql.do("SELECT MAX(id) AS id FROM AnsibleForms.`jobs` WHERE job_type = ? AND status = 'success' GROUP BY target", [BUILD_JOB_TYPE]);
  return (rows || []).map((r) => r.id);
}

/**
 * Refuses the delete of a build job an execution environment still needs : its newest successful
 * build, while the environment is there. An earlier one, or a failed one, may go.
 *
 * Args:
 *   job (object): the job to delete ({ id, job_type, status, target }).
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   ConflictError: the job built the image the environment's jobs run in.
 */
export async function assertBuildNotNeeded(job) {
  if (job?.job_type !== BUILD_JOB_TYPE || job.status !== "success") return;
  if (!(await lastGoodBuildIds()).includes(job.id)) return;
  if (!(await listImages()).some((i) => i.name === job.target)) return;
  throw new Errors.ConflictError(`Job ${job.id} is the last good build of execution environment '${job.target}': build it again first`);
}

/**
 * The builds, newest first : each job's image, status, reference and result. The newest
 * successful build of each image is always among them, however many builds came after it.
 *
 * Args:
 *   limit (number): how many of the newest ; the last good builds older than those come after.
 *
 * Returns:
 *   Promise<object[]>: { id, image, status, user, start, end, builder, ref, appVersion, digest,
 *     signed, sbom, definition }.
 */
export async function listBuilds(limit = 200) {
  const count = Number(limit) || 200;
  const select = "SELECT id, target, status, user, start, end, runner, extravars, awx_artifacts FROM AnsibleForms.`jobs` WHERE ";
  const rows = (await mysql.do(`${select}job_type = ? ORDER BY id DESC LIMIT ?`, [BUILD_JOB_TYPE, count])) || [];
  // the last good builds older than these : an image built long ago is still one a job runs in
  if (rows.length >= count) {
    const listed = new Set(rows.map((r) => r.id));
    const older = (await lastGoodBuildIds()).filter((id) => !listed.has(id));
    if (older.length) rows.push(...((await mysql.do(`${select}id IN (?) ORDER BY id DESC`, [older])) || []));
  }
  const parse = (v) => {
    try {
      return typeof v === "string" ? JSON.parse(v) : v || {};
    } catch {
      return {};
    }
  };
  return rows.map((r) => {
    const build = parse(r.extravars).__build__ || {};
    const result = parse(r.awx_artifacts);
    return {
      id: r.id,
      image: r.target,
      status: r.status,
      user: r.user,
      start: r.start,
      end: r.end,
      builder: r.runner,
      ref: build.ref || "",
      appVersion: build.appVersion || "",
      tag: build.tag || "",
      digest: result.digest || "",
      signed: !!result.signed,
      sbom: !!result.sbom,
      // the definition it was built from, as it was then (to tell a definition changed since)
      definition: build.image || null,
      // the registry it was pushed to, by name : the one a job pulls it from, with its login
      registry: build.registry || "",
    };
  });
}

export default { startBuild, listBuilds, lastGoodBuildIds, assertBuildNotNeeded, builders, pickBuilder, BUILD_JOB_TYPE };
