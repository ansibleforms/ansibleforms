/******************************************************************/
/*                                                                */
/*  The Topology page's graph (AppTopology) : the lines from the  */
/*  controller's card to each runner's and builder's, a curve     */
/*  that leaves and arrives sideways, and the view it opens with, */
/*  which its grey cards (AppSkeleton) take too.                  */
/*                                                                */
/******************************************************************/
import { fitViewOf } from '@/lib/workflowView';

// the room kept around the graph, and the smallest it opens at, still read : one taller is dragged
export const PAD = 24;
export const MIN_START_ZOOM = 0.6;

/**
 * The curve between two boxes side by side, from the middle of one's side to the middle of the
 * other's facing side.
 *
 * Args:
 *   from (object): the box it leaves, { left, right, top, bottom }.
 *   to (object): the box it arrives at, at its left or its right.
 *
 * Returns:
 *   string: an SVG path.
 */
export function lineBetween(from, to) {
  const rightwards = to.left + to.right > from.left + from.right;
  const x1 = rightwards ? from.right : from.left;
  const x2 = rightwards ? to.left : to.right;
  const y1 = (from.top + from.bottom) / 2;
  const y2 = (to.top + to.bottom) / 2;
  const middle = (x1 + x2) / 2;
  return `M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`;
}

/**
 * The view the graph opens with : the whole of it in the middle, at actual size or smaller, but
 * never too small to read ; wider than the viewport, from its left, the controller.
 *
 * Args:
 *   graph (object): the graph's size ({ width, height }).
 *   width (number): the viewport's width.
 *   height (number): the viewport's height.
 *
 * Returns:
 *   object: the view ({ x, y, k }).
 */
export function openingView(graph, width, height) {
  const fit = fitViewOf(graph, Math.max(width, graph.width + 2 * PAD), height, PAD);
  const k = Math.max(MIN_START_ZOOM, fit.k);
  return { k, x: Math.max(PAD, (width - graph.width * k) / 2), y: (height - graph.height * k) / 2 };
}
