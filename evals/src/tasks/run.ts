import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import type { Browser } from '../../../daemon/src/browser/service.ts';
import { testChrome } from '../../../daemon/test/support/browser-lab.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { DrawnTask, InChrome, Outcome, Trace } from './task.ts';

const parsed = (v: unknown): unknown => JSON.parse(String(v));

const filesIn = (folder: string): Record<string, string> =>
  Object.fromEntries(
    (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }) : [])
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .map((path) => [relative(folder, path), sha256Hex(readFileSync(path))]),
  );
/** What the owner has signed and connected for the browser of this world. */
function putInChrome(d: WholeDaemon, { settings = {}, accounts = [] }: InChrome): void {
  d.store.tx((tx) => {
    for (const { id, label, origin } of accounts)
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, origin_url, created_at)
         VALUES (?, 'personal', 'site', ?, 'ok', 0, 1, 1, 1, '{}', ?, 0)`,
      ).run([id, label, origin]);
    for (const [key, value] of Object.entries(settings))
      signed(tx, { kind: 'thing_setting', key, value, at: Date.now() });
  });
}

/** Plays one trace of a task on the daemon that ships, in a world of its own, and tells what became of it. */
export async function runTask(t: TestContext, task: DrawnTask, trace: Trace): Promise<Outcome> {
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds);
  task.world(web);
  const seen = (): string => textOf(d.script.seen.at(-1));
  const traces = typeof task.traces === 'function' ? task.traces(seen) : task.traces;
  const { chrome } = task;
  const d: WholeDaemon = await wholeDaemon(t, traces[trace === 'missing_tool' ? 'golden' : trace], {
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    ...(trace === 'missing_tool' ? { without: chrome === undefined ? ['web', 'browser'] : ['browser'] } : {}),
    ...(chrome === undefined ? {} : { browser: testChrome(web) }),
  });
  if (chrome !== undefined) putInChrome(d, chrome);
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));

  const threadId = await d.thread();
  const blocks: MessageBlock[] = [...typed(task.asks)];
  if (task.file !== undefined) {
    const { name, text } = task.file;
    const data = Buffer.from(text);
    const mediaType = 'text/plain';
    await d.phone.raw('POST', '/blobs', new Uint8Array(data), { headers: { 'content-type': mediaType } });
    const blob = sha256Hex(data);
    blocks.push({ type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' });
  }
  const sent = await d.phone.change('POST', `/threads/${threadId}/messages`, {
    blocks: blocks as unknown as Json,
  });
  const runId = sent['runId'] as string;
  let state = await d.settled(runId);
  const handed = d
    .rows("SELECT kind FROM cards WHERE kind IN ('challenge', 'sign_in') ORDER BY id")
    .map((c) => String(c['kind']));
  if (state === 'needs_owner' && handed.length > 0 && chrome?.owner !== undefined) {
    const { tabs } = d.host.port('browser') as Browser;
    const asked = d.script.seen.length;
    await chrome.owner({ pass: async () => void (await tabs.all[0]?.page?.page.reload()) });
    // It may wait for the owner again, with a question.
    await until('the run goes on', () => d.script.seen.length > asked, 120_000);
    state = await d.settled(runId);
  }

  const messages = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id");
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const read = pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`);
  const [request] = d.script.seen;
  return {
    state,
    tools: request?.tools ?? [],
    said: messages
      .flatMap((m) => parsed(m['blocks']) as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('\n'),
    waiting: d
      .rows(
        "SELECT kind, body FROM cards WHERE state = 'open' AND kind IN ('question', 'approval') ORDER BY id",
      )
      .map((c) => ({ kind: String(c['kind']), body: parsed(c['body']) as JsonObject })),
    effects: d.rows('SELECT id FROM actions').length,
    ...{ opened: pages.map((a) => `https://${a.host}${a.path}`), read },
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    ...{ handed, files: filesIn(join(d.root, 'workspaces', runId, 'files')) },
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool'").length,
    costMicro: Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']),
  };
}
