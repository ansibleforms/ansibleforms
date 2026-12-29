// The disk's last days, as the Storage page's chart draws them
import { describe, it, expect } from 'vitest';
import { diskByDay, measuredBefore } from '@/lib/diskHistory';

describe('the disk by day', () => {
  const now = new Date(2026, 11, 27, 15);
  it('has the days kept, those the app was off empty, today as it is now', () => {
    const days = diskByDay(
      [
        { day: '2026-12-25', totalBytes: 100, usedBytes: 30 },
        { day: '2026-12-27', totalBytes: 100, usedBytes: 40 },
      ],
      { totalBytes: 100, usedBytes: 45 },
      30,
      now,
    );
    expect(days).toHaveLength(30);
    expect(days[0].at).toEqual(new Date(2026, 10, 28));
    expect(days.slice(-3).map(({ used, free, total }) => [used, free, total])).toEqual([
      [30, 70, 100],
      [0, 0, 0],
      [45, 55, 100],
    ]);
  });

  it('a disk that cannot be read : what was kept, or nothing', () => {
    expect(diskByDay([], null, 30, now).every((d) => d.total === 0)).toBe(true);
  });

  it('a day compares with the last one measured before it', () => {
    const measured = (day) => ({ day, totalBytes: 100, usedBytes: 30 });
    const days = diskByDay(
      [measured('2026-12-23'), measured('2026-12-25')],
      { totalBytes: 100, usedBytes: 45 },
      30,
      now,
    );
    expect(measuredBefore(days, new Date(2026, 11, 27)).at).toEqual(new Date(2026, 11, 25));
    expect(measuredBefore(days, new Date(2026, 11, 25)).at).toEqual(new Date(2026, 11, 23));
    expect(measuredBefore(days, new Date(2026, 11, 23))).toBeNull();
  });
});
