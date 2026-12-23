// The Topology page's graph : its lines and the view it opens with (lib/topologyGraph.js)
import { describe, it, expect } from 'vitest';
import { lineBetween, openingView } from '@/lib/topologyGraph';

const box = (left, top) => ({ left, right: left + 100, top, bottom: top + 40 });

describe('the topology lines', () => {
  it('leave and arrive at the sides that face each other', () => {
    expect(lineBetween(box(200, 0), box(400, 80))).toBe('M300 20 C350 20 350 100 400 100');
    expect(lineBetween(box(200, 0), box(0, 80))).toBe('M200 20 C150 20 150 100 100 100');
  });
});

describe('the view the graph opens with', () => {
  it('is all of it in the middle, smaller when it is taller, but still read', () => {
    expect(openingView({ width: 800, height: 400 }, 1000, 600)).toEqual({ k: 1, x: 100, y: 100 });
    expect(openingView({ width: 800, height: 690 }, 1000, 600)).toEqual({ k: 0.8, x: 180, y: 24 });
    expect(openingView({ width: 800, height: 4000 }, 1000, 600).k).toBe(0.6);
  });

  it('starts at its left, the controller, when it is wider', () => {
    expect(openingView({ width: 800, height: 400 }, 400, 600)).toEqual({ k: 1, x: 24, y: 100 });
  });
});
