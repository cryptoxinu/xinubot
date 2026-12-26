import { type Send, writeIssue } from './issue.ts';
import { readList } from './list.ts';

// The one job of the upkeep that may write. It has no package, and takes nothing from the look but the list.
const { FOUND = '', GITHUB_REPOSITORY = '', GITHUB_TOKEN = '' } = process.env;
if (!/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY)) throw new Error('GITHUB_REPOSITORY names no repository');

const send: Send = async (method, path, body) => {
  const answer = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${GITHUB_TOKEN}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!answer.ok) throw new Error(`GitHub said ${String(answer.status)} to ${method}`);
  return answer.json();
};
console.log(`upkeep: ${await writeIssue(send, readList(FOUND))}`);
