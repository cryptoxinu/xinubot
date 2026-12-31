import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { FilesCard, Json, JsonObject, Labels } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { findModule } from '../../src/find/module.ts';
import { registerFileSource } from '../../src/find/sources.ts';
import type { Checked, Fetching, FileSource, SourceHit } from '../../src/find/types.ts';
import { tokensOf } from '../../src/find/words.ts';
import { cardAnswers } from '../../src/gateway/ports.ts';
import type { DaemonModule } from '../../src/host.ts';
import { cardRecord } from '../../src/store/cards.ts';
import { botCards } from '../../src/tools/bot-cards.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { type MemoryTest, memoryStart } from './memory-start.ts';
import { DEVICE, NO_LABELS } from './temp-store.ts';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const DRIVE = 'acc_01JZ000000000000000000000D';

/** A place outside with files that a test can change between the search and the tap. */
export class FixturePlace implements FileSource {
  readonly id = `drive:${DRIVE}`;
  readonly label = 'Your cloud files';
  readonly space = 'work';
  readonly labels: Labels = { spaces: ['work'], private: true, untrusted: true, privateSources: [DRIVE] };
  readonly calls: string[] = [];
  readonly files = new Map<
    string,
    { name: string; bytes: string; version: string; at: number; size?: number }
  >();
  /** What a check or a fetch does before it answers. */
  meanwhile: () => Promise<void> = () => Promise.resolve();
  /** What happens after the last check and before the bytes are read. */
  before: () => void = () => undefined;
  error: 'offline' | undefined;
  readonly #x: () => MemoryTest;

  constructor(x: () => MemoryTest) {
    this.#x = x;
  }
  put(ref: string, name: string, more: { bytes?: string; at?: number; size?: number } = {}): void {
    const { bytes = `the bytes of ${name}`, at = this.#x().clock.now(), size } = more;
    const version = `${bytes}-${at}`;
    this.files.set(ref, { ...{ name, bytes, version, at }, ...(size === undefined ? {} : { size }) });
  }
  search: FileSource['search'] = (q) => {
    this.calls.push('search');
    const words = q.words.flatMap(tokensOf);
    const hits = [...this.files].flatMap(([ref, f]): SourceHit[] =>
      words.some((w) => tokensOf(f.name).includes(w))
        ? [
            {
              ...{ ref, name: f.name, kind: 'pdf', size: f.size ?? f.bytes.length, matched: ['name'] },
              ...{ dates: { changed: f.at }, version: f.version, folder: 'Contracts' },
            },
          ]
        : [],
    );
    const error = this.error === undefined ? {} : { error: this.error };
    return Promise.resolve({ hits, truncated: false, coverage: 'content', ...error });
  };
  async check(ref: string): Promise<Checked | 'gone'> {
    this.calls.push(`check ${ref}`);
    await this.meanwhile();
    const f = this.files.get(ref);
    if (f === undefined) return 'gone';
    const { version, name, at: changedAt, bytes, size = bytes.length } = f;
    return { version, size, name, changedAt };
  }
  async fetch(ref: string, { expected }: Fetching): Promise<{ blob: string; labels: Labels }> {
    this.calls.push(`fetch ${ref}`);
    this.before();
    const f = this.files.get(ref) ?? assert.fail('there is no such file');
    if (f.version !== expected.version) throw new XinuError('conflict', 'the file has changed');
    const { labels } = this;
    const about = { mediaType: 'application/pdf', origin: 'untrusted', labels, maxBytes: 1e6 } as const;
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    const stream = (async function* () {
      yield Buffer.from(f.bytes);
    })();
    const { sha256: blob } = await this.#x().port('blobs').put(stream, about);
    assert.equal(blob, sha256(f.bytes));
    return { blob, labels };
  }
}

export interface Told extends ToolResult {
  value: JsonObject;
}
/** A text of the answer, by its name. */
export const textAt = (r: Told, name: string): string => {
  const v = r.value[name];
  return typeof v === 'string' ? v : assert.fail(`there is no ${name} in ${JSON.stringify(r.value)}`);
};
export interface Shown {
  id: string;
  state: string;
  body: FilesCard;
  fallback: string;
}
export interface FindTest {
  x: MemoryTest;
  place: FixturePlace;
  /** A chat of the owner in Work with one run, for which the tool is called. */
  chat(o?: Parameters<MemoryTest['chat']>[0]): Promise<string>;
  use(threadId: string, op: 'search' | 'hand_over', args: JsonObject): Promise<Told>;
  finds(threadId: string, words: string[], more?: JsonObject): Promise<Told>;
  /** What a tool is given in the last run of a chat. */
  ctxOf(threadId: string): ToolContext;
  /** The end of the wait of the last call. */
  resumes(threadId: string, by: 'answer' | 'expired' | 'owner_message'): Promise<Told>;
  cards(threadId: string): Shown[];
  /** The owner answers on the card, as the route does it. */
  answers(cardId: string, answer: Json, device?: string): string;
  /** The files that this chat was given. */
  given(threadId: string): { name: string; blob: string }[];
}

/** The daemon of `memoryStart` with the search for files, and one place outside. */
export async function findStart(t: TestContext, o: { modules?: DaemonModule[] } = {}): Promise<FindTest> {
  const lab: { x?: MemoryTest } = {};
  const place = new FixturePlace(() => lab.x ?? assert.fail('not started yet'));
  const outside: DaemonModule = {
    ...{ name: 'fixture_files', core: false, requires: [] },
    wire: () => registerFileSource('fixture', () => [place]),
  };
  const x = await memoryStart(t, { modules: [findModule(), outside, ...(o.modules ?? [])] });
  lab.x = x;
  assert.equal(await x.h.need('find'), 'ready', x.f.lines.slice(-6).join(''));
  x.tx((tx) => {
    // The second was let in by the first, and the owner has not said yet that it is theirs.
    for (const [id, letIn] of [
      [DEVICE, null],
      ['dev_01JZ0000000000000000000009', DEVICE],
    ] as const)
      tx.prepare(
        `INSERT OR IGNORE INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces,
           capabilities, last_seen_at, time_zone, let_in_by, created_at)
         VALUES (?1, 'A phone', 'phone', 0, 'enrolled', 'p' || ?1, 'k' || ?1, '[]', '[]', 1, 'UTC', ?2, 1)`,
      ).run([id, letIn]);
  });
  const tool = () =>
    x
      .port('toolRegistry')
      .all()
      .find((one) => one.name === 'find_file') ?? assert.fail('there is no such tool');
  function ctxOf(threadId: string): ToolContext {
    const row = x.store.readTx((r) =>
      r.prepare('SELECT id, bot, space FROM runs WHERE thread_id = ? ORDER BY id DESC').get([threadId]),
    );
    const [runId, bot, space] = ['id', 'bot', 'space'].map((k) => String(row?.[k])) as [
      string,
      string,
      string,
    ];
    const about = { runId, threadId, labels: () => ({ ...NO_LABELS, spaces: [space] }) };
    return {
      ...{ runId, stepId: 'stp_1', threadId, bot, space, attended: true, clock: x.clock },
      ...{ signal: new AbortController().signal, stopping: new AbortController().signal },
      ...{ blobs: x.port('blobs'), progress: () => undefined },
      cards: botCards({ ...about, commit: (fn) => x.tx(fn) }),
      commit: (fn) => x.tx(fn),
    };
  }
  const told = (r: ToolResult): Told => {
    const [first] = r.content;
    return { ...r, value: JSON.parse(first?.type === 'text' ? first.text : '{}') as JsonObject };
  };
  const use: FindTest['use'] = async (threadId, op, args) =>
    told(await tool().run(op, args, ctxOf(threadId)));
  return {
    ...{ x, place, use, ctxOf },
    async chat(about) {
      const id = x.chat(about);
      await x.tell(id, 'Find it.');
      return id;
    },
    finds: (threadId, words, more = {}) => use(threadId, 'search', { query: { words }, ...more }),
    async resumes(threadId, by) {
      const last = "SELECT id FROM cards WHERE thread_id = ? AND kind = 'files' ORDER BY rowid DESC LIMIT 1";
      const card = String(x.store.readTx((r) => r.prepare(last).get([threadId]))?.['id']);
      const end = {
        stepId: 'stp_1',
        by,
        wait: { needs: 'question', card, expiresAt: 0 },
        asked: [card],
      } as const;
      return told(
        (await tool().resume?.('search', {}, ctxOf(threadId), end)) ?? assert.fail('it cannot go on'),
      );
    },
    cards: (threadId) =>
      x.store.readTx((r) =>
        r
          .prepare("SELECT * FROM cards WHERE thread_id = ? AND kind = 'files' ORDER BY id")
          .all([threadId])
          .map((c) => cardRecord(c) as unknown as Shown),
      ),
    answers: (cardId, answer, deviceId = DEVICE) =>
      x.tx((tx) => {
        const row = tx.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]) ?? assert.fail('no card');
        const fn = cardAnswers.get('files') ?? assert.fail('nobody works the answer');
        const out = fn(tx, cardRecord(row), answer, { deviceId, kind: 'phone', epoch: 0 });
        const body = typeof out === 'object' && 'final' in out ? { body: out.final } : {};
        if (out === 'stays') return out;
        tx.updateCard(cardId, { ...body, state: 'resolved', resolvedBy: deviceId });
        return 'final';
      }),
    given: (threadId) =>
      x.store.readTx((r) =>
        r
          .prepare("SELECT body FROM cards WHERE thread_id = ? AND kind = 'file' ORDER BY id")
          .all([threadId])
          .map((c) => JSON.parse(String(c['body'])) as { name: string; blob: string }),
      ),
  };
}
