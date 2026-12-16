// Conditional links in the designer's Workflows section (#1534) : a node's condition_nodes
// (Ascender's) read as the server reads them, checked as the server checks them, edited on the
// YAML itself so comments and order stay, drawn as the jobs page draws Ascender's (amber, the
// condition on hovering the line) and followed by the dry run, which lets each conditional link
// match or not ; the editor asks the condition wherever a link is made or changed.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import YAML from 'yaml';
import {
  LINK_TYPES,
  workflowFileOf,
  workflowProblems,
  workflowGraph,
  editAddNode,
  editConditionLink,
  editLink,
  editUnlink,
  editRemoveNode,
  editNode,
  dryRun,
  linkKey,
  parentLinksOf,
} from '@/config/workflowFile';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(path.join(here, '../src', file), 'utf8');

// a release : build says where it goes, then one of two deploys runs
const RELEASE = `# the release
controller_workflows:
  - name: release
    related:
      workflow_nodes:
        - identifier: build
          unified_job_template: { name: build.yaml, type: job_template }
          related:
            success_nodes:
              - identifier: notify
            condition_nodes:
              # the production one
              - identifier: deploy-prod
                trigger: success
                artifact_key: target_env
                operator: eq
                expected_value: prod
              - identifier: deploy-test
                artifact_key: target_env
                operator: ne
                expected_value: prod
        - identifier: deploy-prod
          unified_job_template: { name: deploy-prod.yaml, type: job_template }
        - identifier: deploy-test
          unified_job_template: { name: deploy-test.yaml, type: job_template }
        - identifier: notify
          unified_job_template: { name: notify.yaml, type: job_template }
`;
const nodesOf = (text) => workflowFileOf(text).workflows[0].nodes;
const nodeOf = (text, id) => nodesOf(text).find((n) => n.identifier === id);
const problemsOf = (text) => workflowProblems(workflowFileOf(text)).map((p) => p.key);

describe('reading conditional links', () => {
  it('under related, each with its condition ; a trigger left out is success', () => {
    expect(nodeOf(RELEASE, 'build').conditions).toEqual([
      { to: 'deploy-prod', trigger: 'success', key: 'target_env', operator: 'eq', value: 'prod' },
      { to: 'deploy-test', trigger: 'success', key: 'target_env', operator: 'ne', value: 'prod' },
    ]);
    expect(nodeOf(RELEASE, 'notify').conditions).toEqual([]);
  });

  it('at the top of the node too ; typed values as the text the server reads', () => {
    const text = `controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
        condition_nodes:
          - { identifier: b, trigger: always, artifact_key: ok, expected_value: true }
          - { identifier: c, artifact_key: n, expected_value: [x, 1] }
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
      - identifier: c
        unified_job_template: { name: c.yaml, type: job_template }
`;
    expect(nodeOf(text, 'a').conditions).toEqual([
      { to: 'b', trigger: 'always', key: 'ok', operator: 'eq', value: 'true' },
      { to: 'c', trigger: 'success', key: 'n', operator: 'eq', value: '["x",1]' },
    ]);
  });

  it('the link types the editor offers : the three kinds, then on condition', () => {
    expect(LINK_TYPES).toEqual(['success', 'failure', 'always', 'condition']);
    expect(parentLinksOf(nodesOf(RELEASE)).get('deploy-prod')).toEqual([
      {
        from: 'build',
        to: 'deploy-prod',
        kind: 'condition',
        trigger: 'success',
        condition: { key: 'target_env', operator: 'eq', value: 'prod' },
      },
    ]);
  });
});

describe('what is wrong in them, as the server says it', () => {
  const two = (links) => `controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
${links}
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
`;

  it('nothing in a valid one', () => {
    expect(problemsOf(RELEASE)).toEqual([]);
  });

  it('a link to no node, no artifact key, an unknown trigger or operator', () => {
    expect(problemsOf(two('        condition_nodes: [{ identifier: zz, artifact_key: k }]'))).toEqual(['linkUnknown']);
    expect(problemsOf(two('        condition_nodes: [{ identifier: b }]'))).toEqual(['conditionNoKey']);
    expect(
      problemsOf(two('        condition_nodes: [{ identifier: b, artifact_key: k, trigger: maybe, operator: gt }]')),
    ).toEqual(['conditionBadTrigger', 'conditionBadOperator']);
  });

  it('the same child linked twice, and a loop through a conditional link', () => {
    expect(
      problemsOf(
        two(`        success_nodes: [{ identifier: b }]
        condition_nodes: [{ identifier: b, artifact_key: k }]`),
      ),
    ).toEqual(['linkTwice']);
    const loop = two('        condition_nodes: [{ identifier: b, artifact_key: k }]').replace(
      '{ name: b.yaml, type: job_template }\n',
      '{ name: b.yaml, type: job_template }\n        success_nodes: [{ identifier: a }]\n',
    );
    expect(problemsOf(loop)).toContain('loop');
  });
});

describe('their edits, on the YAML itself', () => {
  it('a conditional link added under related, the rest as written', () => {
    const text = editConditionLink(RELEASE, 0, 'deploy-prod', 'notify', {
      trigger: 'failure',
      artifact_key: 'rollback',
      operator: 'eq',
      expected_value: 'true',
    });
    expect(text.startsWith('# the release\n')).toBe(true);
    expect(text).toContain('# the production one');
    const data = YAML.parse(text);
    const node = data.controller_workflows[0].related.workflow_nodes[1];
    // a string, as Ascender keeps it : the server reads it as JSON first
    expect(node.related.condition_nodes).toEqual([
      { identifier: 'notify', trigger: 'failure', artifact_key: 'rollback', operator: 'eq', expected_value: 'true' },
    ]);
    expect(nodeOf(text, 'deploy-prod').conditions[0]).toMatchObject({
      to: 'notify',
      trigger: 'failure',
      value: 'true',
    });
  });

  it('one changed in place : only the key that changed, its comment kept', () => {
    const text = editConditionLink(RELEASE, 0, 'build', 'deploy-prod', {
      trigger: 'success',
      artifact_key: 'target_env',
      operator: 'eq',
      expected_value: 'production',
    });
    expect(text).toContain('# the production one');
    expect(text).toContain('expected_value: production');
    expect(nodeOf(text, 'build').conditions.map((c) => c.to)).toEqual(['deploy-prod', 'deploy-test']);
  });

  it('one link per pair : a conditional link replaces a plain one, and the other way round', () => {
    const conditional = editConditionLink(RELEASE, 0, 'build', 'notify', { artifact_key: 'notify' });
    expect(nodeOf(conditional, 'build').success).toEqual([]);
    expect(nodeOf(conditional, 'build').conditions.map((c) => c.to)).toContain('notify');
    const plain = editLink(RELEASE, 0, 'build', 'deploy-prod', 'always');
    expect(nodeOf(plain, 'build').always).toEqual(['deploy-prod']);
    expect(nodeOf(plain, 'build').conditions.map((c) => c.to)).toEqual(['deploy-test']);
  });

  it('unlinked, a node removed or renamed : its conditional links follow', () => {
    expect(nodeOf(editUnlink(RELEASE, 0, 'build', 'deploy-test'), 'build').conditions.map((c) => c.to)).toEqual([
      'deploy-prod',
    ]);
    expect(nodeOf(editRemoveNode(RELEASE, 0, 'deploy-prod'), 'build').conditions.map((c) => c.to)).toEqual([
      'deploy-test',
    ]);
    const renamed = editNode(RELEASE, 0, 'deploy-prod', 'identifier', 'prod');
    expect(nodeOf(renamed, 'build').conditions.map((c) => c.to)).toEqual(['prod', 'deploy-test']);
    expect(renamed).toContain('# the production one');
  });

  it('a new node after another on a condition', () => {
    const { text, identifier } = editAddNode(
      RELEASE,
      0,
      { identifier: 'rollback', type: 'job_template', name: 'rollback.yaml' },
      { identifier: 'deploy-prod', kind: 'condition', condition: { trigger: 'failure', artifact_key: 'changed' } },
    );
    expect(identifier).toBe('rollback');
    expect(nodeOf(text, 'deploy-prod').conditions).toEqual([
      { to: 'rollback', trigger: 'failure', key: 'changed', operator: 'eq', value: '' },
    ]);
  });
});

describe('the graph', () => {
  it('draws a conditional link with its trigger and condition, as the jobs page reads them', () => {
    const graph = workflowGraph(nodesOf(RELEASE));
    const link = graph.links.find((l) => l.to === 'deploy-test');
    expect(link).toMatchObject({
      from: 'build',
      kind: 'condition',
      trigger: 'success',
      condition: { key: 'target_env', operator: 'ne', value: 'prod' },
    });
    expect(typeof link.mx).toBe('number');
    expect(typeof link.my).toBe('number');
    // the deploys after build, in its next column
    const x = (id) => graph.nodes.find((n) => n.identifier === id).x;
    expect(x('deploy-prod')).toBeGreaterThan(x('build'));
  });
});

describe('the dry run', () => {
  const nodes = nodesOf(RELEASE);

  it('no condition matches until it is said to : the conditional children do not run', () => {
    const r = dryRun(nodes);
    expect(Object.fromEntries(r.status)).toMatchObject({
      build: 'successful',
      notify: 'successful',
      'deploy-prod': 'do_not_run',
      'deploy-test': 'do_not_run',
    });
    expect(r.fired.has(linkKey('build', 'notify'))).toBe(true);
    expect(r.fired.has(linkKey('build', 'deploy-prod'))).toBe(false);
  });

  it('a link said to match runs its child, and is lit', () => {
    const r = dryRun(nodes, new Set(), new Set([linkKey('build', 'deploy-prod')]));
    expect(r.status.get('deploy-prod')).toBe('successful');
    expect(r.status.get('deploy-test')).toBe('do_not_run');
    expect(r.fired.has(linkKey('build', 'deploy-prod'))).toBe(true);
  });

  it("a match does not take a link its parent's outcome does not : build failed", () => {
    const r = dryRun(nodes, new Set(['build']), new Set([linkKey('build', 'deploy-prod')]));
    expect(r.status.get('deploy-prod')).toBe('do_not_run');
    expect(r.failed).toBe(true);
  });

  it('a failure is handled by a conditional failure link only when it matches', () => {
    const text = editConditionLink(RELEASE, 0, 'deploy-prod', 'notify', { trigger: 'failure', artifact_key: 'k' });
    const n = nodesOf(text);
    const prod = linkKey('build', 'deploy-prod');
    const rollback = linkKey('deploy-prod', 'notify');
    expect(dryRun(n, new Set(['deploy-prod']), new Set([prod])).failed).toBe(true);
    expect(dryRun(n, new Set(['deploy-prod']), new Set([prod, rollback])).failed).toBe(false);
  });
});

describe('the editor', () => {
  const editor = read('components/AppWorkflowEditor.vue');
  const jobs = read('components/AppAwxWorkflow.vue');

  it('draws the links in the colours the jobs page draws them, a conditional one amber', () => {
    expect(editor).toContain("import { LINK_COLORS, conditionLinkText } from '@/lib/workflowEdges';");
    expect(editor).not.toMatch(/const LINK_COLORS = \{/);
    expect(editor).toMatch(/v-if="hasConditions\(wi\)" class="af-wf-legend"/);
    expect(editor).toContain("{{ t('workflow.conditional') }}");
  });

  it("shows a conditional link's condition on hovering its line, with the jobs page's card", () => {
    expect(editor).toContain('@mouseenter="hoverLink(wi, l)"');
    expect(editor).toContain('@mouseleave="hoverLink(wi, null)"');
    expect(editor).toMatch(/<AppWorkflowLinkCard\s/);
    expect(jobs).toMatch(/<AppWorkflowLinkCard\s/);
    // the card is no longer drawn by the jobs page itself
    expect(jobs).not.toContain('LINK_CARD_H');
  });

  it('asks the condition wherever a link is made or changed', () => {
    expect(editor.match(/<AppWorkflowConditionFields\b/g)).toHaveLength(3);
    expect(editor.match(/v-for="kind in LINK_TYPES"/g).length).toBeGreaterThanOrEqual(4);
  });

  it("lets the preview's conditional links match or not, a click on them", () => {
    expect(editor).toContain('@click="preview ? toggleMatch(wi, l) : selectLink(wi, l)"');
    expect(editor).toContain("t(isMatching(wi, l) ? 'workflowEditor.matches' : 'workflowEditor.noMatch')");
  });

  it('says its texts in every language', async () => {
    const keys = [
      'kinds.condition',
      'trigger',
      'operator',
      'operators.eq',
      'operators.ne',
      'artifactKey',
      'artifactKeyHint',
      'expectedValue',
      'expectedValueHint',
      'matches',
      'noMatch',
      'previewHintConditions',
      'problems.conditionNoKey',
      'problems.conditionBadTrigger',
      'problems.conditionBadOperator',
      'problems.linkTwice',
    ];
    for (const lang of ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl']) {
      const messages = (await import(`../src/locales/${lang}.js`)).default.workflowEditor;
      for (const key of keys) {
        const value = key.split('.').reduce((o, k) => o?.[k], messages);
        expect(value, `${lang} ${key}`).toBeTruthy();
      }
    }
  });
});
