import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, Labels, MessageBlock, Origin } from '@xinu/proto';
import { botsModule } from '../../src/bots/module.ts';
import type { ProposalDraft } from '../../src/bots/proposals.ts';
import { noticeActs } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { DaemonModule, Host, PortMap } from '../../src/host.ts';
import { memoryModule } from '../../src/memory/module.ts';
import { purgeModule } from '../../src/memory/purge/module.ts';
import type { ModelRequest } from '../../src/models/types.ts';
import { policyModule } from '../../src/policy/module.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import type { Tool } from '../../src/tools/types.ts';
import { NOT_SAID, type Settles, namedIn, settledIn } from './capture-lab.ts';
import { rest } from './engine-start.ts';
import { type LoopTest, asksJudge, loopLab, says } from './loop-lab.ts';
import { FakeEmbedder } from './memory-lab.ts';
import { putBot } from './put-bot.ts';
import type { ScriptModel, Seen, Turn } from './scripted-provider/script.ts';
import { DEVICE, NO_LABELS, tempRoot } from './temp-store.ts';

/** What the scripted writer finds in the owner's words of one request. */
export type Writer = (said: string, request: string) => JsonObject[] | Error | Promise<JsonObject[]>;

export interface Row {
  id: string;
  kind: string;
  scope: string;
  subject: string;
  predicate: string;
  value: string;
  origin: string;
  known: string[] | null;
  over: boolean;
}
export interface MemoryTest extends LoopTest {
  embedder: FakeEmbedder;
  /** The embedder is awake: the vectors that are missing are made. */
  woken(): void;
  writer: Writer;
  silentJudge?: boolean;
  /** What the writer says when it is asked whether something known is over. */
  settles: Settles;
  /** The requests of the pass, as the model layer got them. */
  passes: string[];
  port<K extends keyof PortMap>(k: K): PortMap[K];
  chat(o?: { bot?: string; space?: string; privateTo?: string; labels?: Partial<Labels> }): string;
  /** A bot beside the first, with the owner's word for its spaces. */
  bot(slug: string, spaces?: string[], soul?: string): void;
  /** The owner says it, the bot answers, and the pass has read it. The whole request that the bot was asked. */
  tell(threadId: string, text: string | MessageBlock[], ...turns: Turn[]): Promise<string>;
  /** The block of recalled things in the last request to the bot. */
  recalled(): string;
  rows(where?: string): Row[];
  /** Time passes, and what falls due is done. */
  wait(ms: number): Promise<void>;
  /** The host was away for so long: what fell due meanwhile is done once. */
  away(ms: number): Promise<void>;
  /** Taps "undo" on a notice. */
  tapNotice(code: string): Promise<void>;
  openCards(kind: string): { id: string; body: JsonObject }[];
  /** What proves the next messages of `tell` as the owner's, as the route of an app gives it. */
  proof?: string;
  /** Copies the data folder as it is now, as a backup does. The answer starts the daemon on that copy. */
  copy(): () => Promise<void>;
  count(sql: string, ...args: (string | number)[]): number;
  /** Puts files into `home/`, as an accepted change or an edit of the owner does. */
  put(files: Record<string, string | null>, origin?: Origin): void;
  file(path: string): string;
  /** Hands a proposal in, as a tool or an import does. */
  propose(d: ProposalDraft): string;
  /** Stops this part, as the end of the daemon does. */
  stopMemory(): Promise<void>;
}

/** The loop, the policy, the bots and memory as the daemon runs them, with a scripted provider and a scripted writer. */
export async function memoryStart(
  t: TestContext,
  o: {
    tools?: Tool[];
    extend?: (h: Host) => void;
    /** More parts, given the data folder, which is there once they are wired. */
    modules?: DaemonModule[] | ((dir: DataDir) => DaemonModule[]);
    models?: ScriptModel[];
    answer?: (seen: Seen) => Turn | undefined;
    /** What reads the owner's orders. */
    readOwner?: ReadOwner;
  } = {},
): Promise<MemoryTest> {
  let dir: DataDir | null = null;
  // The folder is made when the daemon starts, after its parts.
  const folder = new Proxy({} as DataDir, {
    get: (_, k) => (dir === null ? undefined : (Reflect.get(dir, k) as unknown)),
  });
  const embedder = new FakeEmbedder();
  const lab: { x: MemoryTest | null } = { x: null };
  const passes: string[] = [];
  const memory = memoryModule({
    dir: folder,
    embedder(told) {
      x.woken = () => told.woken();
      return embedder;
    },
  });
  const x = (await loopLab(t, [], {
    policy: (d) => {
      dir = d;
      return policyModule({ dir: d, ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }) });
    },
    ...(o.tools === undefined ? {} : { tools: o.tools }),
    ...(o.models === undefined ? {} : { models: o.models }),
    ...(o.answer === undefined ? {} : { answer: o.answer }),
    modules: [
      ...[botsModule({ dir: folder, version: () => '1.0.0' }), purgeModule({ dir: folder }), memory],
      ...(typeof o.modules === 'function' ? o.modules(folder) : (o.modules ?? [])),
    ],
    extend(h) {
      h.extend('modelClient', (c) => {
        const stream = c.stream.bind(c);
        c.stream = (req, signal) =>
          req.output === undefined || asksJudge(req) ? stream(req, signal) : written(lab.x, passes, req);
      });
      o.extend?.(h);
    },
  })) as MemoryTest;
  lab.x = x;
  Object.assign(x, { embedder, passes, writer: () => [] });
  x.port = (k) => x.h.port(k);
  x.stopMemory = async () => void (await memory.stop?.(x.clock.now()));
  const isReady = async (): Promise<void> => {
    for (const part of ['bots', 'memory'])
      if ((await x.h.need(part)) !== 'ready') throw new Error(x.f.lines.join('\n'));
    await rest(4);
  };
  x.allow('personal', 'fake', { main: 'primary', background: 'background' });
  await isReady();
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
  };

  let sent = 0;
  let recalled = '';
  x.chat = ({ bot = 'primary', space = 'work', privateTo, labels } = {}) => {
    const id = x.e.newId('thr');
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
           VALUES (?, ?, ?, 'A thread', 1, ?, '[]', ?, ?)`,
        )
        .run([
          ...[id, bot, space, JSON.stringify({ ...NO_LABELS, ...labels }), privateTo ?? null],
          x.clock.now(),
        ]),
    );
    return id;
  };
  x.bot = (slug, spaces = ['work'], soul = 'It helps.\n') =>
    x.tx((tx) => {
      putBot(x.h, tx, { slug, spaces, soul, at: x.clock.now() });
    });
  x.tell = async (threadId, text, ...turns) => {
    x.script.add(...(turns.length === 0 ? [says('Fine.')] : turns));
    const from = x.asked.length;
    const blocks: MessageBlock[] =
      typeof text === 'string' ? [{ type: 'text', text, inputKind: 'typed' }] : text;
    const proof = x.proof === undefined ? {} : { proof: x.proof };
    const about = { deviceId: DEVICE, clientOpId: `tell-${++sent}`, threadId, blocks, ...proof };
    const { runId } = x.tx((tx) => tx.acceptOwnerMessage(about));
    x.e.notify(threadId);
    await x.settled(runId);
    const { state, needs } = x.run(runId);
    // One that is to send a draft rests until the owner has done something with it.
    if (state !== 'succeeded' && needs !== 'draft_review')
      throw new Error(`${state} ${x.f.lines.slice(-4).join('')}`);
    await rest(6);
    const [first] = x.asked.slice(from).filter((r) => r.output === undefined);
    const request = JSON.stringify(first ?? '');
    recalled = /<recall items=[\s\S]*?<\/recall>/.exec(wordsIn(first))?.[0] ?? '';
    await x.wait(1);
    return request;
  };
  x.recalled = () => recalled;
  x.wait = async (ms) => {
    await x.clock.advance(ms);
    await rest(4);
  };
  x.away = async (ms) => {
    await x.clock.jump(ms);
    await rest(4);
    await x.wait(1);
  };
  x.rows = (where = '1') =>
    x.store.readTx((r) =>
      r
        .prepare(`SELECT * FROM facts WHERE ${where} ORDER BY n`)
        .all()
        .map((f) => ({
          ...{ id: String(f['id']), kind: String(f['kind']), scope: String(f['scope']) },
          ...{ subject: String(f['subject']), predicate: String(f['predicate']), value: String(f['value']) },
          ...{ origin: String(f['origin']), over: f['valid_to'] !== null },
          known: f['known_to'] === null ? null : (JSON.parse(String(f['known_to'])) as string[]),
        })),
    );
  x.put = (files, origin = 'owner') =>
    x.tx((tx) => {
      const all = Object.entries(files).map(([path, text]) => ({ path, text }));
      const actor = { kind: 'system', job: 'test' } as const;
      x.port('homeRepo').commitIn(tx, { verb: 'edit', files: all, origin, actor });
    });
  x.file = (path) => x.store.readTx((r) => x.port('homeRepo').view(r)?.read(path)) ?? '';
  x.propose = (d) => x.tx((tx) => x.port('proposals').queue(tx, d));
  x.tapNotice = async (code) => {
    const card = x.openCards('notice').find((c) => c.body['code'] === code);
    if (card === undefined) throw new Error(`no notice ${code}`);
    x.tx((tx) => {
      const record = visibleCard(tx, card.id, DEVICE);
      noticeActs.get(code)?.act(tx, record, 'undo', { deviceId: DEVICE, kind: 'mac', epoch: 1 });
      tx.updateCard(card.id, { state: 'resolved', resolvedBy: DEVICE });
    });
    await x.wait(1);
  };
  x.openCards = (kind) =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT id, body FROM cards WHERE kind = ? AND state = 'open' ORDER BY id")
        .all([kind])
        .map((c) => ({ id: String(c['id']), body: JSON.parse(String(c['body'])) as JsonObject })),
    );
  x.copy = () => {
    const kept = tempRoot(t);
    const { root } = x.dir;
    mkdirSync(kept);
    execFileSync('cp', ['-Rp', `${root}/.`, kept]);
    return async () => {
      const abandon = x.f.abandon.bind(x.f);
      x.f.abandon = () => {
        abandon();
        x.f.abandon = abandon;
        for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true });
        execFileSync('cp', ['-Rp', `${kept}/.`, root]);
      };
      await x.crash();
    };
  };
  x.count = (sql, ...args) =>
    Number(Object.values(x.store.readTx((r) => r.prepare(sql).get(args)) ?? {})[0] ?? 0);
  return x;
}

/** The last message of a request, which holds what was said and what was recalled for it. */
const wordsIn = (r: ModelRequest | undefined): string =>
  r?.messages
    .at(-1)
    ?.content.map((c) => (c.type === 'text' ? c.text : ''))
    .join('\n') ?? '';

async function* written(x: MemoryTest | null, passes: string[], req: ModelRequest) {
  await Promise.resolve();
  const text = req.messages.map((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')).join()).join();
  const over = settledIn(text, x?.settles ?? NOT_SAID);
  if (over instanceof Error) throw over;
  const judge = JSON.stringify(req.output ?? {}).includes('"statements"');
  if (over === null && !judge) passes.push(text);
  const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(text)?.[1] ?? '';
  const items = over === null ? ((await x?.writer(said, text)) ?? []) : [];
  if (items instanceof Error) throw items;
  yield {
    type: 'text' as const,
    index: 0,
    text: JSON.stringify(
      over ??
        (judge
          ? { statements: x?.silentJudge ? [] : items.flatMap((i) => i['care'] ?? []) }
          : { items: namedIn(text, items) }),
    ),
    done: true,
  };
  yield {
    type: 'stop' as const,
    ref: req.chain[0] ?? { provider: '', model: '' },
    reason: 'end' as const,
  };
}
