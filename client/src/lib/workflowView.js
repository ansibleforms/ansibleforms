// The workflow graph's view, as AppAwxWorkflow moves and zooms it : on the page and full screen,
// the graph is drawn in a fixed panel (its viewport), moved by x, y and scaled by k ; a drag pans
// it, the wheel (or a pinch) zooms it around the pointer, and a running workflow slides it to keep
// its running node in sight. Pure helpers, the component holds the view and the events.

// ─── the zoom : its bounds ────────────────────────────────────────────────────
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 4;

// a press that moves less than this (in pixels) is a click : on a node, it opens its output
export const DRAG_THRESHOLD = 4;

/**
 * A zoom kept within its bounds.
 *
 * Args:
 *   k (number): the zoom asked for (1 is actual size).
 *
 * Returns:
 *   number: k, between MIN_ZOOM and MAX_ZOOM.
 */
export function clampZoom(k) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/**
 * The view zoomed around a point of the viewport, the point staying where it is (the pointer, a
 * pinch's middle, or the viewport's middle).
 *
 * Args:
 *   view (object): the view now ({ x, y, k }).
 *   k (number): the new zoom (clamped).
 *   px (number): the point's x in the viewport.
 *   py (number): the point's y in the viewport.
 *
 * Returns:
 *   object: the new view ({ x, y, k }).
 */
export function zoomAround(view, k, px, py) {
  const { x, y, k: k0 } = view;
  const k1 = clampZoom(k);
  return { k: k1, x: px - ((px - x) * k1) / k0, y: py - ((py - y) * k1) / k0 };
}

/**
 * The zoom a wheel turn makes : smooth, whatever the wheel's steps (a mouse's or a touchpad's).
 *
 * Args:
 *   k (number): the zoom now.
 *   deltaY (number): the wheel's vertical turn (down, positive, zooms out).
 *
 * Returns:
 *   number: the new zoom (not clamped : zoomAround clamps it).
 */
export function wheelZoom(k, deltaY) {
  return k * Math.exp(-deltaY * 0.0015);
}

/**
 * The zoom a pinch makes : the zoom it started at, scaled as the fingers moved apart or closer.
 *
 * Args:
 *   k0 (number): the zoom when the pinch started.
 *   dist0 (number): the fingers' distance then.
 *   dist (number): their distance now.
 *
 * Returns:
 *   number: the new zoom (clamped) ; k0 when the start distance is 0.
 */
export function pinchZoom(k0, dist0, dist) {
  if (!dist0) return k0;
  return clampZoom((k0 * dist) / dist0);
}

/**
 * Whether a press that moved by dx, dy is a drag yet (a pan), or still a click.
 *
 * Args:
 *   dx (number): how far it moved sideways.
 *   dy (number): how far it moved up or down.
 *
 * Returns:
 *   boolean: true once it went DRAG_THRESHOLD pixels or more.
 */
export function isDrag(dx, dy) {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD;
}

/**
 * The whole graph in the viewport, in its middle : at actual size, or smaller when it is larger.
 *
 * Args:
 *   graph (object): the graph's size ({ width, height }).
 *   width (number): the viewport's width.
 *   height (number): the viewport's height.
 *   pad (number): the room kept around the graph, on each side.
 *
 * Returns:
 *   object: the view ({ x, y, k }).
 */
export function fitViewOf(graph, width, height, pad = 0) {
  const k = clampZoom(Math.min(1, (width - 2 * pad) / graph.width, (height - 2 * pad) / graph.height));
  return { k, x: (width - graph.width * k) / 2, y: (height - graph.height * k) / 2 };
}

/**
 * The view a graph opens with on the page : at actual size from its left, as it reads left to
 * right, in the middle of the viewport's height (smaller only when it is taller than the panel).
 *
 * Args:
 *   graph (object): the graph's size ({ width, height }).
 *   width (number): the viewport's width.
 *   height (number): the viewport's height.
 *   pad (number): the room kept at its left, and above and under it.
 *
 * Returns:
 *   object: the view ({ x, y, k }) ; the whole graph centered (fitViewOf) when it fits the width.
 */
export function initialViewOf(graph, width, height, pad = 0) {
  if (graph.width + 2 * pad <= width) return fitViewOf(graph, width, height, pad);
  const k = clampZoom(Math.min(1, (height - 2 * pad) / graph.height));
  return { k, x: pad, y: (height - graph.height * k) / 2 };
}

/**
 * Where a node is, relative to what the viewport shows : beyond its left or right edge (with a
 * margin), or in sight.
 *
 * Args:
 *   view (object): the view ({ x, y, k }).
 *   nodeX (number): the node's left edge, in the graph.
 *   nodeW (number): the node's width, in the graph.
 *   width (number): the viewport's width.
 *   margin (number): the room the node must keep from the viewport's edges, in pixels.
 *
 * Returns:
 *   string: 'left', 'right' or 'in'.
 */
export function nodeSide(view, nodeX, nodeW, width, margin = 0) {
  const left = view.x + nodeX * view.k;
  const right = left + nodeW * view.k;
  if (left < margin) return 'left';
  if (right > width - margin) return 'right';
  return 'in';
}

/**
 * The view's x that brings a node to the middle of the viewport's width (the zoom and y kept).
 *
 * Args:
 *   view (object): the view ({ x, y, k }).
 *   nodeX (number): the node's left edge, in the graph.
 *   nodeW (number): the node's width, in the graph.
 *   width (number): the viewport's width.
 *
 * Returns:
 *   number: the view's new x.
 */
export function centerNodeX(view, nodeX, nodeW, width) {
  return width / 2 - (nodeX + nodeW / 2) * view.k;
}
