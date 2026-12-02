// The workflow graph's view (lib/workflowView.js) : a drag pans it, the wheel and a pinch zoom it
// within bounds, it opens at its start (or whole when it fits), and the running node's side is
// read in the panel's pixels ; the component pans and zooms on the page too, not only full screen.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  MIN_ZOOM,
  MAX_ZOOM,
  clampZoom,
  zoomAround,
  wheelZoom,
  pinchZoom,
  isDrag,
  fitViewOf,
  initialViewOf,
  nodeSide,
  centerNodeX,
} from '../src/lib/workflowView';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../src/components/AppAwxWorkflow.vue'), 'utf8');

describe('the zoom', () => {
  it('stays within its bounds', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(10)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
  });

  it('keeps the point it zooms around where it is', () => {
    const v = zoomAround({ x: 10, y: 20, k: 1 }, 2, 110, 70);
    // the graph's point under (110, 70) was (100, 50) : still under it
    expect(v).toEqual({ k: 2, x: -90, y: -30 });
    expect(100 * v.k + v.x).toBe(110);
    expect(50 * v.k + v.y).toBe(70);
  });

  it('clamps around a point too', () => {
    expect(zoomAround({ x: 0, y: 0, k: 1 }, 100, 0, 0).k).toBe(MAX_ZOOM);
  });

  it('zooms in with the wheel up, out with it down', () => {
    expect(wheelZoom(1, -100)).toBeGreaterThan(1);
    expect(wheelZoom(1, 100)).toBeLessThan(1);
    expect(wheelZoom(1, 0)).toBe(1);
  });

  it('follows a pinch, from the zoom it started at', () => {
    expect(pinchZoom(1, 100, 200)).toBe(2);
    expect(pinchZoom(2, 100, 50)).toBe(1);
    expect(pinchZoom(1, 100, 1)).toBe(MIN_ZOOM);
    expect(pinchZoom(1.5, 0, 50)).toBe(1.5);
  });
});

describe('a press', () => {
  it('is a click until it moved a few pixels, then a drag', () => {
    expect(isDrag(0, 0)).toBe(false);
    expect(isDrag(2, 2)).toBe(false);
    expect(isDrag(4, 0)).toBe(true);
    expect(isDrag(-3, -3)).toBe(true);
  });
});

describe("the graph's view", () => {
  it('fits the whole graph, never larger than actual size', () => {
    expect(fitViewOf({ width: 200, height: 100 }, 1000, 500)).toEqual({ k: 1, x: 400, y: 200 });
    const v = fitViewOf({ width: 2000, height: 100 }, 1000, 500, 0);
    expect(v.k).toBe(0.5);
    expect(v.x).toBe(0);
    expect(fitViewOf({ width: 1048, height: 100 }, 1048, 500, 24).k).toBe(1000 / 1048);
  });

  it('opens a wide graph at actual size from its start, in the middle of the height', () => {
    expect(initialViewOf({ width: 3000, height: 200 }, 1000, 232, 16)).toEqual({ k: 1, x: 16, y: 16 });
  });

  it('opens a graph taller than the panel smaller, to its height', () => {
    const v = initialViewOf({ width: 3000, height: 900 }, 1000, 466, 16);
    expect(v.k).toBeCloseTo(434 / 900);
    expect(v.x).toBe(16);
  });

  it('opens a graph that fits the width whole', () => {
    expect(initialViewOf({ width: 500, height: 200 }, 1000, 232, 16)).toEqual(
      fitViewOf({ width: 500, height: 200 }, 1000, 232, 16),
    );
  });
});

describe('the running node', () => {
  const view = { x: -500, y: 0, k: 1 };

  it('is in sight, left or right of the panel, in its pixels', () => {
    expect(nodeSide(view, 700, 170, 1000, 15)).toBe('in');
    expect(nodeSide(view, 400, 170, 1000, 15)).toBe('left');
    expect(nodeSide(view, 1400, 170, 1000, 15)).toBe('right');
  });

  it('is read at the zoom too', () => {
    // at half size, the node at 1400 is at 200 in the panel
    expect(nodeSide({ x: -500, y: 0, k: 0.5 }, 1400, 170, 1000, 15)).toBe('in');
  });

  it('is brought to the middle of the panel', () => {
    const x = centerNodeX(view, 1400, 170, 1000);
    expect(x + (1400 + 85) * view.k).toBe(500);
    expect(nodeSide({ ...view, x }, 1400, 170, 1000, 15)).toBe('in');
  });
});

describe('the workflow graph', () => {
  it('zooms and pans on the page, not only full screen', () => {
    expect(source).not.toMatch(/if \(!fullscreen\.value\) return;/);
    expect(source).not.toMatch(/<template v-if="fullscreen">/);
    expect(source).toMatch(/<g :transform="`translate\(\$\{view\.x\} \$\{view\.y\}\) scale\(\$\{view\.k\}\)`">/);
    expect(source).toMatch(/class="awx-workflow-viewport"/);
    expect(source).not.toMatch(/awx-workflow-scroll|scrollLeft/);
  });

  it("puts the follow button on the running node's side, its arrow pointing there", () => {
    expect(source).toMatch(/:class="`awx-follow-\$\{followSide\}`"/);
    expect(source).toMatch(/v-if="followSide === 'left'" icon="arrow-left"/);
    expect(source).toMatch(/v-if="followSide === 'right'" icon="arrow-right"/);
  });
});
