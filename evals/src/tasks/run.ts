import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { documentsModule } from '../../../daemon/src/documents/module.ts';
import { coreToolsModule } from '../../../daemon/src/tools/core-tools.ts';
import { PlainRunner } from '../../../daemon/test/documents/support/runner.ts';
import { watch } from '../../../daemon/test/documents/support/talk.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { oneDisk } from '../../../daemon/test/support/mac-disk.ts';
import { openFolder } from '../../../daemon/test/support/open-folder.ts';
import { ON_MAC } from '../../../daemon/test/support/sandbox-lab.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { DrawnTask, Outcome, Trace } from './task.ts';

const parsed = (v: unknown): unknown => JSON.parse(String(v));

/** Plays one trace of a task on the daemon that ships, in a world of its own, and tells what became of it. */
export async function runTask(t: TestContext, task: DrawnTask, trace: Trace): Promise<Outcome> {
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds ?? []);
  task.world?.(web);
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  for (const [name, bytes] of Object.entries(task.folder ?? {})) writeFileSync(join(folder, name), bytes);
  const turns = task.traces[trace === 'missing_tool' ? 'golden' : trace];
  const d = await wholeDaemon(t, turns, {
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    ...(trace === 'missing_tool' ? { without: task.module } : {}),
    swap: (m, data) =>
      m.name === 'documents'
        ? documentsModule({
            ...{ folder: data, workbooksChecked: true },
            // The real sandbox where there is one.
            ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}),
          })
        : m.name === 'core-tools'
          ? coreToolsModule({ folder: data, volumes: oneDisk() })
          : m,
  });
  watch(d.script);
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));

  if (task.folder !== undefined) {
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
  }

  const threadId = await d.thread();
  const blocks: MessageBlock[] = [...typed(task.asks.replaceAll('{folder}', folder))];
  for (const { name, bytes: data } of task.files ?? []) {
    const mediaType = name.endsWith('.txt') ? 'text/plain' : 'application/octet-stream';
    await d.phone.raw('POST', '/blobs', new Uint8Array(data), { headers: { 'content-type': mediaType } });
    const blob = sha256Hex(data);
    blocks.push({ type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' });
  }
  const sent = await d.phone.change('POST', `/threads/${threadId}/messages`, {
    blocks: blocks as unknown as Json,
  });
  let state = await d.settled(sent['runId'] as string);
  const asked = d.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length;
  if (task.isApproved === true && asked > 0) state = await d.settled(await d.approve(), 'needs_owner');

  const messages = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id");
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const read = pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`);
  const [request] = d.script.seen;
  return {
    state,
    tools: [
      ...(request?.tools ?? []),
      ...d.host
        .port('toolRegistry')
        .all()
        .filter((tool) => tool.load === 'deferred')
        .map((tool) => tool.name),
    ],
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
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool'").length,
    used: d
      .rows("SELECT tool, operation FROM steps WHERE kind = 'tool' AND status = 'done' ORDER BY id")
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    folder: Object.fromEntries(readdirSync(folder).map((n) => [n, readFileSync(join(folder, n))])),
    versions: d.rows("SELECT id FROM kept_files WHERE state = 'written'").length,
    costMicro: Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']),
  };
}
