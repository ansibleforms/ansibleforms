// The designer sections' shared file helpers : a new file listed at once and written by Save
// (composables/usePendingFile.js), a save or delete sent with the hash the file was read with and
// a file changed meanwhile said by its name (composables/useSectionSave.js sendHashed), and the
// Push said in the same words in every section (lib/repositoryPush.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = [];
let refuse = null;
vi.mock('axios', () => {
  const send = (method) => async (url, body, opts) => {
    calls.push([method, url, method === 'delete' ? body?.params : body, opts?.params]);
    if (refuse) throw refuse;
    return { data: { repository: 'ee-repo', hash: 'h2' } };
  };
  return { default: { post: send('post'), put: send('put'), delete: send('delete') } };
});
const toasts = [];
vi.mock('vue-sonner', () => ({ toast: { success: (m) => toasts.push(m), error: () => {} } }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k, p) => `${k}:${JSON.stringify(p)}` }) }));
vi.mock('@/plugins/i18n', () => ({ default: { global: { t: (k, p) => `${k}:${p.repository}` } } }));

const { usePendingFile } = await import('../src/composables/usePendingFile.js');
const { useSectionSave } = await import('../src/composables/useSectionSave.js');
const { pushRepository } = await import('../src/lib/repositoryPush.js');

beforeEach(() => {
  calls.length = 0;
  toasts.length = 0;
  refuse = null;
});

describe('usePendingFile', () => {
  it('lists the new file with the others, once, until it is dropped', () => {
    const p = usePendingFile();
    expect(p.withPending(['a.yaml'])).toEqual(['a.yaml']);
    p.start('b/new.yaml', { also: [{ path: 'b/all.yaml' }] });
    expect(p.is('b/new.yaml')).toBe(true);
    expect(p.is('a.yaml')).toBe(false);
    expect(p.pending.value.also).toHaveLength(1);
    expect(p.withPending(['a.yaml'])).toEqual(['a.yaml', 'b/new.yaml']);
    expect(p.withPending(['b/new.yaml'])).toEqual(['b/new.yaml']);
    p.drop();
    expect(p.is('b/new.yaml')).toBe(false);
    expect(p.withPending(['a.yaml'])).toEqual(['a.yaml']);
  });
});

describe('sendHashed', () => {
  it('sends a save with its hash, a delete with its query', async () => {
    const { sendHashed, putHashed } = useSectionSave();
    await sendHashed('put', '/f', { path: 'x', hash: 'h1' }, null, 'x');
    await sendHashed('delete', '/f', null, { path: 'x', hash: 'h1' }, 'x');
    await putHashed('/k', { text: 't', hash: 'h' }, { usage: 'constants' }, 'k');
    expect(calls).toEqual([
      ['put', '/f', { path: 'x', hash: 'h1' }, undefined],
      ['delete', '/f', { path: 'x', hash: 'h1' }, undefined],
      ['put', '/k', { text: 't', hash: 'h' }, { usage: 'constants' }],
    ]);
  });

  it('says a file changed meanwhile by its name ; another refusal as it came', async () => {
    const { sendHashed } = useSectionSave();
    refuse = { response: { status: 409, data: { error: "File 'x' changed meanwhile: reload it" } } };
    await expect(sendHashed('put', '/f', {}, null, 'web.yaml')).rejects.toThrow(/changedMeanwhile.*web\.yaml/);
    refuse = { response: { status: 409, data: { error: 'exists already' } } };
    await expect(sendHashed('post', '/f', {}, null, 'web.yaml')).rejects.toBe(refuse);
  });
});

describe('pushRepository', () => {
  it('pushes and says it, by the repository given or the one the server names', async () => {
    await pushRepository('/api/v2/files/playbooks/push', 'ops');
    await pushRepository('/api/v2/ee-images/push');
    expect(calls.map((c) => c[1])).toEqual(['/api/v2/files/playbooks/push', '/api/v2/ee-images/push']);
    expect(toasts).toEqual(['designer.files.pushed:ops', 'designer.files.pushed:ee-repo']);
  });
});
