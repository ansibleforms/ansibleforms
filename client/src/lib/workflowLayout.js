/******************************************************************/
/*                                                                */
/*  A workflow job's graph laid out : a layered DAG, like the AWX */
/*  workflow visualizer - the start, then each node in the column */
/*  of its longest path from a root, each column centred, the     */
/*  links between them (an arc over the columns a link skips).    */
/*  AppAwxWorkflow draws it ; the start-up screen's placeholder   */
/*  of the graph (AppLoadingScreen) and the job's page's take the */
/*  panel's height from it, so the graph comes in their place.    */
/*                                                                */
/******************************************************************/
import { workflowEdges } from '@/lib/workflowEdges';

// ------------------------------------------------------------------
// the layout's sizes, in the graph's pixels
// ------------------------------------------------------------------
export const NODE_W = 170;
export const NODE_H = 52;
export const GAP_X = 60;
export const GAP_Y = 24;
export const MARGIN = 15;
export const START_W = 70;
export const START_H = 32;
// the room kept around the graph on the page (as its padding was)
export const VIEW_PAD = 16;
// the room above and under the graph on the page, besides that padding : space to grab and move
// it, as much above as under (the graph opens centred in the panel's height)
export const VIEW_ROOM = 40;

/**
 * A smooth bezier link between two points.
 *
 * Args:
 *   x1 (number): the start's x.
 *   y1 (number): the start's y.
 *   x2 (number): the end's x.
 *   y2 (number): the end's y.
 *
 * Returns:
 *   string: the SVG path.
 */
function linkPath(x1, y1, x2, y2) {
  const dx = Math.max(30, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/**
 * The layout of a workflow's graph.
 *
 * Args:
 *   nodes (object[]|null): the workflow's nodes (awx_workflow.nodes).
 *
 * Returns:
 *   object: { nodes, links, width, height, start } - the nodes with their x and y, the links
 *     with their path (a conditional one with its middle, where its diamond is), the graph's
 *     size, the start's place.
 */
export function workflowLayout(nodes) {
  nodes = nodes || [];
  // collect the links
  const edges = workflowEdges(nodes);
  // roots are nodes without incoming links
  const hasParent = new Set(edges.map((e) => e.to));
  const roots = nodes.filter((n) => !hasParent.has(n.id));
  // depth = longest path from a root (relaxation, awx guarantees a DAG)
  const depth = {};
  nodes.forEach((n) => {
    depth[n.id] = 0;
  });
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    edges.forEach((e) => {
      if (depth[e.from] + 1 > depth[e.to]) {
        depth[e.to] = depth[e.from] + 1;
        changed = true;
      }
    });
    if (!changed) break;
  }
  // group the nodes in columns by depth
  const columns = {};
  nodes.forEach((n) => {
    (columns[depth[n.id]] = columns[depth[n.id]] || []).push(n);
  });
  const maxDepth = Math.max(0, ...Object.keys(columns).map(Number));
  const maxRows = Math.max(1, ...Object.values(columns).map((c) => c.length));
  const height = MARGIN * 2 + maxRows * NODE_H + (maxRows - 1) * GAP_Y;
  const width = MARGIN * 2 + START_W + GAP_X + (maxDepth + 1) * NODE_W + maxDepth * GAP_X;
  // position the nodes, each column vertically centered
  const pos = {};
  Object.entries(columns).forEach(([d, list]) => {
    list.sort((a, b) => a.id - b.id);
    const colH = list.length * NODE_H + (list.length - 1) * GAP_Y;
    const y0 = (height - colH) / 2;
    list.forEach((n, i) => {
      pos[n.id] = {
        x: MARGIN + START_W + GAP_X + Number(d) * (NODE_W + GAP_X),
        y: y0 + i * (NODE_H + GAP_Y),
      };
    });
  });
  const start = { x: MARGIN, y: height / 2 - START_H / 2 };
  // build the link paths : a link over the columns between its nodes arcs above them, higher the
  // more it skips, so it never runs through a node and hides the links that end there (the
  // graph moved down by the room the arcs take above the top row)
  const arcTop = (e) => Math.min(pos[e.from].y, pos[e.to].y) - 16 - 10 * (depth[e.to] - depth[e.from] - 2);
  const skipping = edges.filter((e) => depth[e.to] - depth[e.from] > 1);
  const lift = Math.max(0, ...skipping.map((e) => MARGIN - arcTop(e)));
  if (lift) {
    Object.values(pos).forEach((p) => (p.y += lift));
    start.y += lift;
  }
  const links = edges.map((e) => {
    const x1 = pos[e.from].x + NODE_W;
    const y1 = pos[e.from].y + NODE_H / 2;
    const x2 = pos[e.to].x;
    const y2 = pos[e.to].y + NODE_H / 2;
    // a conditional link : its trigger and condition, and its middle (where its diamond is)
    const extra = { type: e.type, trigger: e.trigger, condition: e.condition, from: e.from, to: e.to };
    if (depth[e.to] - depth[e.from] <= 1)
      return { ...extra, d: linkPath(x1, y1, x2, y2), mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
    const top = arcTop(e);
    return {
      ...extra,
      mx: (x1 + x2) / 2,
      my: top,
      d:
        `M ${x1} ${y1} C ${x1 + GAP_X * 0.6} ${y1}, ${x1 + GAP_X * 0.4} ${top}, ${x1 + GAP_X} ${top} ` +
        `L ${x2 - GAP_X} ${top} C ${x2 - GAP_X * 0.4} ${top}, ${x2 - GAP_X * 0.6} ${y2}, ${x2} ${y2}`,
    };
  });
  roots.forEach((r) => {
    links.push({
      type: 'start',
      from: 'start',
      to: r.id,
      d: linkPath(start.x + START_W, start.y + START_H / 2, pos[r.id].x, pos[r.id].y + NODE_H / 2),
    });
  });
  return {
    nodes: nodes.map((n) => ({ ...n, ...pos[n.id] })),
    links,
    width,
    height: height + lift,
    start,
  };
}

/**
 * The graph's panel height on the page : the graph's and its room, a tall one at most 60% of the
 * window.
 *
 * Args:
 *   graphHeight (number): the graph's height (workflowLayout's).
 *   windowHeight (number): the window's inner height.
 *
 * Returns:
 *   number: the viewport's height, in pixels.
 */
export function viewportHeightOf(graphHeight, windowHeight) {
  return Math.min(graphHeight + 2 * (VIEW_PAD + VIEW_ROOM), Math.round(windowHeight * 0.6));
}

/**
 * The height of a workflow's graph panel on the page, before it is drawn (a placeholder as tall) :
 * its viewport's, a graph of one node when its nodes are not known yet.
 *
 * Args:
 *   workflow (object|null): the job's awx_workflow ({ nodes }).
 *   windowHeight (number): the window's inner height.
 *
 * Returns:
 *   number: the viewport's height, in pixels.
 */
export function workflowViewportHeight(workflow, windowHeight) {
  const nodes = workflow?.nodes?.length ? workflow.nodes : [{ id: 0 }];
  return viewportHeightOf(workflowLayout(nodes).height, windowHeight);
}

/**
 * Whether a job's page shows a workflow graph : a job with a workflow's nodes, or a workflow job
 * whose nodes are not known yet (its graph's placeholder in their place).
 *
 * Args:
 *   job (object|null): the job (job_type, awx_workflow).
 *
 * Returns:
 *   boolean: true when the page has a graph's panel.
 */
export function hasGraph(job) {
  return !!job && (job.job_type === 'workflow' || !!job.awx_workflow?.nodes?.length);
}

export default { workflowLayout, viewportHeightOf, workflowViewportHeight, hasGraph };
