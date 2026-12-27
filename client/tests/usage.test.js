// How much is used, as the dashboards say it (lib/usage.js)
import { describe, it, expect } from 'vitest';
import { levelFigure, usageLevel } from '@/lib/usage';

describe('what is used', () => {
  it('is a lot from 85 %, too much from 95 %', () => {
    expect([null, 84.9, 85, 95].map(usageLevel)).toEqual(['ok', 'ok', 'warning', 'error']);
  });

  it('a figure says it in words too, none when it is fine', () => {
    const says = (percent) => levelFigure(percent, (key) => key).warning;
    expect([null, 50, 90, 96].map(says)).toEqual(['', '', 'resourcesPage.high', 'resourcesPage.veryHigh']);
  });
});
