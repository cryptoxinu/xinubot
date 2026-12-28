import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { XinuError } from '../../src/errors.ts';
import type { GitWish } from '../../src/mcp/extensions/git/address.ts';
import { GitFetcher, SILENT_MS, WHOLE_MS } from '../../src/mcp/extensions/git/fetch.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Http } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { scratch } from '../support/fake-network.ts';
import { type Answer, redirect, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { HELLO, answer, blob, commit, greeting, lines, nameOf, packOf, packed, tree } from './git-web.ts';

const AT = 'example.com/someone/garden';
const [REFS, FILES] = [`${AT}/info/refs`, `${AT}/git-upload-pack`];
const file = blob('---\nname: small\n---\nDo it.\n');
const root = tree(['100644', 'SKILL.md', nameOf(file)]);
const top = commit(root);
const PACK = packed(packOf([top, root, file]));

async function lab(t: TestContext) {
  const web = await startFixtureWeb(t);
  const clock = new FakeClock();
  const log = new EgressLog({ path: join(scratch(t), 'egress.jsonl'), clock, room: () => undefined });
  t.after(() => log.close());
  const dialer = new Dialer({ net: web.net, clock, log, paused: () => false });
  const git = new GitFetcher(new Http({ dialer: () => dialer, clock, ca: web.ca }), clock);
  /** How it has ended: with `ready`, or with the code and the words of what went wrong. */
  const begin = (more: Partial<GitWish> = { commit: nameOf(top) }): { end: string | null } => {
    const it: { end: string | null } = { end: null };
    void git.fetch({ url: `https://${AT}`, ...more }, t.signal).then(
      () => (it.end = 'ready'),
      (e: unknown) => (it.end = e instanceof XinuError ? `${e.code}: ${e.message}` : 'another fault'),
    );
    return it;
  };
  return { web, clock, begin };
}

test('git.packing: an answer that is packed once more is asked for nowhere and read nowhere', async (t) => {
  const { web, begin } = await lab(t);
  const again = (a: Answer): Answer => ({
    ...{ ...a, body: gzipSync(Buffer.from(a.body ?? '')), headers: { 'content-encoding': 'gzip' } },
  });
  const ends = async (): Promise<string> => {
    const it = begin();
    await until('it has ended', () => it.end !== null);
    return it.end ?? '';
  };
  web.set(REFS, greeting(HELLO));
  web.set(FILES, answer(PACK));
  assert.equal(await ends(), 'ready');
  assert.deepEqual([...new Set(web.asked.map((a) => a.headers['accept-encoding']))], ['identity']);
  web.set(FILES, again(answer(PACK)));
  assert.match(await ends(), /^tool_failed: .*as git does/);
  web.set(FILES, answer(PACK));
  web.set(REFS, again(greeting(HELLO)));
  assert.match(await ends(), /^tool_failed: .*as git does/);
});

test('git.deadline: a server that says nothing for 30 seconds is given up, at the first word and in the middle', async (t) => {
  const { web, clock, begin } = await lab(t);
  for (const [path, stalled] of [
    [REFS, { ...greeting(HELLO), stall: 'start' }],
    [FILES, { ...answer(PACK), stall: 'middle' }],
  ] as const) {
    web.set(REFS, greeting(HELLO));
    web.set(path, stalled);
    const asked = web.hits(path);
    const it = begin();
    await until('it is asked', () => web.hits(path) > asked);
    // The half that has come starts that time anew.
    await clock.advance(SILENT_MS - 1);
    await clock.advance(SILENT_MS + 1);
    await until('it is given up', () => it.end !== null, 5000);
    assert.match(it.end ?? '', /^timeout: /);
  }
});

test('git.deadline: one limit of two minutes holds for the greeting, the look-up and the files together', async (t) => {
  const { web, clock, begin } = await lab(t);
  // Each answer comes in time, and all of them do not.
  const slow = (a: Answer) => async (): Promise<Answer> => {
    await clock.advance(SILENT_MS - 1000);
    return a;
  };
  web.set(REFS, slow(redirect('https://example.com/elsewhere')));
  web.set(`${AT}.git/info/refs`, slow(greeting(HELLO)));
  let isAskedForFiles = false;
  web.set(`${AT}.git/git-upload-pack`, async (_, asked) => {
    if (asked.body.includes('command=ls-refs'))
      return await slow(answer(lines(`${nameOf(top)} refs/heads/main\n`)))();
    await clock.advance(SILENT_MS - 1000);
    isAskedForFiles = true;
    return { ...answer(PACK), stall: 'middle' };
  });
  const it = begin({ version: 'main' });
  await until('the files are asked for', () => isAskedForFiles);
  // The first half of them has come: from here on the server has all of its 30 seconds.
  await until('half of them is there', () => clock.due.includes(SILENT_MS));
  const left = WHOLE_MS - 4 * (SILENT_MS - 1000);
  await clock.advance(left - 1);
  assert.equal(it.end, null);
  await clock.advance(1);
  await until('it is given up', () => it.end !== null, 5000);
  assert.match(it.end ?? '', /^timeout: .*two minutes/);
});
