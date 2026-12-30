import { describe, it, expect, vi } from 'vitest';
import Navigate from '@/lib/Navigate';

const routerOf = () => ({ push: vi.fn(() => Promise.resolve()), currentRoute: { value: {} } });

describe('the app started on a page', () => {
  it('does not open it again : a link clicked meanwhile would be cancelled', () => {
    const router = routerOf();
    Navigate.toOrigin(router, { name: '/observability/summary', fullPath: '/observability/summary', query: {} });
    expect(router.push).not.toHaveBeenCalled();
  });

  it('leaves the sign-in page, for home or for where it came from', () => {
    const router = routerOf();
    Navigate.toOrigin(router, { name: '/login', fullPath: '/login', query: {} });
    expect(router.push).toHaveBeenLastCalledWith({ name: '/' });
    Navigate.toOrigin(router, { name: '/login', fullPath: '/login', query: { from: '/jobs/5#L45' } });
    expect(router.push).toHaveBeenLastCalledWith('/jobs/5#L45');
  });
});
