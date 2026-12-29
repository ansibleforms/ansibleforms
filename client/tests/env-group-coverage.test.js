// Every environment variable must be claimed by exactly one tab of Settings > General and Security.
//
// This test exists because the 'Other' catch-all was removed. While it was there, a
// variable matching no group still appeared - untidily, but editable. Without it the
// grouping is exhaustive by assumption, and a variable that matches nothing is simply not
// rendered: no tab shows it, no warning is logged, and the only way to set it is to edit
// persistent/.env by hand. Adding a variable to help.yaml and forgetting to add it to a
// group here is a one-line mistake with a completely silent outcome.
//
// help.yaml is the single source of truth for which variables exist (Helpers.envAllowedOptions
// and the whole tab rendering read it), so it is the right side to enumerate from.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';
import { ENV_GROUPS, envInGroup } from '@/config/envGroups';
import { settingsTabs } from '@/config/settingsTabs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '../..');

/** Every environment variable documented in help.yaml. */
function documentedVariables() {
  const doc = yaml.parse(readFileSync(path.join(repoRoot, 'server/help.yaml'), 'utf8'));
  const section = doc.find((s) => s.link === 'environment-variable');
  expect(section, 'the environment-variable section moved in help.yaml').toBeTruthy();
  return section.items.map((i) => i.name);
}

/** The tabs of every page, each { page, key, exact, prefix, except }. */
const groups = Object.entries(ENV_GROUPS).flatMap(([page, list]) => list.map((g) => ({ ...g, page })));

/** The exclusion regex, read from the server (the page shows what it says) rather than restated. */
function ownedElsewhere() {
  const src = readFileSync(path.join(repoRoot, 'server/src/lib/envSettings.js'), 'utf8');
  const m = /export const OWNED_ELSEWHERE =\s*\/(.+?)\/;/.exec(src);
  expect(m, 'OWNED_ELSEWHERE moved').toBeTruthy();
  return new RegExp(m[1]);
}

const groupsOf = (list, name) => list.filter((g) => envInGroup(g, name)).map((g) => g.key);

describe('the environment settings tabs', () => {
  const variables = documentedVariables();
  const owned = ownedElsewhere();

  it('parsed both sides, so the assertions below are not vacuous', () => {
    expect(variables.length).toBeGreaterThan(50);
    expect(groups.length).toBeGreaterThan(8);
    expect(groups.every((g) => g.exact?.length || g.prefix?.length)).toBe(true);
  });

  it('has no Other catch-all left', () => {
    const src = readFileSync(path.join(repoRoot, 'client/src/components/AppEnvSettings.vue'), 'utf8');
    expect(src).not.toContain('envGroupOther');
    expect(groups.map((g) => g.key)).not.toContain('other');
  });

  it('shows every documented variable on some tab', () => {
    const orphans = variables.filter((n) => !owned.test(n) && groupsOf(groups, n).length === 0);
    expect(
      orphans,
      'these match no tab, so they are not rendered anywhere and cannot be edited from the UI: ' + orphans.join(', '),
    ).toEqual([]);
  });

  it('claims each variable exactly once, so none is hidden by an earlier tab', () => {
    // the first matching group wins and marks the name as taken, so a second claim is
    // dead configuration that silently never applies
    const doubled = variables
      .filter((n) => !owned.test(n))
      .map((n) => ({ n, keys: groupsOf(groups, n) }))
      .filter((x) => x.keys.length > 1);
    expect(
      doubled,
      'claimed by more than one tab: ' + doubled.map((x) => `${x.n} (${x.keys.join(', ')})`).join('; '),
    ).toEqual([]);
  });

  it('has each tab once in the pages, under the keys their labels have', () => {
    const keys = groups.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [page, list] of Object.entries(ENV_GROUPS)) {
      expect(settingsTabs(page, (k) => k).map((x) => x.key)).toEqual(list.map((g) => g.key));
    }
  });

  it('names only documented variables on Jobs and Security', () => {
    expect(
      [...ENV_GROUPS.jobs, ...ENV_GROUPS.security].flatMap((g) => g.exact).filter((n) => !variables.includes(n)),
    ).toEqual([]);
  });

  it('keeps the two former Other variables with the feature they serve', () => {
    expect(groupsOf(groups, 'FORMS_STAGING_PATH')).toEqual(['folders']);
    expect(groupsOf(groups, 'BACKUP_COMMAND_TIMEOUT_SECONDS')).toEqual(['backups']);
  });

  it("has each system task's setting on the tab its link opens", () => {
    const src = readFileSync(path.join(repoRoot, 'server/src/lib/systemTasks.js'), 'utf8');
    const tabs = Object.fromEntries([...src.matchAll(/^const (\w+_TAB) = '(.+)';$/gm)].map((m) => [m[1], m[2]]));
    const settings = [...src.matchAll(/setting: \{ env: '(\w+)'.*tab: (\w+) \}/g)];
    expect(settings.length).toBeGreaterThan(4);
    for (const [, name, tab] of settings) {
      const [page, key] = tabs[tab].split('/');
      expect(groupsOf(ENV_GROUPS[page], name), name).toEqual([key]);
    }
  });

  it('shows the config seed on Server, and no Configuration tab', () => {
    expect(groupsOf(groups, 'CONFIG_SEED_PATH')).toEqual(['server']);
    expect(groups.map((g) => g.key)).not.toContain('configuration');
  });

  it("shows the roles folder with the other Designer folders, and none of config.yaml's", () => {
    expect(groupsOf(groups, 'ROLES_PATH')).toEqual(['folders']);
    // deprecated since 7.11.0, read until 8.0
    for (const n of ['CONFIG_PATH', 'ENABLE_CONFIG_IN_DATABASE']) {
      expect(owned.test(n), n).toBe(true);
      expect(groupsOf(groups, n), n).toEqual([]);
    }
  });

  it('does not claim a variable that belongs to another page', () => {
    // VAULT_* have their own page, BASE_URL is reported on Status - claiming either here
    // would put an uneditable or duplicated field back on this page
    for (const n of variables.filter((x) => owned.test(x))) {
      expect(groupsOf(groups, n), `${n} is owned elsewhere but claimed by a tab`).toEqual([]);
    }
  });
});
