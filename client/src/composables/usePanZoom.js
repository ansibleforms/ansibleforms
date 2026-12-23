/******************************************************************/
/*                                                                */
/*  usePanZoom : a graph moved and zoomed in its viewport by the  */
/*  reader, a workflow's and the topology's : a drag pans it, the */
/*  wheel zooms around the pointer, two fingers pinch it          */
/*  (lib/workflowView.js). The component draws the graph by the   */
/*  view, { x, y, k }, and binds the handlers to the viewport.    */
/*                                                                */
/******************************************************************/
import { ref } from 'vue';
import { isDrag, pinchZoom, wheelZoom, zoomAround } from '@/lib/workflowView';

/**
 * The view of a graph, and the handlers that change it.
 *
 * Args:
 *   stage (Ref): the viewport's element.
 *   options (object): onStart and onMoved (functions), called before and after each change the
 *     reader makes.
 *
 * Returns:
 *   object: view (ref, { x, y, k }), dragging (ref of boolean), stageBox, userView, zoomTo, zoomBy,
 *     the viewport's handlers onWheel, onPointerDown, onPointerMove and onPointerUp (its cancel's
 *     too), and wasDragged, true for the click a drag ends with.
 */
export function usePanZoom(stage, { onStart, onMoved } = {}) {
  const view = ref({ x: 0, y: 0, k: 1 });

  /**
   * The viewport's size, as drawn now.
   *
   * Returns:
   *   DOMRect|null: its box, null when not drawn (collapsed, or a hidden tab).
   */
  function stageBox() {
    const r = stage.value?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? r : null;
  }

  /**
   * The reader changed the view.
   *
   * Args:
   *   next (object): the new view ({ x, y, k }).
   */
  function userView(next) {
    onStart?.();
    view.value = next;
    onMoved?.();
  }

  /**
   * Zooms around a point of the viewport, which stays where it is (the pointer, or the middle).
   *
   * Args:
   *   k (number): the new zoom.
   *   px (number): the point's x in the viewport, by default its middle.
   *   py (number): the point's y in the viewport, by default its middle.
   */
  function zoomTo(k, px, py) {
    const r = stageBox();
    if (!r) return;
    userView(zoomAround(view.value, k, px ?? r.width / 2, py ?? r.height / 2));
  }

  /**
   * Zooms in or out by a factor, around the middle.
   *
   * Args:
   *   factor (number): more than 1 zooms in.
   */
  function zoomBy(factor) {
    zoomTo(view.value.k * factor);
  }

  /**
   * The wheel zooms, around the pointer ; turned sideways (a touchpad's swipe, Shift and the
   * wheel), it pans the graph sideways instead.
   *
   * Args:
   *   e (WheelEvent): the wheel turned.
   */
  function onWheel(e) {
    const r = stageBox();
    if (!r) return;
    // over the graph, the wheel is the graph's : the page does not scroll
    e.preventDefault();
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      userView({ ...view.value, x: view.value.x - e.deltaX });
      return;
    }
    zoomTo(wheelZoom(view.value.k, e.deltaY), e.clientX - r.left, e.clientY - r.top);
  }

  // a drag moves the graph : where it started, and where the graph was then
  const dragging = ref(false);
  let dragStart = null;
  // the pointers down on the graph (two : a pinch), and the pinch's start
  const pointers = new Map();
  let pinch = null;

  /**
   * The two pointers of a pinch : their distance, and their middle in the viewport.
   *
   * Returns:
   *   object: { dist, mx, my }.
   */
  function pinchPoints() {
    const [a, b] = [...pointers.values()];
    const r = stage.value.getBoundingClientRect();
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
  }

  /**
   * Starts a drag, or a pinch with a second finger.
   *
   * Args:
   *   e (PointerEvent): the button pressed (or the screen touched).
   */
  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // the first finger (or the mouse) starts a new gesture : none left over from one lost outside
    if (e.isPrimary) pointers.clear();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      // two fingers : a pinch zooms, no drag meanwhile
      pinch = { k0: view.value.k, dist0: pinchPoints().dist };
      dragStart = null;
      dragging.value = true;
      return;
    }
    if (pointers.size === 1) dragStart = { px: e.clientX, py: e.clientY, x: view.value.x, y: view.value.y };
  }

  /**
   * Moves the graph with the pointer : a drag once it went a few pixels (less is a click) ; two fingers zoom around their middle.
   *
   * Args:
   *   e (PointerEvent): the pointer moved.
   */
  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const { dist, mx, my } = pinchPoints();
      userView(zoomAround(view.value, pinchZoom(pinch.k0, pinch.dist0, dist), mx, my));
      return;
    }
    if (!dragStart) return;
    const dx = e.clientX - dragStart.px;
    const dy = e.clientY - dragStart.py;
    if (!dragging.value) {
      if (!isDrag(dx, dy)) return;
      dragging.value = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    userView({ ...view.value, x: dragStart.x + dx, y: dragStart.y + dy });
  }

  // the click a drag ends with : not a click on a node
  let justDragged = false;

  /**
   * Ends a drag, or a pinch (the finger left on the screen moves nothing until lifted).
   *
   * Args:
   *   e (PointerEvent): the button released (or the finger lifted, or the pointer lost).
   */
  function onPointerUp(e) {
    pointers.delete(e?.pointerId);
    if (pointers.size > 0) return;
    pinch = null;
    justDragged = dragging.value;
    setTimeout(() => (justDragged = false));
    dragging.value = false;
    dragStart = null;
  }

  const wasDragged = () => justDragged;

  return {
    view,
    dragging,
    stageBox,
    userView,
    zoomTo,
    zoomBy,
    onWheel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    wasDragged,
  };
}
