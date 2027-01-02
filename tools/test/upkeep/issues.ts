import assert from 'node:assert/strict';
import type { Issue, Send } from '../../src/upkeep/issue.ts';

/** The issues of a repository, as far as this uses them. */
export function issues(there: (Issue & { body?: string })[] = []): {
  send: Send;
  there: typeof there;
  sent: string[];
} {
  const sent: string[] = [];
  const send: Send = (method, path, body) => {
    sent.push(`${method} ${path.split('?')[0] ?? ''}`);
    if (method === 'GET') return Promise.resolve(there);
    const one = there.find((i) => path === `issues/${i.number}`);
    if (method === 'PATCH') return Promise.resolve(Object.assign(one ?? assert.fail(path), body));
    const made = { number: there.length + 1, state: 'open', user: { login: 'github-actions[bot]' } };
    there.push({ ...made, ...(body as { title: string }) });
    return Promise.resolve({});
  };
  return { send, there, sent };
}
