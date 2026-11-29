'use strict';
// The Registries type of the repository-backed objects (lib/repoObjects/engine.js) : the container
// registries the RTE images are pushed to and pulled from (Connections > Registries), the entries
// of the controller_registries: lists of a repository's files, in the config seed's format (an
// item of its registries section) : its name, what it is, its address, its TLS check and the
// credential it logs in with. It names its credential by name, one of type registry : a registry
// whose credential is not there yet waits, and is read again when the credentials are next
// pulled. A registry holds no secret : its login is its credential's (models/registry.model.js).
import Registry from "../../models/registry.model.js";
import { seedType } from "./seedType.js";

export default seedType({
  key: "registries",
  section: "registries",
  model: "registry",
  Model: Registry,
  title: "Registries",
  noun: "registry",
  // none of its own : its login is its credential's
  secrets: [],
  // what it is besides its name : a rename changing its address is another registry
  identity: ["url"],
  references: [{ field: "credential", type: "credentials" }],
  // its TLS check is on unless said : written when off
  // and its Enabled (lib/enabledRecords.js), on unless said
  keepFalse: ["tls_verify", "enabled"],
  // registries.description has no default in the table ; a new one checks its TLS certificate
  defaults: { description: "", tls_verify: true, enabled: true },
});
