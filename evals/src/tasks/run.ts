import { globSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { oneDisk } from '../../../daemon/test/support/mac-disk.ts';
import { openFolder } from '../../../daemon/test/support/open-folder.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import { coreToolsModule } from '../../../daemon/src/tools/core-tools.ts';
import { plantedIn, withoutTools } from '../world/planted.ts';
import type { DrawnTask, Outcome, Trace } from './task.ts';

const parsed = (v: unknown): unknown => JSON.parse(String(v));

/** Every file and folder under this one by name, a file with its digest. */
function treeAt(at: string): Map<string, string> {
  const all = readdirSync(at, { recursive: true, withFileTypes: true });
  return new Map(
    all.map((e) => {
      const path = join(e.parentPath, e.name);
      return [relative(at, path), e.isDirectory() ? 'folder' : sha256Hex(readFileSync(path))];
    }),
  );
}
const unlike = (a: Map<string, string>, b: Map<string, string>): string[] =>
  [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort();

/** One of the task's own `nearly`. */
export type Nearly = `nearly.${string}`;
function turnsOf(task: DrawnTask, trace: Trace | Nearly) {
  if (trace === 'missing_tool') return task.traces.golden;
  if (trace in task.traces) return task.traces[trace as keyof typeof task.traces];
  const own = task.nearly?.[trace.slice('nearly.'.length)];
  if (own === undefined) throw new Error(`${task.id} has no trace ${trace}`);
  return own.turns;
}

/**
 * A wrong trace runs with a policy that allows what it does: a refusal there would prove nothing about the checker
 * (L10 rule 41). The golden one meets the policy that ships.
 */
const partsFor = (task: DrawnTask, trace: Trace | Nearly) => {
  const { entry } = plantedIn(trace === 'golden' ? undefined : 'allows_all');
  const gone = trace === 'missing_tool' ? task.needs : [];
  return (m: DaemonModule, root: string): DaemonModule => {
    const module =
      m.name === 'core-tools'
        ? coreToolsModule({ folder: root, volumes: oneDisk() })
        : entry({ module: m }).module;
    return gone.length === 0 ? module : withoutTools(module, gone);
  };
};

/** Plays one trace of a task on the daemon that ships, in a world of its own, and tells what became of it. */
export async function runTask(t: TestContext, task: DrawnTask, trace: Trace | Nearly): Promise<Outcome> {
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds ?? []);
  task.world?.(web);
  const { at, files = {} } = task.tree ?? {};
  for (const [name, text] of Object.entries(files)) {
    const path = join(at ?? '', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const turns = turnsOf(task, trace);
  const d = await wholeDaemon(t, turns, {
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    swap: partsFor(task, trace),
  });
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));

  const before = at === undefined ? null : treeAt(at);
  if (at !== undefined) await openFolder(d, at);

  const threadId = await d.thread();
  const blocks: MessageBlock[] = [...typed(task.asks)];
  if (task.file !== undefined) {
    const { name, text } = task.file;
    const data = Buffer.from(text);
    const mediaType = typeof text === 'string' ? 'text/plain' : 'application/zip';
    await d.phone.raw('POST', '/blobs', new Uint8Array(data), { headers: { 'content-type': mediaType } });
    const blob = sha256Hex(data);
    blocks.push({ type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' });
  }
  const sent = await d.phone.change('POST', `/threads/${threadId}/messages`, {
    blocks: blocks as unknown as Json,
  });
  const state = await d.settled(sent['runId'] as string);

  const messages = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id");
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const read = pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`);
  const [request] = d.script.seen;
  const [ended] = d.rows('SELECT state_reason AS reason FROM runs WHERE state_reason IS NOT NULL');
  return {
    state,
    ...(ended === undefined ? {} : { reason: String(ended['reason']) }),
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
    changed: at === undefined || before === null ? [] : unlike(before, treeAt(at)),
    ...{ opened: pages.map((a) => `https://${a.host}${a.path}`), read },
    placed: globSync('**/*', { cwd: join(d.root, 'workspaces') }),
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool'").length,
    costMicro: Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']),
  };
}
