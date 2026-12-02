// A credential's Used by (#1620) : the forms that build its name when they run are rows of the
// table, counted with the rest ; a form that names it and builds it too is one row.
import { describe, test, expect } from 'vitest';
import { dynamicFormRows, joinRowsByLink, formRows } from '@/lib/formUseRows';

const forms = [
  { name: 'Deploy', description: 'd', dynamic: [{ where: 'field cred', pattern: '$(env)-api' }] },
  { name: 'Other', dynamic: [{ where: 'field x', pattern: '$(env)-db' }] },
  { name: 'Plain' },
];

describe('the forms that build a credential name', () => {
  test('a row per form whose pattern fits, in formRows shape', () => {
    expect(dynamicFormRows(forms, 'prod-api')).toEqual([
      {
        name: 'Deploy',
        description: 'd',
        credential: 'prod-api',
        how: 'field cred: $(env)-api',
        kind: 'form',
        to: '/designer/forms/deploy',
      },
    ]);
    expect(dynamicFormRows(forms, '')).toEqual([]);
  });

  test('a form naming it and building it too is one row, its hows together', () => {
    const direct = formRows([
      { name: 'Deploy', description: 'd', credentials: [{ name: 'prod-api', where: 'field login' }] },
    ]);
    const rows = joinRowsByLink([...direct, ...dynamicFormRows(forms, 'prod-api')]);
    expect(rows).toHaveLength(1);
    expect(rows[0].how).toBe('field login, field cred: $(env)-api');
  });
});
