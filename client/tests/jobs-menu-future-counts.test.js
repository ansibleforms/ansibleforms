// The Jobs menu's Future badges (lib/jobsMenuCounts.js loadFutureCounts) : nothing read before the
// user's profile is known (a sign-in straight onto a jobs page), a count read once it is, a read
// refused because the session is over left unread so the next sign-in reads it again.
import { describe, it, expect, vi, beforeEach } from 'vitest';

let answer = () => ({ data: { count: 3 } });
const urls = [];
vi.mock('axios', () => ({
  default: {
    get: async (url) => {
      urls.push(url);
      return answer(url);
    },
  },
}));
vi.mock('@/lib/routePermission', () => ({ mayOpen: (link, options) => !!options }));

const { loadFutureCounts, futureCounts } = await import('../src/lib/jobsMenuCounts.js');
const options = { showJobs: true };

beforeEach(() => {
  urls.length = 0;
  futureCounts().value = { schedules: undefined, stored: undefined, system: undefined };
  answer = () => ({ data: { count: 3 } });
});

describe('the Future badges', () => {
  it('read nothing while the profile is not known', async () => {
    await loadFutureCounts(undefined);
    expect(urls).toEqual([]);
    expect(futureCounts().value.system).toBeUndefined();
  });

  it('read each count once the profile is known', async () => {
    await loadFutureCounts(options);
    expect(futureCounts().value).toEqual({ schedules: 3, stored: 3, system: 3 });
  });

  it('leave a count unread when the session is over, none when the server fails', async () => {
    answer = (url) => {
      if (url.includes('system')) throw { response: { status: 401 } };
      if (url.includes('stored')) throw { response: { status: 500 } };
      return { data: { count: 1 } };
    };
    await loadFutureCounts(options);
    expect(futureCounts().value).toEqual({ schedules: 1, stored: null, system: undefined });
  });
});
