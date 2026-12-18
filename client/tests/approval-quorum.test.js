// Approvals with a quorum on the client : how far a job's approval is (lib/approvalProgress.js),
// the review dialog showing it and holding back who already voted, the job's card showing it
// while the job waits, the jobs list and desktop notifications not asking a voter again, and the
// Designer's fields : a form's approval.required (written above one only) and a workflow approval
// node's required_approvals (Ascender's).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { approvalProgress } from '@/lib/approvalProgress';
import { mayDecide, mayApprove } from '@/lib/jobNotifications';
import { approversOf, editAddNode, editNode, workflowFileOf } from '@/config/workflowFile';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];
const boss = { username: 'boss', type: 'local', roles: ['approvers'] };

describe('how far an approval is', () => {
  const job = (approval, votes = []) => ({ approval, votes });

  it('counts the distinct approvers of the current round only', () => {
    const p = approvalProgress(
      job({ round: 'r2', required: 3 }, [
        { round: 'r1', user: 'chief', user_type: 'local', vote: 'approve' },
        { round: 'r2', user: 'chief', user_type: 'local', vote: 'approve' },
        { round: 'r2', user: 'chief', user_type: 'ldap', vote: 'approve' },
      ]),
      boss,
    );
    expect(p).toEqual({ approvals: 2, required: 3, voted: false, mine: null, expires: null, timedOut: null });
  });

  it("knows the user's own vote, and reads the approval as the list sends it", () => {
    const p = approvalProgress(
      job(JSON.stringify({ round: 'r', required: 2 }), [
        { round: 'r', user: 'boss', user_type: 'local', vote: 'approve' },
      ]),
      boss,
    );
    expect(p).toMatchObject({ approvals: 1, required: 2, voted: true, mine: 'approve' });
  });

  it('needs one approver when it does not say', () => {
    expect(approvalProgress(job({ required: 0 }), boss).required).toBe(1);
    expect(approvalProgress(job('not json'), boss).required).toBe(1);
  });
});

describe('who already voted is asked no more', () => {
  it('the list marks it (voted) : no review, no notification', () => {
    const waiting = { approval: JSON.stringify({ roles: ['approvers'] }), user: 'owner', user_type: 'local' };
    expect(mayDecide(waiting, boss)).toBe(true);
    expect(mayDecide({ ...waiting, voted: true }, boss)).toBe(false);
    expect(mayApprove({ ...waiting, voted: true }, boss)).toBe(false);
  });

  it('the review says so and holds back the comment and the buttons', () => {
    const page = read('src/pages/jobs.vue');
    expect(page).toMatch(
      /v-else-if="reviewProgress\?\.voted" class="alert alert-info mb-3">\{\{ t\('jobs\.youVoted'\) \}\}/,
    );
    expect(page).toMatch(/v-if="!reviewDecided && !reviewProgress\?\.voted" class="mt-3"/);
    expect(page.match(/:disabled="reviewDecided \|\| reviewProgress\?\.voted"/g)).toHaveLength(2);
    expect(page).toMatch(
      /v-if="reviewProgress\?\.required > 1"[\s\S]*?t\('jobs\.approvals'\)[\s\S]*?t\('jobs\.countOf', \{ n: reviewProgress\.approvals, total: reviewProgress\.required \}\)/,
    );
  });

  it("the job's card shows how many approved while it waits", () => {
    const facts = read('src/components/AppJobFacts.vue');
    expect(facts).toMatch(
      /v-if="!collapsed && \(votes\.length \|\| waitingQuorum \|\| timedOut \|\| stages\.length\)" class="af-job-votes"/,
    );
    expect(facts).toMatch(/t\('jobs\.countOf', \{ n: waitingQuorum\.approvals, total: waitingQuorum\.required \}\)/);
    // a pure module : the start-up screen draws the card without the app's state
    expect(facts).toMatch(/import \{ approvalProgress, approvalStages \} from '@\/lib\/approvalProgress';/);
    expect(read('src/lib/approvalProgress.js')).not.toMatch(/^import /m);
  });
});

describe('a workflow approval node', () => {
  const file = `controller_workflows:
  - name: wf
    related:
      workflow_nodes: []
`;

  it('gets required_approvals 1 when added, and keeps what is typed', () => {
    const { text } = editAddNode(file, 0, { identifier: 'gate', type: 'workflow_approval_template', name: 'Gate' });
    expect(text).toMatch(/required_approvals: 1/);
    const edited = editNode(text, 0, 'gate', 'required_approvals', '3');
    expect(workflowFileOf(edited).workflows[0].nodes[0].required_approvals).toBe('3');
  });

  it('a count that is not one is one', () => {
    expect(approversOf('0')).toBe(1);
    expect(approversOf('2.5')).toBe(1);
    expect(approversOf('abc')).toBe(1);
    expect(approversOf('4')).toBe(4);
  });

  it('loses it when it runs something else', () => {
    const { text } = editAddNode(file, 0, { identifier: 'gate', type: 'workflow_approval_template', name: 'Gate' });
    expect(editNode(text, 0, 'gate', 'type', 'job_template')).not.toMatch(/required_approvals/);
  });

  it('has its field beside the timeout', () => {
    const fields = read('src/components/AppWorkflowNodeFields.vue');
    expect(fields).toMatch(
      /t\('workflowEditor\.requiredApprovals'\)[\s\S]*?emit\('set', 'required_approvals', \$event\.target\.value\)/,
    );
  });
});

describe("a form's approval", () => {
  it('writes required above one only', () => {
    const editor = read('src/components/AppFormVisualEditor.vue');
    expect(editor).toMatch(
      /setStageKey\(nested\('approval'\), i, 'required', approversField\(\$event\.target\.value\)\)/,
    );
    expect(editor).toMatch(/return Number\.isInteger\(n\) && n > 1 \? n : undefined;/);
  });
});

describe('the texts', () => {
  it('exist in every language, the hints sentences, the labels not, each on one line', async () => {
    for (const l of LANGS) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      for (const [label, hint] of [
        [m.workflowEditor.requiredApprovals, m.workflowEditor.requiredApprovalsHint],
        [m.designer.visualApprovalRequired, m.designer.visualApprovalRequiredHelp],
        [m.jobs.approvals, m.jobs.youVoted],
      ]) {
        expect(label, l).toBeTruthy();
        expect(label, l).not.toMatch(/[.。]$/);
        expect(hint, l).toMatch(/[.。]$/);
        expect(hint.length, `${l}: ${hint}`).toBeLessThanOrEqual(90);
      }
    }
  });
});
