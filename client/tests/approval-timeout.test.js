// The approval timeout on the client : a form's approval.timeout and onTimeout in the Designer
// (written only when set : 0 and reject are the defaults), the timeout notification event, a
// workflow approval node's on_timeout (Ascender's : approve or deny), the review dialog showing
// when the approval expires and the job's card what its timeout decided.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { approvalProgress } from '@/lib/approvalProgress';
import { editAddNode, editNode, workflowFileOf } from '@/config/workflowFile';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe('what the job shows', () => {
  it('when the approval expires, and what its timeout decided', () => {
    const p = approvalProgress(
      { approval: JSON.stringify({ expires: '2026-12-16T13:00:00Z', timedOut: 'approve' }) },
      null,
    );
    expect(p).toMatchObject({ expires: '2026-12-16T13:00:00Z', timedOut: 'approve' });
    expect(approvalProgress({ approval: { timedOut: 'maybe' } }, null)).toMatchObject({
      expires: null,
      timedOut: null,
    });
  });

  it('the review dialog says when it expires', () => {
    expect(read('src/pages/jobs.vue')).toMatch(
      /v-if="reviewProgress\?\.expires"[\s\S]*?t\('jobs\.expires'\)[\s\S]*?formatTime\(reviewProgress\.expires\)/,
    );
  });

  it("the job's card says the timeout decided", () => {
    const facts = read('src/components/AppJobFacts.vue');
    expect(facts).toMatch(/v-if="!collapsed && \(votes\.length \|\| waitingQuorum \|\| timedOut\)"/);
    expect(facts).toMatch(/timedOut === 'approve' \? t\('jobs\.timedOutApproved'\) : t\('jobs\.timedOutRejected'\)/);
  });
});

describe("a form's approval in the Designer", () => {
  const editor = read('src/components/AppFormVisualEditor.vue');

  it('writes the timeout only above 0, onTimeout only for approve', () => {
    expect(editor).toMatch(/setNested\('approval', 'timeout', secondsField\(\$event\.target\.value\)\)/);
    expect(editor).toMatch(/return Number\.isInteger\(n\) && n > 0 \? n : undefined;/);
    expect(editor).toMatch(
      /setNested\('approval', 'onTimeout', \$event\.target\.value === 'approve' \? 'approve' : undefined\)/,
    );
    // what a timeout decides is asked only when there is one
    expect(editor).toMatch(/<div v-if="nested\('approval'\)\.timeout > 0">/);
  });

  it('offers the timeout notification event', () => {
    expect(editor).toMatch(/const EVENTS = \['any', 'launch', 'relaunch', 'delete', 'approve', 'reject', 'timeout'\];/);
  });
});

describe('a workflow approval node', () => {
  const file = `controller_workflows:
  - name: wf
    related:
      workflow_nodes: []
`;

  it('gets on_timeout deny when added, as Ascender exports it, and keeps what is picked', () => {
    const { text } = editAddNode(file, 0, { identifier: 'gate', type: 'workflow_approval_template', name: 'Gate' });
    expect(text).toMatch(/on_timeout: deny/);
    const edited = editNode(text, 0, 'gate', 'on_timeout', 'approve');
    expect(workflowFileOf(edited).workflows[0].nodes[0].on_timeout).toBe('approve');
    expect(editNode(text, 0, 'gate', 'on_timeout', 'whatever')).toMatch(/on_timeout: deny/);
  });

  it('loses it when it runs something else', () => {
    const { text } = editAddNode(file, 0, { identifier: 'gate', type: 'workflow_approval_template', name: 'Gate' });
    expect(editNode(text, 0, 'gate', 'type', 'job_template')).not.toMatch(/on_timeout/);
  });

  it('has its field beside the timeout', () => {
    expect(read('src/components/AppWorkflowNodeFields.vue')).toMatch(
      /t\('workflowEditor\.onTimeout'\)[\s\S]*?emit\('set', 'on_timeout', \$event\.target\.value\)/,
    );
  });
});

describe('the texts', () => {
  it('exist in every language, the hints sentences, the labels not, each on one line', async () => {
    for (const l of LANGS) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      const w = m.workflowEditor;
      const d = m.designer;
      const labels = [
        w.onTimeout,
        w.onTimeoutDeny,
        w.onTimeoutApprove,
        d.visualApprovalTimeout,
        d.visualApprovalOnTimeout,
        d.visualApprovalOnTimeoutReject,
        d.visualApprovalOnTimeoutApprove,
        m.jobs.expires,
        m.jobs.timedOutApproved,
        m.jobs.timedOutRejected,
        m.jobs.system.tasks.approvalTimeouts.name,
      ];
      const hints = [
        w.onTimeoutHint,
        d.visualApprovalTimeoutHelp,
        d.visualApprovalOnTimeoutHelp,
        m.jobs.system.tasks.approvalTimeouts.description,
      ];
      for (const x of labels) {
        expect(x, l).toBeTruthy();
        expect(x, l).not.toMatch(/[.。]$/);
      }
      for (const x of hints) {
        expect(x, l).toMatch(/[.。]$/);
        expect(x.length, `${l}: ${x}`).toBeLessThanOrEqual(90);
      }
    }
  });
});
