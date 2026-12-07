'use strict';
/******************************************************************/
/*                                                                */
/*  The images a job may run in : a form names one by its name    */
/*  (executionEnvironment:), never by a reference, and only from  */
/*  this list. It holds the published rte-full and rte-core of    */
/*  this release's major, and every execution environment of the    */
/*  Designer that has a successful build, its image as that build */
/*  pushed it (with the registry it is pulled from). One          */
/*  never built is not listed : there is no image to run yet.     */
/*                                                                */
/*  A runner of the AnsibleForms runner written in Go says it can */
/*  run a job in an image of the job's own (the jobImage          */
/*  capability of its hello) ; the RTE in Node.js runs every job  */
/*  in its own image and never says it.                           */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";
import { appVersion } from "./version.js";
import { listImages } from "./rteImages.js";
import { listBuilds } from "./rteBuilds.js";

// the capability a runner's hello names when it runs a job in the image the job names
export const JOB_IMAGE_CAPABILITY = "jobImage";

// the published images, by kind
export const PUBLISHED_KINDS = ["full", "core"];

/**
 * The images a job may run in.
 *
 * Returns:
 *   Promise<object[]>: { name, image (the full reference), label, published, registry (the
 *   registry of Connections > Registries it is pulled from, by name ; '' for none) }, the
 *   published first.
 */
export async function allowedImages() {
  const major = String(appVersion || "").split(".")[0] || "7";
  const records = PUBLISHED_KINDS.map((kind) => ({
    name: `rte-${kind}`,
    image: `ghcr.io/ansibleforms/ansibleforms-rte-${kind}:${major}`,
    label: `rte-${kind}`,
    published: true,
    registry: "",
  }));
  const [defined, builds] = await Promise.all([listImages().catch(() => []), listBuilds().catch(() => [])]);
  const names = new Set(defined.filter((d) => !d.error).map((d) => d.name));
  // the newest successful build of each : the builds come newest first
  const seen = new Set();
  for (const b of builds) {
    if (b.status !== "success" || !b.ref || !names.has(b.image) || seen.has(b.image)) continue;
    seen.add(b.image);
    records.push({ name: b.image, image: b.ref, label: `${b.image} (${b.ref})`, published: false, registry: b.registry || "" });
  }
  return records;
}

/**
 * The image a job names, by its name.
 *
 * Args:
 *   name (string): its name (a form's executionEnvironment).
 *
 * Returns:
 *   Promise<object>: as allowedImages gives it.
 *
 * Raises:
 *   BadRequestError: no image of that name may be run.
 */
export async function resolveJobImage(name) {
  const wanted = String(name ?? "").trim();
  const found = (await allowedImages()).find((i) => i.name === wanted);
  if (!found) {
    throw new Errors.BadRequestError(`The execution environment '${wanted}' is not an image a job may run in: rte-full, rte-core or an execution environment of the Designer with a successful build`);
  }
  return found;
}

/**
 * Whether a runner's RTE runs a job in the image the job names (its hello's capabilities).
 *
 * Args:
 *   hello (object): the hello of its RTE (null : none connected).
 *
 * Returns:
 *   boolean
 */
export function runsJobImages(hello) {
  return Array.isArray(hello?.capabilities) && hello.capabilities.includes(JOB_IMAGE_CAPABILITY);
}

export default { allowedImages, resolveJobImage, runsJobImages, JOB_IMAGE_CAPABILITY };
