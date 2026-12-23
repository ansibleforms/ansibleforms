// Names the contributors in the changelog of the open release pull request (release.yml, after
// release-please) : a line whose commit came with a pull request of someone who is not an owner
// of the project ends with ", **thanks to @them**", in bold, after the link of the commit.
//
//   GH_TOKEN=... REPO=owner/name BRANCH=main node .github/scripts/credit-contributors.mjs
//
// release-please writes the changelog again at every merge, without the names, so this runs after
// it each time. The names go in both places it keeps the text : CHANGELOG.md on the branch of the
// pull request, and the description of the pull request, which becomes the notes of the release.
import { pathToFileURL } from 'node:url';

const FILE = 'CHANGELOG.md';
// an owner's former account, no owner of its own
const NEVER = ['ansibleguy76'];

// a line of the changelog, ending with the link of its commit
const COMMIT_LINE = /^\* .*\(\[[0-9a-f]{7,40}\]\(https:\/\/[^)\s]+\/commit\/([0-9a-f]{40})\)\)$/;

// ===============================================================
// The text
// ===============================================================

/**
 * The newest version's section of a changelog, and what is around it.
 *
 * Args:
 *   text (string): the changelog.
 *
 * Returns:
 *   string[]: what is before the section, the section, what is after it.
 */
export function newestSection(text) {
  const [first, second] = [...text.matchAll(/^## \[/gm)].map((m) => m.index);
  if (first === undefined) return [text, '', ''];
  return [text.slice(0, first), text.slice(first, second), second === undefined ? '' : text.slice(second)];
}

/**
 * The commits a text's lines link to, those already with a name left out.
 *
 * Args:
 *   text (string): lines of the changelog.
 *
 * Returns:
 *   string[]: the commits, each once.
 */
export function commitsOf(text) {
  const found = text.split('\n').map((line) => line.trimEnd().match(COMMIT_LINE)?.[1]);
  return [...new Set(found.filter(Boolean))];
}

/**
 * A text with the contributor of each line named at its end. A line with a name already is left as
 * it is, so running it twice changes nothing.
 *
 * Args:
 *   text (string): lines of the changelog.
 *   contributors (Map): the login of the contributor of a commit, none for an owner's.
 *
 * Returns:
 *   string: the text.
 */
export function credit(text, contributors) {
  return text
    .split('\n')
    .map((line) => {
      const login = contributors.get(line.trimEnd().match(COMMIT_LINE)?.[1]);
      return login ? `${line.trimEnd()}, **thanks to [@${login}](https://github.com/${login})**` : line;
    })
    .join('\n');
}

// ===============================================================
// GitHub
// ===============================================================

/**
 * Asks GitHub's API.
 *
 * Args:
 *   path (string): the path, from the root of the API.
 *   method (string): the HTTP method.
 *   body (object): what is sent, if anything.
 *
 * Returns:
 *   Promise<object>: the answer.
 *
 * Raises:
 *   Error: GitHub refused, or answered a GraphQL request with errors.
 */
async function api(path, method = 'GET', body = undefined) {
  const res = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.errors) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data.errors ?? data.message)}`);
  return data;
}

/**
 * Who to thank for each commit : the author of its pull request, unless a bot or an owner.
 *
 * Args:
 *   repo (string): the repository, owner/name.
 *   commits (string[]): the commits.
 *
 * Returns:
 *   Promise<Map>: the login of each commit that has one.
 */
async function contributorsOf(repo, commits) {
  const owners = new Map();
  const isOwner = async (login) => {
    if (!owners.has(login)) {
      const { permission } = await api(`repos/${repo}/collaborators/${login}/permission`);
      owners.set(login, permission === 'admin');
    }
    return owners.get(login);
  };
  const found = new Map();
  for (const sha of commits) {
    const pulls = await api(`repos/${repo}/commits/${sha}/pulls`);
    const user = pulls.find((pull) => pull.merge_commit_sha === sha)?.user;
    if (!user || user.type !== 'User' || NEVER.includes(user.login.toLowerCase())) continue;
    if (!(await isOwner(user.login))) found.set(sha, user.login);
  }
  return found;
}

/**
 * Names the contributors in the open release pull request of a branch, if there is one.
 *
 * Args:
 *   repo (string): the repository, owner/name.
 *   base (string): the branch released.
 */
async function main(repo, base) {
  const branch = `release-please--branches--${base}`;
  const head = encodeURIComponent(`${repo.split('/')[0]}:${branch}`);
  const [pull] = await api(`repos/${repo}/pulls?state=open&base=${encodeURIComponent(base)}&head=${head}`);
  if (!pull) return console.log('No release pull request is open');

  const file = await api(`repos/${repo}/contents/${FILE}?ref=${pull.head.sha}`, 'GET');
  // a file over 1 MB comes without its content
  if (file.encoding !== 'base64') throw new Error(`${FILE} is too large to be read`);
  const [before, section, after] = newestSection(Buffer.from(file.content, 'base64').toString('utf8'));
  const body = pull.body ?? '';
  const contributors = await contributorsOf(repo, commitsOf(`${section}\n${body}`));

  const named = credit(section, contributors);
  if (named !== section) {
    // through the API, so the commit is signed (Verified), and only on the commit that was read
    await api('graphql', 'POST', {
      query: 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
      variables: {
        input: {
          branch: { repositoryNameWithOwner: repo, branchName: branch },
          expectedHeadOid: pull.head.sha,
          message: { headline: 'chore: name the contributors in the changelog' },
          fileChanges: {
            additions: [{ path: FILE, contents: Buffer.from(before + named + after).toString('base64') }],
          },
        },
      },
    });
  }
  const text = credit(body, contributors);
  if (text !== body) await api(`repos/${repo}/pulls/${pull.number}`, 'PATCH', { body: text });
  console.log(`#${pull.number}: ${[...new Set(contributors.values())].join(', ') || 'no contributor to name'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.env.REPO, process.env.BRANCH);
