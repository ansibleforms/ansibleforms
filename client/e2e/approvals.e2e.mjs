// Observability > Insights > Approvals : how each approval ended, who decided it and how long its job
// waited. What it shows is this file's own, served to the page in place of the server's.
import { test, expect, signIn } from './fixtures.mjs';

const at = new Date().toISOString();
const one = (id, more) => ({
  ...{ id, decided_at: at, job_id: 40 + id, form: 'Deploy', title: 'Go live', result: 'approve', timed_out: false },
  ...{ user: 'ann', on_behalf_of: null, comment: null, waited_seconds: 60, job_exists: true },
  ...more,
});

test('the approvals of a period, and one picked', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v2/system/approvals*', (route) =>
    route.fulfill({
      json: {
        from: at,
        more: false,
        approvals: [
          one(5, { user: 'ann, bob', on_behalf_of: 'ldap/maria', comment: 'Looks right' }),
          one(4, { result: 'reject', waited_seconds: 180 }),
          one(3, { result: 'reject', timed_out: true, user: null, waited_seconds: 3600 }),
          // before the wait was kept, its job gone
          one(2, { waited_seconds: null, job_exists: false }),
        ],
      },
    }),
  );
  await page.goto('/observability/summary');
  await page.locator('.af-sidebar .nav-link', { hasText: 'Approvals' }).click();
  await expect(page).toHaveURL(/\/observability\/approvals/);
  const rows = page.locator('.card table:not(.visually-hidden table) tbody tr');
  const figures = page.locator('.af-insight-figure');
  await expect(figures).toHaveText(['2', '1', '1', '00:21:20']);
  await expect(rows.nth(0)).toContainText(/Go live\s*ann, bob\s*ldap\/maria\s*00:01:00\s*Approved\s*Looks right/);
  await expect(rows.nth(1)).toContainText('Rejected');
  await expect(rows.nth(2)).toContainText('Timed out, rejected');
  await expect(rows.nth(3).getByRole('link')).toHaveCount(0);
  // the one that timed out, alone
  await rows.nth(2).getByText('Deploy').click();
  await expect(figures).toHaveText(['0', '0', '1', '01:00:00']);
  await rows.nth(0).getByRole('link', { name: '45' }).click();
  await expect(page).toHaveURL(/\/jobs\/45/);
});
