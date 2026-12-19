'use strict';
// The Delegations type of the repository-backed objects (lib/repoObjects/engine.js) : the approval
// delegations (models/approvalDelegation.model.js), the entries of the
// controller_approval_delegations: lists of a repository's files, in the config seed's format (an
// item of its approval_delegations section) : whose approvals are delegated (user), to a user, a
// group or a role (delegate_type, user when left out) and which (delegate_to), from the first day
// to the last (start, end), and why (comment).
//
// A delegation has no name : it is found by its user and its first day (nameOf, "ldap/maria from
// 2026-12-24"), so a first day changed in its file is another delegation, the one before gone.
import mysql from "../../models/db.model.js";
import ApprovalDelegation, { TABLE, nameOf, canonical } from "../../models/approvalDelegation.model.js";
import { approvalDelegationItem } from "../seed-schema.js";
import { seedType, FROM_REPO } from "./seedType.js";
import { linkStore } from "./engine.js";

// what a repository writes : kept as the app keeps them, its own checks but the role option (a
// delegation of a user whose roles do not allow it is kept, and votes for nobody)
const DelegationModel = {
  create: (d) => ApprovalDelegation.create(d, FROM_REPO),
  update: (d, id) => ApprovalDelegation.update(d, id, FROM_REPO),
  delete: (id) => ApprovalDelegation.delete(id),
};

const links = linkStore(TABLE);

const base = seedType({
  key: "delegations",
  section: approvalDelegationItem,
  model: "approval_delegation",
  table: TABLE,
  Model: DelegationModel,
  read: { all: () => ApprovalDelegation.findAll(), byId: (id) => ApprovalDelegation.findById(id) },
  title: "Approval delegations",
  noun: "approval delegation",
  secrets: [],
  // found by its user and its first day
  nameField: (get) => nameOf({ user: get("user"), start: get("start") }),
  // its users as delegations name them, its days as YYYY-MM-DD, the file's and the app's alike
  canonical,
  defaults: { comment: "", delegate_type: "user" },
});

export default {
  ...base,
  store: {
    ...base.store,
    ...links,
    // the names a file may name : every delegation, by its user and first day
    names: async () => ((await mysql.do(`SELECT \`user\`, DATE_FORMAT(\`start\`, '%Y-%m-%d') AS \`start\` FROM ${TABLE}`)) || []).map(nameOf),
  },
};
