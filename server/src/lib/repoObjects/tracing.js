'use strict';
// The Tracing type of the repository-backed objects (lib/repoObjects/engine.js) : the trace
// collectors of the controller_tracing: lists of a repository's files, in the config seed's format
// (an item of its tracing section). A collector names the credential of its token by name : one
// whose credential is not there yet waits, and is read again when the credentials are next pulled.
import TraceCollector from "../../models/traceCollector.model.js";
import { seedType } from "./seedType.js";

export default seedType({
  key: "tracing",
  section: "tracing",
  model: "tracecollector",
  Model: TraceCollector,
  title: "Trace collectors",
  noun: "trace collector",
  // none of its own : its token is its credential's
  secrets: [],
  // what it is besides its name : a rename changing its address is another collector
  identity: ["url"],
  references: [{ field: "credential", type: "credentials" }],
  // turned off is what a file says : on is the default
  keepFalse: ["enabled"],
  // trace_collectors.description has no default in the table
  defaults: { description: "" },
});
