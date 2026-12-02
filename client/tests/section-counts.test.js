// The Designer's left menu counts (composables/useSectionCounts.js) : an inventory is a folder,
// a category counts with its sub categories.
import { describe, test, expect } from 'vitest';
import { inventoriesOf, categoriesCount } from '@/composables/useSectionCounts';

describe('the section counts', () => {
  test('an inventory is the first folder of its files, once each', () => {
    const files = [
      { path: 'production/group_vars/all.yaml' },
      { path: 'production/hosts.yaml' },
      { path: 'staging/hosts.yaml' },
      { path: 'loose.yaml' },
    ];
    expect(inventoriesOf(files)).toBe(2);
  });
  test('a category counts with its sub categories', () => {
    expect(
      categoriesCount([{ name: 'A', items: [{ name: 'A1' }, { name: 'A2', items: [{ name: 'x' }] }] }, { name: 'B' }]),
    ).toBe(5);
    expect(categoriesCount(null)).toBe(0);
  });
});
