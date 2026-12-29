// The server's log as entries (lib/serverLog.js) : both of its formats, the lines that belong to
// the entry above, the time in the user's zone.
import { describe, it, expect, beforeEach } from 'vitest';
import Time from '@/lib/Time';
import { entryTime, parseLog, severityOf, shortRequest } from '@/lib/serverLog';

const ID = 'f69f02be-1c55-4a51-9a5e-0c2d8f0a1b2c';

describe('parseLog', () => {
  it('cuts a text line into its time, level, message and request, without its colours', () => {
    const [entry] = parseLog(`2026-12-28 22:42:45:4245 \x1b[33mwarning: Directory copied [req ${ID}]\x1b[0m\n`);
    expect(entry).toMatchObject({
      wall: '2026-12-28 22:42:45',
      level: 'warning',
      message: 'Directory copied',
      requestId: ID,
      raw: `2026-12-28 22:42:45:4245 warning: Directory copied [req ${ID}]`,
    });
  });

  it('keeps the other lines of a message with its entry, and the request at their end', () => {
    const entries = parseLog(
      `2026-12-28 10:00:00:00 error: Boom\n    at a (b.js:1)\n\nerror: not a start [req abc]\n2026-12-28 10:00:01:01 notice: Next\n`,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0].message).toBe('Boom\n    at a (b.js:1)\n\nerror: not a start');
    expect(entries[0].requestId).toBe('abc');
    expect(entries[0].raw.split('\n')).toHaveLength(4);
    expect(entries[1].raw).toBe('2026-12-28 10:00:01:01 notice: Next');
  });

  it('reads a json line', () => {
    const line = JSON.stringify({
      time: '2026-12-28T10:00:00.000Z',
      level: 'info',
      message: 'One\nTwo',
      requestId: ID,
    });
    const [entry] = parseLog(line);
    expect(entry).toMatchObject({
      time: '2026-12-28T10:00:00.000Z',
      level: 'info',
      message: 'One\nTwo',
      requestId: ID,
    });
    // a line that only starts like json is text of the entry above
    expect(parseLog(`${line}\n{ not json`)).toHaveLength(1);
  });

  it('reads the level the server gives what is deprecated', () => {
    expect(parseLog("2026-12-28 10:00:00:00 deprecated: Form 'x': type multistep")[0].level).toBe('deprecated');
  });

  it('keeps the lines before the first entry, and has no entry for an empty log', () => {
    expect(parseLog('    at a (b.js:1)\n2026-12-28 10:00:00:00 error: Boom')[0]).toMatchObject({ level: '', wall: '' });
    expect(parseLog('')).toEqual([]);
    expect(parseLog('\n\n')).toEqual([]);
  });

  it('gives each entry a key of its own, the same once newer ones come', () => {
    const line = '2026-12-28 10:00:00:00 error: Boom';
    const before = parseLog(`${line}\n${line}`).map((e) => e.key);
    expect(new Set(before).size).toBe(2);
    expect(
      parseLog(`${line}\n${line}\n2026-12-28 10:00:02:02 info: x`)
        .slice(0, 2)
        .map((e) => e.key),
    ).toEqual(before);
  });
});

describe('an entry shown', () => {
  beforeEach(() => localStorage.clear());

  it("has its time in the user's zone, from the zone of the log", () => {
    const [entry] = parseLog('2026-12-28 10:00:00:00 error: Boom');
    Time.setPreference('Europe/Madrid');
    expect(entryTime(entry, 'UTC')).toBe('2026-12-28 11:00:00 CET');
    Time.setPreference('UTC');
    expect(entryTime(entry, 'Europe/Madrid')).toBe('2026-12-28 09:00:00 UTC');
    // the zone not known : the clock as the server wrote it
    expect(entryTime(entry, '')).toBe('2026-12-28 10:00:00');
    expect(entryTime(entry, 'Not/AZone')).toBe('2026-12-28 10:00:00');
    expect(entryTime({ time: '', wall: '' }, 'UTC')).toBe('');
  });

  it('sorts by how severe it is, and shows the first part of a long request id', () => {
    expect(severityOf('error')).toBeGreaterThan(severityOf('warning'));
    expect(severityOf('debug')).toBe(0);
    expect(severityOf('')).toBe(-1);
    expect(shortRequest(ID)).toBe('f69f02be');
    expect(shortRequest('proxy-1234567890')).toBe('proxy-1234567890');
  });
});
