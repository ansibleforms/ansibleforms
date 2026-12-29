'use strict';
// The Links type of the repository-backed objects : Settings > Appearance > Links under the links:
// key of a repository's file - the header's own links (header_links : label, url, icon, newTab, id, parent each) and
// whether Observability's and the Designer's show (show_observability, show_designer). One of the appearance types
// (lib/repoObjects/appearanceType.js), one key per page, as the defaults (defaults:).
import { linksSection } from "../seed-schema.js";
import { appearanceType } from "./appearanceType.js";

export default appearanceType({
  key: "links",
  section: linksSection,
  title: "Links",
  noun: "links",
  rowFields: ["header_links"],
  envFields: ["show_observability", "show_designer"],
  // a link hidden is what a file says : shown is the default
  keepFalse: ["show_observability", "show_designer"],
});
