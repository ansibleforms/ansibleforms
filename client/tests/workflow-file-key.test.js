// A workflow file lists its workflows under controller_workflows (what a new file gives) or
// workflow_job_templates (AWX's export, the files of before) : config/workflowFile.js reads and
// edits either under the key the file gives (workflowsKeyOf), never adding the other one, and a
// file giving both is a problem the editor shows (the server refuses to save it).
import { describe, it, expect } from 'vitest';
import YAML from 'yaml';
import {
  WORKFLOWS_KEYS,
  NEW_WORKFLOWS_KEY,
  workflowsKeyOf,
  workflowFileOf,
  workflowProblems,
  isWorkflowFile,
  workflowSkeleton,
  editAddWorkflow,
  editWorkflow,
  editRemoveWorkflow,
  editAddNode,
  editLink,
} from '@/config/workflowFile';

// one workflow of two nodes linked on success, under the key given
const file = (key, name = 'deploy') => `${key}:
  - name: ${name}
    related:
      workflow_nodes:
        - identifier: build
          unified_job_template: { name: build.yaml, type: job_template }
          related: { success_nodes: [{ identifier: deploy }] }
        - identifier: deploy
          unified_job_template: { name: deploy.yaml, type: job_template }
`;

describe('a workflow file key', () => {
  it('is controller_workflows for a new file, workflow_job_templates still read', () => {
    expect(WORKFLOWS_KEYS).toEqual(['controller_workflows', 'workflow_job_templates']);
    expect(NEW_WORKFLOWS_KEY).toBe('controller_workflows');
    expect(Object.keys(YAML.parse(workflowSkeleton('x')))).toEqual(['controller_workflows']);
  });

  it('is the one the file gives, else the new default', () => {
    expect(workflowsKeyOf(YAML.parseDocument(file('controller_workflows')))).toBe('controller_workflows');
    expect(workflowsKeyOf(YAML.parseDocument(file('workflow_job_templates')))).toBe('workflow_job_templates');
    expect(workflowsKeyOf(YAML.parseDocument(''))).toBe('controller_workflows');
    expect(workflowsKeyOf(YAML.parseDocument('foo: bar'))).toBe('controller_workflows');
  });

  it('makes a workflow file either way', () => {
    expect(isWorkflowFile(file('controller_workflows'))).toBe(true);
    expect(isWorkflowFile(file('workflow_job_templates'))).toBe(true);
    expect(isWorkflowFile('foo: bar')).toBe(false);
  });
});

describe('a controller_workflows file', () => {
  it('is read as the workflow_job_templates one', () => {
    const strip = (f) => ({ ...f, workflows: f.workflows.map(({ name: _name, ...rest }) => rest) });
    const read = workflowFileOf(file('controller_workflows', 'new-style'));
    expect(read.kind).toBe('workflows');
    expect(read.workflows.map((w) => w.name)).toEqual(['new-style']);
    expect(read.workflows[0].nodes.map((n) => n.identifier)).toEqual(['build', 'deploy']);
    expect(strip(read)).toEqual(strip(workflowFileOf(file('workflow_job_templates', 'old-style'))));
    expect(workflowProblems(read, {})).toEqual([]);
  });

  it('is edited under its own key, the old key never added', () => {
    let text = file('controller_workflows');
    const added = editAddWorkflow(text, 'second');
    expect(added.index).toBe(1);
    text = editWorkflow(added.text, 0, 'name', 'renamed');
    text = editAddNode(text, 1, { identifier: 'run', type: 'workflow_job_template', name: 'renamed' }).text;
    text = editLink(text, 0, 'deploy', 'build', 'always');
    const data = YAML.parse(text);
    expect(Object.keys(data)).toEqual(['controller_workflows']);
    expect(data.controller_workflows.map((w) => w.name)).toEqual(['renamed', 'second']);
    expect(data.controller_workflows[1].related.workflow_nodes[0].unified_job_template.name).toBe('renamed');
    expect(Object.keys(YAML.parse(editRemoveWorkflow(text, 1)))).toEqual(['controller_workflows']);
  });
});

describe('a workflow_job_templates file', () => {
  it('is still edited under its own key', () => {
    const added = editAddWorkflow(file('workflow_job_templates'), 'second');
    const data = YAML.parse(editWorkflow(added.text, 0, 'description', 'kept'));
    expect(Object.keys(data)).toEqual(['workflow_job_templates']);
    expect(data.workflow_job_templates.map((w) => w.name)).toEqual(['deploy', 'second']);
    expect(data.workflow_job_templates[0].description).toBe('kept');
  });
});

describe('a file giving both keys', () => {
  const both = file('controller_workflows', 'a') + file('workflow_job_templates', 'b');

  it('is a problem naming both, on the second key line', () => {
    const read = workflowFileOf(both);
    expect(read.bothKeys).toBe(true);
    expect(read.bothKeysLine).toBe(10);
    const problems = workflowProblems(read, {});
    expect(problems).toEqual([
      { key: 'bothKeys', values: { first: 'controller_workflows', second: 'workflow_job_templates' }, line: 10 },
    ]);
  });

  it('reads and edits the controller_workflows one', () => {
    expect(workflowFileOf(both).workflows.map((w) => w.name)).toEqual(['a']);
    const data = YAML.parse(editWorkflow(both, 0, 'name', 'a2'));
    expect(data.controller_workflows[0].name).toBe('a2');
    expect(data.workflow_job_templates[0].name).toBe('b');
  });
});
