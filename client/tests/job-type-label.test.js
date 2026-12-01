// A job's type as the jobs list and its badge show it : a playbook job is a Playbook (its stored
// job_type stays ansible, the form type's name), a template job the product it ran on.
import { describe, it, expect } from 'vitest';
import { jobTypeLabel, jobTypeName } from '@/lib/jobTypes';

describe('the job type shown', () => {
  it('a playbook job is a playbook, also without a type', () => {
    expect(jobTypeLabel({ job_type: 'ansible' })).toBe('playbook');
    expect(jobTypeLabel({})).toBe('playbook');
    expect(jobTypeName({ job_type: 'ansible' })).toBe('Playbook');
  });

  it('the others keep theirs', () => {
    expect(jobTypeLabel({ job_type: 'workflow' })).toBe('workflow');
    expect(jobTypeLabel({ job_type: 'awx', runner_kind: 'jenkins' })).toBe('jenkins');
    expect(jobTypeName({ job_type: 'awx', runner_kind: 'aap' })).toBe('AAP');
  });
});
