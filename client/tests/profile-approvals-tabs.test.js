// The profile's Approvals view in two tabs (lib/delegations.js delegationTabs) : My delegations and
// Delegated to me, each a table with its search on the title line, New delegation on the first only ;
// the start-up screen draws the same tabs and the open one's title line (lib/pageSkeleton.js).
import { describe, it, expect, beforeEach } from 'vitest';
import { delegationTabs, DELEGATION_TABS } from '@/lib/delegations';
import { profileButtons } from '@/lib/titleButtons';
import { pageSkeleton } from '@/lib/pageSkeleton';

const t = (key) => key;
const i18n = { t, te: () => false, locale: 'en' };
const options = { showJobs: true, showSettings: true, allowApiTokens: true };

beforeEach(() => sessionStorage.clear());

describe('the profile approvals tabs', () => {
  it('are My delegations then Delegated to me, the first at the view address', () => {
    const tabs = delegationTabs(t);
    expect(tabs.map((x) => x.key)).toEqual(DELEGATION_TABS);
    expect(tabs.map((x) => x.label)).toEqual(['delegations.mine', 'delegations.toMe']);
  });

  it('show a count only once the lists are read', () => {
    expect(delegationTabs(t).some((x) => 'count' in x)).toBe(false);
    expect(delegationTabs(t, { mine: 2, toMe: 0 }).map((x) => x.count)).toEqual([2, 0]);
  });

  it('put the table search, columns and export on the title line, New delegation on the first tab only', () => {
    expect(profileButtons('approvals', true)).toEqual(['search', 'columns', 'export', 'newDelegation']);
    expect(profileButtons('approvals', true, 'mine')).toContain('newDelegation');
    expect(profileButtons('approvals', true, 'to-me')).toEqual(['search', 'columns', 'export']);
  });

  it('are drawn on the start-up screen with the open tab in the title and one table', () => {
    const look = pageSkeleton('/profile/approvals/to-me', i18n, options);
    expect(look.tabItems.map((x) => x.key)).toEqual(DELEGATION_TABS);
    expect(look.tabItems[look.tabActive].key).toBe('to-me');
    expect(look.crumbs.at(-1).title).toBe('delegations.toMe');
    expect(look.parts).toHaveLength(1);
    expect(look.buttons).not.toContain('newDelegation');
  });
});
