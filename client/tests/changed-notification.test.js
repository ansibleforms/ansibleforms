// The changed notification trigger in the Designer : the form's Notifications offer changed beside
// the end statuses (notifications.onStatus), sent when the job changed something on a host.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');

describe('the changed trigger', () => {
  it('is offered with the end statuses', () => {
    expect(read('src/components/AppFormVisualEditor.vue')).toMatch(
      /const STATUSES = \['any', 'success', 'failed', 'aborted', 'abandoned', 'warning', 'changed'\];/,
    );
  });
});
