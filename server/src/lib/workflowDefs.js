// A workflow of the designer's Workflows section, as the RTE engine runs it : the AWX export
// syntax (its workflows under controller_workflows - the designer's default for a new file - or
// workflow_job_templates as `awx export` writes them, its nodes under related.workflow_nodes) or the awx.awx
// collection's (workflow_nodes at the top of a workflow), read into one shape ; what AWX would
// refuse in it ; and AWX's scheduling rules - which nodes start, which will never run, and
// whether the workflow failed. Pure : models/workflowRun.js reads the files and runs the jobs.
//
// A node may also have conditional links (condition_nodes), Ascender's : taken on the parent's
// outcome (their trigger) and only when an artifact the parent passes on (set_stats) matches a
// value, read and compared exactly as Ascender does (matches).
import { isDeepStrictEqual } from "util";
import YAML from "yaml";

// what a node runs : a playbook of the designer (a job template), another workflow, an approval,
// a repository pulled (AWX's project update)
export const NODE_TYPES = ["job_template", "workflow_job_template", "workflow_approval_template", "project"];

// a node's links, by what makes them fire : its success, its failure, either
export const LINK_KINDS = ["success", "failure", "always"];

// every kind of link : the three above, and a conditional one (condition_nodes, Ascender's)
export const LINK_TYPES = [...LINK_KINDS, "condition"];

// what a conditional link compares the parent's artifact with : equal, or not equal (Ascender's)
export const CONDITION_OPERATORS = ["eq", "ne"];

// a node's statuses, as AWX names them (the jobs page colours them) ; finished ones are final.
// skipped is AnsibleForms' own : a node whose condition (if_extra_var) was not met - it counts
// as a success for what comes after it, as a skipped multistep step does
export const FINISHED = ["successful", "failed", "canceled", "skipped"];

// the top keys a workflow file lists its workflows under : controller_workflows (what the
// designer writes a new file with), or workflow_job_templates (AWX's export, the files of
// before) ; a file gives one of them, never both
export const WORKFLOWS_KEYS = ["controller_workflows", "workflow_job_templates"];

// an identifier : what AWX's export writes (a uuid) or a name a person types
const IDENTIFIER = /^[A-Za-z0-9_.:-]+$/;

/**
 * A name given either way AWX writes it : a string (the collection's) or a map with a name
 * (the export's : inventory: { name: production }).
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   string: the name, '' when none.
 */
function nameOf(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return String(value.name ?? "");
  return value === null || value === undefined ? "" : String(value);
}

/**
 * Extra vars given either way AWX writes them : a map, or YAML / JSON text (the export's).
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   object: the variables ({} when none).
 *
 * Raises:
 *   Error: text that is not a map.
 */
export function varsOf(value) {
  if (value === null || value === undefined || value === "") return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    const parsed = YAML.parse(value);
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  }
  throw new Error("extra vars are not a map");
}

/**
 * A node's credentials : the export's related.credentials, or the collection's credentials ;
 * each with what kind it is when the export says (its credential_type, Vault for a vault one).
 *
 * Args:
 *   node (object): the node.
 *
 * Returns:
 *   object[]: { name, kind (the credential type's name or kind, lower case, '' unknown) }.
 */
function credentialsOf(node) {
  const list = Array.isArray(node?.related?.credentials) ? node.related.credentials : Array.isArray(node?.credentials) ? node.credentials : [];
  return list
    .map((c) => {
      const type = c && typeof c === "object" ? c.credential_type : null;
      const kind = type && typeof type === "object" ? type.kind || type.name || "" : type || "";
      return { name: nameOf(c), kind: String(kind).toLowerCase() };
    })
    .filter((c) => c.name);
}

/**
 * A node's links of one kind, each the identifier it leads to.
 *
 * Args:
 *   node (object): the node.
 *   kind (string): 'success', 'failure' or 'always'.
 *
 * Returns:
 *   string[]: the identifiers.
 */
function linksOf(node, kind) {
  const list = node?.related?.[`${kind}_nodes`] ?? node?.[`${kind}_nodes`];
  if (!Array.isArray(list)) return [];
  return list.map((i) => (i && typeof i === "object" ? String(i.identifier ?? "") : String(i ?? ""))).filter(Boolean);
}

/**
 * An expected value as the text Ascender keeps it : a string as is, a number or a boolean as
 * written, a list or a map as JSON ; nothing is ''.
 *
 * Args:
 *   value (any): the value, as the YAML gives it.
 *
 * Returns:
 *   string: the text.
 */
function expectedText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * A node's conditional links (Ascender's condition_nodes) : related.condition_nodes, or
 * condition_nodes at the top of the node, each the child and its condition. A trigger or an
 * operator left out takes its default (success, eq) ; one that is given is kept as written, so
 * workflowErrors can say it is unknown.
 *
 * Args:
 *   node (object): the node.
 *
 * Returns:
 *   object[]: [{ to (the child's identifier), trigger, key (the artifact's), operator, value (the
 *     expected value, as text) }].
 */
function conditionLinksOf(node) {
  const list = node?.related?.condition_nodes ?? node?.condition_nodes;
  if (!Array.isArray(list)) return [];
  // a value given, as text ; left out, the default
  const given = (v, fallback) => (v === undefined || v === null || v === "" ? fallback : String(v));
  return list
    .filter((i) => i && typeof i === "object" && !Array.isArray(i) && given(i.identifier, ""))
    .map((i) => ({
      to: String(i.identifier),
      trigger: given(i.trigger, "success"),
      key: given(i.artifact_key, ""),
      operator: given(i.operator, "eq"),
      value: expectedText(i.expected_value),
    }));
}

/**
 * The top key a workflow file's data lists its workflows under (WORKFLOWS_KEYS).
 *
 * Args:
 *   data (any): the file, parsed.
 *
 * Returns:
 *   string|null: controller_workflows or workflow_job_templates ; null when it gives neither (no
 *     workflow file).
 *
 * Raises:
 *   Error: it gives both, the message naming them.
 */
export function workflowsKeyOf(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const given = WORKFLOWS_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(data, k));
  if (given.length > 1) throw new Error(`it gives both ${given.join(": and ")}:, a workflow file gives one of them`);
  return given[0] ?? null;
}

/**
 * Whether a text may be a workflow file, without parsing it : it names one of WORKFLOWS_KEYS.
 *
 * Args:
 *   text (string): the file's text.
 *
 * Returns:
 *   boolean: true when it names one.
 */
export function mentionsWorkflowsKey(text) {
  return WORKFLOWS_KEYS.some((k) => String(text ?? "").includes(k));
}

/**
 * The workflows of a workflow file, in one shape.
 *
 * Args:
 *   text (string): the file, in YAML.
 *
 * Returns:
 *   object[]: { name, description, extra_vars, nodes : [{ identifier, type, name, description,
 *     timeout, required_approvals and on_timeout (an approval's, Ascender's ; 0 and '' when it
 *     does not say), converge, success, failure, always, conditions (conditionLinksOf : [{ to,
 *     trigger, key, operator, value }]), extra_data, inventory, credentials, limit,
 *     job_tags, skip_tags, verbosity, diff_mode, job_type, runner, playbook_repository,
 *     if_extra_var, extra_vars_key }] }. The last four are AnsibleForms' own (AWX ignores them) : the runner a
 *     job template node runs a template or job on (none : a designer playbook on the RTE), the
 *     extravar that must be true for the node to run, the extravar whose value is all the node
 *     gets.
 *
 * Raises:
 *   Error: the text is not YAML, or it gives both workflows keys (workflowsKeyOf).
 */
export function workflowsOf(text) {
  const data = YAML.parse(text || "");
  // its workflows under whichever key it gives : controller_workflows or workflow_job_templates
  const key = workflowsKeyOf(data);
  const list = key && Array.isArray(data[key]) ? data[key] : [];
  return list
    .filter((wf) => wf && typeof wf === "object")
    .map((wf) => {
      const raw = Array.isArray(wf.related?.workflow_nodes) ? wf.related.workflow_nodes : Array.isArray(wf.workflow_nodes) ? wf.workflow_nodes : [];
      const nodes = raw
        .filter((n) => n && typeof n === "object")
        .map((n) => {
          const ujt = n.unified_job_template && typeof n.unified_job_template === "object" ? n.unified_job_template : {};
          return {
            identifier: String(n.identifier ?? ""),
            type: String(ujt.type ?? ""),
            name: String(ujt.name ?? ""),
            description: String(ujt.description ?? ""),
            timeout: Number(ujt.timeout) || 0,
            // an approval's approvers needed (Ascender's required_approvals) : 0 when it does not say
            required_approvals: Number.isInteger(Number(ujt.required_approvals)) && Number(ujt.required_approvals) >= 1 ? Number(ujt.required_approvals) : 0,
            // what an approval becomes when it times out (Ascender's on_timeout, deny its word for
            // reject) : approve, reject, or '' when it does not say
            on_timeout: ujt.on_timeout === "approve" ? "approve" : ujt.on_timeout === "deny" || ujt.on_timeout === "reject" ? "reject" : "",
            converge: n.all_parents_must_converge === true,
            success: linksOf(n, "success"),
            failure: linksOf(n, "failure"),
            always: linksOf(n, "always"),
            // the conditional links (Ascender's) : taken when the parent's artifact matches
            conditions: conditionLinksOf(n),
            extra_data: n.extra_data ?? {},
            inventory: nameOf(n.inventory),
            credentials: credentialsOf(n),
            limit: n.limit ? String(n.limit) : "",
            job_tags: n.job_tags ? String(n.job_tags) : "",
            skip_tags: n.skip_tags ? String(n.skip_tags) : "",
            verbosity: Number(n.verbosity) || 0,
            diff_mode: n.diff_mode === true,
            job_type: n.job_type ? String(n.job_type) : "",
            runner: n.runner ? String(n.runner) : "",
            // AnsibleForms' own : the repository a playbook node runs from (its root), as a form's
            // playbookRepository
            playbook_repository: n.playbook_repository ? String(n.playbook_repository) : "",
            if_extra_var: n.if_extra_var ? String(n.if_extra_var) : "",
            extra_vars_key: n.extra_vars_key ? String(n.extra_vars_key) : "",
          };
        });
      return { name: String(wf.name ?? ""), description: String(wf.description ?? ""), extra_vars: wf.extra_vars ?? {}, nodes };
    });
}

/**
 * Whether a workflow's links loop : AWX refuses a workflow that is not a DAG.
 *
 * Args:
 *   nodes (object[]): the nodes.
 *
 * Returns:
 *   string|null: an identifier on the loop, null when there is none.
 */
function loopIn(nodes) {
  // every link out of a node, its conditional ones too
  const next = new Map(nodes.map((n) => [n.identifier, [...n.success, ...n.failure, ...n.always, ...(n.conditions || []).map((c) => c.to)]]));
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 1) return id;
    if (state.get(id) === 2 || !next.has(id)) return null;
    state.set(id, 1);
    for (const to of next.get(id)) {
      const found = visit(to);
      if (found) return found;
    }
    state.set(id, 2);
    return null;
  };
  for (const n of nodes) {
    const found = visit(n.identifier);
    if (found) return found;
  }
  return null;
}

/**
 * What would stop a workflow from running : what AWX refuses.
 *
 * Args:
 *   wf (object): the workflow (workflowsOf).
 *
 * Returns:
 *   string[]: the problems, in English ; none when it can run.
 */
export function workflowErrors(wf) {
  const errors = [];
  if (!wf.nodes.length) errors.push(`workflow '${wf.name}' has no node`);
  const ids = new Set();
  for (const n of wf.nodes) {
    if (!IDENTIFIER.test(n.identifier)) errors.push(`'${n.identifier}' is not a node identifier`);
    else if (ids.has(n.identifier)) errors.push(`two nodes are '${n.identifier}'`);
    ids.add(n.identifier);
    if (!NODE_TYPES.includes(n.type)) errors.push(`node '${n.identifier}' runs '${n.type || "-"}': a job_template, a workflow_job_template, a workflow_approval_template or a project`);
    else if (!n.name) errors.push(`node '${n.identifier}' runs nothing`);
    else if (n.type === "workflow_job_template" && n.name === wf.name) errors.push(`node '${n.identifier}' runs its own workflow`);
    try {
      varsOf(n.extra_data);
    } catch {
      errors.push(`node '${n.identifier}': its extra_data is not a map`);
    }
  }
  for (const n of wf.nodes) {
    for (const kind of LINK_KINDS) for (const to of n[kind]) if (!ids.has(to)) errors.push(`node '${n.identifier}' links to '${to}', which is not a node`);
    // its conditional links : to a node, on a key, with a trigger and an operator it knows, and
    // to a child it does not link to already (one link per pair, as AWX)
    const plain = new Set(LINK_KINDS.flatMap((kind) => n[kind]));
    const conditional = new Set();
    for (const c of n.conditions || []) {
      const link = `node '${n.identifier}': its conditional link to '${c.to}'`;
      if (!ids.has(c.to)) errors.push(`node '${n.identifier}' links to '${c.to}', which is not a node`);
      if (!c.key) errors.push(`${link} has no artifact_key`);
      if (!LINK_KINDS.includes(c.trigger)) errors.push(`${link} has the trigger '${c.trigger}': success, failure or always`);
      if (!CONDITION_OPERATORS.includes(c.operator)) errors.push(`${link} has the operator '${c.operator}': eq or ne`);
      if (plain.has(c.to) || conditional.has(c.to)) errors.push(`node '${n.identifier}' links to '${c.to}' twice`);
      conditional.add(c.to);
    }
  }
  const loop = loopIn(wf.nodes);
  if (loop) errors.push(`the links loop through '${loop}': a workflow runs forward only`);
  try {
    varsOf(wf.extra_vars);
  } catch {
    errors.push("its extra_vars are not a map");
  }
  return errors;
}

/**
 * The links into each node : who it runs after, and on what.
 *
 * Args:
 *   nodes (object[]): the nodes.
 *
 * Returns:
 *   Map: identifier -> [{ from, kind }] ; a conditional link's kind is 'condition', with its
 *     trigger, key, operator and value.
 */
export function parentsOf(nodes) {
  const parents = new Map(nodes.map((n) => [n.identifier, []]));
  for (const n of nodes) {
    for (const kind of LINK_KINDS) for (const to of n[kind]) parents.get(to)?.push({ from: n.identifier, kind });
    for (const c of n.conditions || []) {
      parents.get(c.to)?.push({ from: n.identifier, kind: "condition", trigger: c.trigger, key: c.key, operator: c.operator, value: c.value });
    }
  }
  return parents;
}

// ─── a conditional link's condition, as Ascender evaluates it ───────────────────

/**
 * A value as Python's str() writes it, for the text comparison Ascender falls back to : True,
 * False and None for a boolean and null, a number and a string as they are, a list or a map as
 * its repr (['a', 1], {'k': True}).
 *
 * Args:
 *   value (any): the artifact's value.
 *   nested (boolean): inside a list or a map (a string is quoted there, as repr does).
 *
 * Returns:
 *   string: the text.
 */
export function pyStr(value, nested = false) {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (!nested) return value;
    // repr's quotes : single, double when the text holds a single quote and no double one
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    return quote + value.split("\\").join("\\\\").split(quote).join(`\\${quote}`) + quote;
  }
  if (Array.isArray(value)) return `[${value.map((v) => pyStr(v, true)).join(", ")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value)
      .map(([k, v]) => `${pyStr(k, true)}: ${pyStr(v, true)}`)
      .join(", ")}}`;
  }
  return String(value);
}

/**
 * Whether a parent's artifacts meet a conditional link's condition, as Ascender's
 * evaluate_artifact_condition : a key the parent did not pass on never matches, neither for eq
 * nor for ne ; the expected value is read as JSON first, so typed values match (true, 3, ["a"],
 * {"k": 1}) with their type (true is not 1) ; that not matching, it is compared as text with the
 * value as Python's str() writes it. ne is the opposite of the match.
 *
 * Args:
 *   link (object): the link ({ key, operator, value }).
 *   artifacts (object): what the parent passes on.
 *
 * Returns:
 *   boolean: true when the condition holds.
 */
export function matches(link, artifacts) {
  if (!artifacts || typeof artifacts !== "object" || !Object.prototype.hasOwnProperty.call(artifacts, link.key)) return false;
  const actual = artifacts[link.key];
  const expected = String(link.value ?? "");
  let hit = false;
  try {
    // strict : true and 1 stay apart, as Ascender keeps them
    hit = isDeepStrictEqual(actual, JSON.parse(expected));
  } catch {
    // not JSON : the text comparison below
  }
  if (!hit) hit = pyStr(actual) === expected;
  return link.operator === "ne" ? !hit : hit;
}

/**
 * Whether a parent's outcome is the one a link waits for, a conditional link's condition aside.
 *
 * Args:
 *   kind (string): 'success', 'failure' or 'always' (a conditional link's trigger).
 *   status (string): the parent's status, finished and not canceled.
 *
 * Returns:
 *   boolean: true when it is.
 */
function outcomeFits(kind, status) {
  if (kind === "always") return true;
  // a node skipped on its condition lets what follows it run, as a success
  if (status === "skipped") return kind === "success";
  return kind === "success" ? status === "successful" : status === "failed";
}

/**
 * Whether a link fires : its node finished, and as the link asks ; a conditional link when its
 * trigger is the parent's outcome and the parent's artifacts meet its condition (matches). A
 * canceled parent fires no link, of any kind.
 *
 * Args:
 *   link (object): the link ({ kind } ; a conditional one with its trigger, key, operator and
 *     value).
 *   parent (object): the node it comes from's state ({ status, doNotRun, artifacts }).
 *
 * Returns:
 *   boolean|null: true it fires, false it never will, null not known yet.
 */
export function fires(link, parent) {
  if (parent.doNotRun) return false;
  if (!FINISHED.includes(parent.status)) return null;
  if (parent.status === "canceled") return false;
  if (link.kind !== "condition") return outcomeFits(link.kind, parent.status);
  return outcomeFits(link.trigger, parent.status) && matches(link, parent.artifacts);
}

/**
 * The conditional links of a node that ended whose trigger its outcome is but whose condition
 * does not hold : each a line for the node's output, saying why its child is not run from it
 * (skipping: [deploy-prod] target_env ≠ prod). The values said are the link's, never the
 * artifact's (it may be secret).
 *
 * Args:
 *   node (object): the node (workflowsOf).
 *   parent (object): its state ({ status, doNotRun, artifacts }).
 *
 * Returns:
 *   string[]: the lines, none when every such link fires.
 */
export function unmetConditionLines(node, parent) {
  const lines = [];
  if (parent.doNotRun || !FINISHED.includes(parent.status) || parent.status === "canceled") return lines;
  for (const c of node.conditions || []) {
    if (!outcomeFits(c.trigger, parent.status) || matches(c, parent.artifacts)) continue;
    const has = !!parent.artifacts && Object.prototype.hasOwnProperty.call(parent.artifacts, c.key);
    const why = has ? `${c.key} ${c.operator === "ne" ? "=" : "≠"} ${c.value}` : `${c.key} is not set`;
    lines.push(`skipping: [${c.to}] ${why}`);
  }
  return lines;
}

/**
 * The artifacts a node gets from the nodes before it, AWX's way : what each parent whose link
 * into it fired passes on (its own ancestors' artifacts, and its job's set_stats data over them),
 * merged in the order the parents are written - a later one wins a key both set.
 *
 * Args:
 *   nodes (object[]): the workflow's nodes.
 *   state (Map): identifier -> { status, doNotRun, artifacts (what it passes on) }.
 *   identifier (string): the node.
 *
 * Returns:
 *   object: the artifacts.
 */
export function ancestorArtifacts(nodes, state, identifier) {
  const out = {};
  for (const link of parentsOf(nodes).get(identifier) || []) {
    const parent = state.get(link.from);
    if (parent && fires(link, parent) === true) Object.assign(out, parent.artifacts || {});
  }
  return out;
}

/**
 * The next step of a workflow, by AWX's rules : a node without a parent starts at once ; one
 * with parents starts when a link into it fires (all of them when its parents must converge),
 * and will never run (do not run) once that cannot happen any more.
 *
 * Args:
 *   nodes (object[]): the nodes.
 *   state (Map): identifier -> { status : 'pending' | 'running' | 'successful' | 'failed' |
 *     'canceled', doNotRun }.
 *
 * Returns:
 *   object: { start : [identifier] (to run now), skip : [identifier] (never to run) }.
 */
export function nextStep(nodes, state) {
  const parents = parentsOf(nodes);
  const start = [];
  const skip = [];
  for (const n of nodes) {
    const s = state.get(n.identifier);
    if (s.status !== "pending" || s.doNotRun) continue;
    const links = parents.get(n.identifier);
    if (!links.length) {
      start.push(n.identifier);
      continue;
    }
    const outcomes = links.map((l) => fires(l, state.get(l.from)));
    if (n.converge) {
      if (outcomes.includes(false)) skip.push(n.identifier);
      else if (outcomes.every((o) => o === true)) start.push(n.identifier);
    } else if (outcomes.includes(true)) {
      start.push(n.identifier);
    } else if (outcomes.every((o) => o === false)) {
      skip.push(n.identifier);
    }
  }
  return { start, skip };
}

/**
 * Whether a finished workflow failed, by AWX's rule : a node failed and nothing was there to
 * handle it (no failure and no always link out of it). A conditional link handles it only when
 * it fires (Ascender's rule) : its trigger failure or always, and its condition met on what the
 * failed node passes on.
 *
 * Args:
 *   nodes (object[]): the nodes.
 *   state (Map): identifier -> { status, doNotRun, artifacts }.
 *
 * Returns:
 *   boolean: true when it failed.
 */
export function workflowFailed(nodes, state) {
  return nodes.some((n) => {
    const s = state.get(n.identifier);
    if (s?.status !== "failed" || n.failure.length || n.always.length) return false;
    return !(n.conditions || []).some((c) => fires({ kind: "condition", ...c }, s) === true);
  });
}
