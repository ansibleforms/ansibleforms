/******************************************************************/
/*                                                                */
/*  How long a job ran, as the jobs page and a user's or a        */
/*  runner's Jobs tab show it : 6s, 2m 05s, 1h 02m 05s ; and a    */
/*  workflow node's time, short : 2m 5s, 1h 2m.                   */
/*                                                                */
/******************************************************************/

/**
 * How long a job ran, from its start to its end ; none while it has no end (waiting), a running
 * job up to now. The time it was paused is not counted : a paused job (or one that ended while
 * paused) stands still at its pause (ran_before_pause), one resumed counts on without the
 * seconds it was paused (paused_seconds).
 *
 * Args:
 *   j (object): the job, { start, end, status, paused_seconds, ran_before_pause }.
 *   now (Date): the time a running job is counted to (the page's clock).
 *
 * Returns:
 *   number|null: the seconds, or null.
 */
export function durationSeconds(j, now = new Date()) {
  if (!j.start) return null;
  // paused now, or ended while paused : what it ran up to its pause, standing still
  if (j.ran_before_pause != null && j.ran_before_pause !== '') {
    const ran = Number(j.ran_before_pause);
    if (Number.isFinite(ran)) return Math.max(0, Math.round(ran));
  }
  // a job still running : to now, counting up with the page's clock
  if (!j.end && j.status !== 'running') return null;
  const end = j.end ? new Date(j.end) : now;
  const s = Math.round((end - new Date(j.start)) / 1000) - (Number(j.paused_seconds) || 0);
  return Number.isFinite(s) && s >= 0 ? s : null;
}

/**
 * A duration in words : 6s, 2m 05s, 1h 02m 05s ; an en dash for none. Short, for a place as
 * narrow as a workflow node's status line : no leading zeros, and from an hour on no seconds
 * (6s, 2m 5s, 1h 2m).
 *
 * Args:
 *   seconds (number|null): the duration, in whole seconds.
 *   options (object): { short } : no leading zeros, no seconds from an hour on.
 *
 * Returns:
 *   string: the duration as the tables show it.
 */
export function formatDuration(seconds, { short = false } = {}) {
  if (seconds == null) return '–';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = seconds % 60;
  if (short) return h ? `${h}h ${m}m` : m ? `${m}m ${sec}s` : `${sec}s`;
  const two = (n) => String(n).padStart(2, '0');
  if (h) return `${h}h ${two(m)}m ${two(sec)}s`;
  if (m) return `${m}m ${two(sec)}s`;
  return `${sec}s`;
}

/**
 * The end a job shows : its end, or while it is paused the moment it paused (it stopped there).
 * The jobs list's End column and a job's facts (AppJobFacts) say the same.
 *
 * Args:
 *   j (object|null): the job, { status, end, paused_at }.
 *
 * Returns:
 *   string|null|undefined: the time shown as its end ; none while it has none.
 */
export function shownEnd(j) {
  return j?.status === 'paused' && j.paused_at ? j.paused_at : j?.end;
}
