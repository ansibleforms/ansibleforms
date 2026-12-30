// The approval vote trail on the client : the review dialog takes an optional comment and sends it
// with the approve or the reject ; the job's card lists the votes on its approvals under its facts,
// who, which way, when and what they said, the approval's title beside each when the job waited
// more than once. Its texts exist in every language, the hint a sentence, the labels not.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, '..', p), 'utf8');
const jobs = read('src/pages/jobs.vue');
const facts = read('src/components/AppJobFacts.vue');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

describe('the review dialog', () => {
  it('asks a comment, label above its field, a left icon, its help under it', () => {
    const dialog = jobs.slice(jobs.indexOf('<BsModal v-if="reviewJob"'));
    expect(dialog).toMatch(
      /<label for="af-review-comment" class="form-label fw-bold">\{\{ t\('jobs\.voteComment'\) \}\}<\/label>\s*<div class="input-group">\s*<span class="input-group-text text-gray-500"><FaIcon :fixedwidth="true" icon="comment" \/><\/span>\s*<textarea id="af-review-comment" v-model="reviewComment"/,
    );
    expect(dialog).toMatch(/<div class="form-text">\{\{ t\('jobs\.voteCommentHint'\) \}\}<\/div>/);
  });

  it('starts empty for each review, and sends the comment with the decision', () => {
    expect(jobs).toMatch(/reviewComment\.value = '';\s*reviewDecided\.value = false;\s*reviewJob\.value = \{/);
    expect(jobs).toMatch(
      /const comment = reviewComment\.value;[\s\S]*?approveJob\(id, comment\);\s*else await rejectJob\(id, comment\);/,
    );
    expect(jobs).toMatch(/jobAction\(id, 'approve', 'post', '\/approve', voteBody\(comment\)\)/);
    expect(jobs).toMatch(/jobAction\(id, 'reject', 'post', '\/reject', voteBody\(comment\)\)/);
    // no comment typed : no body field
    expect(jobs).toMatch(/return comment && comment\.trim\(\) \? \{ comment \} : \{\};/);
  });
});

describe("the job's votes", () => {
  it('lists them under the facts, folded with them', () => {
    expect(facts.indexOf('class="af-job-votes"')).toBeGreaterThan(facts.indexOf('</dl>'));
    expect(facts).toMatch(
      /v-if="!collapsed && \(votes\.length \|\| waitingQuorum \|\| timedOut \|\| stages\.length\)" class="af-job-votes"/,
    );
  });

  it('shows who, which way, when and the comment ; the title only when the job waited more than once', () => {
    const block = facts.slice(facts.indexOf('class="af-job-votes"'));
    expect(block).toMatch(/\{\{ v\.user \}\}/);
    expect(block).toMatch(/t\('jobs\.voteApproved'\) : t\('jobs\.voteRejected'\)/);
    expect(block).toMatch(/formatTime\(v\.created_at\)/);
    expect(block).toMatch(/v-if="v\.comment" class="af-job-vote-comment">\{\{ v\.comment \}\}/);
    expect(block).toMatch(/v-if="severalApprovals && v\.title"/);
    expect(facts).toMatch(/new Set\(votes\.value\.map\(\(v\) => v\.round\)\)\.size > 1/);
  });

  it('keeps a comment as typed, its line breaks too', () => {
    expect(read('src/styles/jobFacts.scss')).toMatch(/\.af-job-vote-comment \{[^}]*white-space: pre-line;/);
  });
});

describe('the texts', () => {
  it('exist in every language, the hint a sentence and the labels not', async () => {
    for (const l of LANGS) {
      const { default: m } = await import(`../src/locales/${l}.js`);
      for (const key of ['voteComment', 'voteCommentHint', 'votes', 'voteApproved', 'voteRejected']) {
        expect(m.jobs[key], `${l} ${key}`).toBeTruthy();
      }
      expect(m.jobs.voteCommentHint, l).toMatch(/[.。]$/);
      for (const key of ['voteComment', 'votes', 'voteApproved', 'voteRejected']) {
        expect(m.jobs[key], `${l} ${key}`).not.toMatch(/[.。]$/);
      }
      // a field's help fits one line in a dialog
      expect(m.jobs.voteCommentHint.length, l).toBeLessThanOrEqual(90);
    }
  });
});
