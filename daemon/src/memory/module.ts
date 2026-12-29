import { join } from 'node:path';
import type { JsonObject, Labels, Origin } from '@xinu/proto';
import { indexAgain } from '../bots/import/chats/index.ts';
import { chatPlace } from '../bots/import/chats/purge.ts';
import { readSharing } from '../bots/space-files.ts';
import { originOfPart } from '../bots/text-origin.ts';
import { othersFirst } from '../clock.ts';
import { HealthReports } from '../engine/health.ts';
import { Strangers } from '../engine/in-question.ts';
import { onRunOver, onSpaceOpened, registerSystemJob } from '../engine/registry.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { mountMemory } from '../gateway/routes/memory.ts';
import type { DaemonModule, Host, Try } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { promptPart } from '../prompt/parts.ts';
import type { Prefix } from '../prompt/types.ts';
import { modelPicker, modelResolver } from '../runtime/resolve-models.ts';
import type { DataDir } from '../store/datadir.ts';
import type { EventRow, Store, Tx } from '../store/index.ts';
import { memoryTool } from '../tools/memory/index.ts';
import { sessionSearch } from '../tools/session-search/index.ts';
import { readJson } from '../tools/stored.ts';
import { TOLD, toldBy, underAnswer } from './after-run.ts';
import { takeBackMemory } from './disowned.ts';
import { EmbedderChild } from './embed/child.ts';
import { VectorKeeper } from './embed/keeper.ts';
import { Meanings } from './embed/meanings.ts';
import { OneQuestion } from './embed/one-question.ts';
import { CachedVectors, type TextVectors } from './embed/text-vectors.ts';
import { pinnedModel } from './embed/pinned.ts';
import { applierOfFacts, upToDate } from './fact-proposals.ts';
import { checkSensitive, correctFiles, speaksSensitive } from './files.ts';
import { FORGOTTEN, Forgetter } from './forget.ts';
import { MEMORY, SETTLED, unsettle } from './pass/apply.ts';
import { oldMemory } from './imported.ts';
import { DocumentIndex, type Indexer } from './indexer.ts';
import { keptOf } from './kept.ts';
import { Ledger } from './ledger.ts';
import { type IndexParts, indexAll, indexFile, nowhereIn } from './notes.ts';
import { OLD_CHAT, needsChatIndex } from './old-chats.ts';
import { Capture } from './pass/capture.ts';
import { whyMoot } from './pass/moot.ts';
import { IDLE_MS } from './pass/turns.ts';
import { predicateOf } from './predicates.ts';
import { InTime } from './retrieve/in-time.ts';
import { HybridRetriever, LIMITS } from './retrieve/retriever.ts';
import { refsOf } from './retrieve/together.ts';
import { ShortVectors } from './retrieve/vectors.ts';
import { RealDays, type ReviewParts, note, offerSharing, review } from './review.ts';
import { keepSaid } from './risks.ts';
import { keepRound } from './rounds.ts';
import { type Listeners, Memory, type MemoryService } from './service.ts';
import { sheet } from './sheet.ts';
import { TurnRecall } from './turn.ts';
import type { Embedder, OpenLoop, Reader, Retriever } from './types.ts';

/** What the pass offers to the part that notices things (L91b), when there is one. */
export interface Finders {
  offer(
    t: Tx,
    c: {
      kind: 'promise';
      space: string;
      subject: string;
      evidence: string[];
      quote?: string;
      fields: JsonObject;
      labels: Labels;
    },
  ): 'made' | 'same' | 'refused';
}
declare module '../host.ts' {
  interface PortMap {
    memoryService: MemoryService;
    retriever: Retriever;
    embedder: Embedder;
    /** For another part that asks how alike short texts are (L27a). */
    textVectors: TextVectors;
    /** For text that other parts hold and want found (R-173). */
    indexer: Indexer;
    /** L91b. */
    finders: Finders;
  }
}

export interface MemoryOptions {
  dir: DataDir;
  /** A test gives its own. */
  embedder?: (o: { woken: () => void; slept: () => void }) => Embedder & { rest?(): void; stop?(): void };
}

const ENDED = new Set([
  ...['succeeded', 'nothing_to_do', 'failed', 'cancelled', 'outcome_unknown', 'out_of_budget'],
]);
const REDO_MS = 7 * 86_400_000;
const ROUNDS_AT_ONCE = 100;
/** From which time on rounds are still to be made that waited for the owner's word about a device. */
const ROUNDS_FROM = 'memory_rounds_from';
const roundsFrom = (r: Reader): number | null => {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([ROUNDS_FROM]);
  return row === undefined ? null : Number(row['value']);
};
/** With the owner's word that this device is theirs. No round before its first word waited for it. */
function noteRounds(t: Tx, deviceId: string, now: number): void {
  const first = t
    .prepare(
      `SELECT min(at) AS at FROM (SELECT min(created_at) AS at FROM messages WHERE device_id = ?1
         UNION ALL SELECT min(resolved_at) FROM cards WHERE resolved_by = ?1)`,
    )
    .get([deviceId])?.['at'];
  if (typeof first !== 'number') return;
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = min(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))`,
  ).run([ROUNDS_FROM, String(first), now]);
}
/** A value that is found when the message comes is taken in the same transaction, and nobody has read it. */
const AT_ONCE_MS = 1_000;

/** What is worth knowing of all that the owner says, kept by itself and found again. */
export function memoryModule(o: MemoryOptions): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  const built = (): ReturnType<typeof build> => {
    if (parts === null) throw new Error('the module of memory is not wired');
    return parts;
  };
  return {
    name: 'memory',
    core: false,
    requires: [
      'purger',
      'homeRepo',
      'roster',
      'spaceContext',
      'proposals',
      'budget',
      'promptSources',
      'toolRegistry',
      'labels',
    ],
    wants: ['modelClient'],
    wire(h) {
      parts = build(h, o);
    },
    work: (h, attempt) => built().work(h.store, attempt),
    stop: () => built().stop(),
  };
}

function build(h: Host, o: MemoryOptions) {
  const { clock } = h;
  const store = (): Store => h.store;
  const log = () => h.log;
  const newId = idMaker(clock);
  const redactor = () => h.port('redactor');
  const blobs = () => h.port('blobs');
  const home = () => h.port('homeRepo');
  const sinks: Listeners = { loops: null, teaching: null, elsewhere: null, ownerWords: null, answers: null };
  const health = new HealthReports();
  /** What is not well now, for `GET /health`. The event of a change is seen by nobody who looks later. */
  const faults = new Map<string, string>();
  h.extend('healthParts', (parts) =>
    parts.also(() =>
      [...faults].map(([component, detail]) => ({ component, title: 'Memory', state: 'degraded', detail })),
    ),
  );
  const report = (part: string, why: string | null): void => {
    if (why === null) faults.delete(`memory.${part}`);
    else faults.set(`memory.${part}`, why);
    const [name, state] = [`memory.${part}`, why === null ? 'ok' : 'degraded'] as const;
    if (!health.is(name, state)) store().tx((t) => health.report(t, name, state, why ?? undefined));
  };
  const nameOf = (bot: string): string =>
    store().readTx((r) => h.port('roster').find(r, bot)?.file?.name) ?? bot;

  // -- What is known, and how it is found

  const vectors = new ShortVectors({ store, clock });
  const embedder: () => Embedder & { rest?(): void; stop?(): void } = once(() => {
    const told = {
      woken: () => {
        void keeper.woken().catch(failed('vectors'));
        meanings.woken();
      },
      slept: () => {
        keeper.slept();
        meanings.slept();
      },
    };
    return (
      o.embedder?.(told) ??
      new EmbedderChild({
        ...{ clock, log, pinned: pinnedModel(), socket: join(o.dir.root, 'run', 'embed.sock'), ...told },
        report: (why) => report('embedder', why),
      })
    );
  });
  const failed = (what: string) => (e: unknown) => void log().error(`memory.${what}`, e);
  const keeper = new VectorKeeper({
    ...{ clock, log, store, embedder, vectors },
    host: () => h.optional('hostProbe'),
  });
  const question = new OneQuestion({ clock, embedder });
  const meanings = new Meanings({ clock, log, embedder, question });
  const wake = (): void => {
    // While memory is very short the words alone have to do.
    if (h.optional('bigPieces')?.level === 'short') return;
    keeper.asked();
    meanings.asked();
    embedder().wake();
  };
  h.extend('bigPieces', (p) => p.onShort('embedder', () => embedder().rest?.()));
  const ledger = new Ledger({
    ...{ clock, redactor, newId, zone: ownerZone },
    arrived: (_, id) => keeper.arrived(id),
    replaced: (t, old, now) => {
      try {
        t.savepoint(() => correctFiles(t, home(), old, now, clock.now()));
      } catch (e) {
        // The fact stands, and a turn is told of it (rule 11); a file that cannot be written now says the old thing.
        log().error('memory.correct_files', e, { fact: now.id });
      }
    },
  });
  const inTime = new InTime({ clock, report: (why) => report('in_time', why) });
  const retriever = new HybridRetriever({
    ...{ store, clock, embedder: () => question, vectors, nameOf },
    timed(cameInTime) {
      try {
        inTime.saw(cameInTime);
      } catch (e) {
        // The answer goes on without it.
        log().error('memory.in_time', e);
      }
    },
  });
  const forgetter = new Forgetter({
    ...{ clock, log, store, ledger, newId, home },
    ...{ places: () => h.port('purger').given(), revocations: () => h.optional('revocationLedger') },
  });
  const documents = new DocumentIndex({ clock, store, redactor, newId });
  const index: IndexParts = { newId, now: () => clock.now(), arrived: (id) => keeper.arrived(id) };

  /** The steps after the first, once the transaction of the caller has ended. */
  const forgetSoon = (): void => void clock.setTimer(0, () => void forgetter.redo().catch(failed('forget')));

  // -- What is kept of what the owner says

  const chain = modelResolver(
    modelPicker({
      ...{ store, sources: () => h.port('promptSources') },
      ...{ control: () => h.optional('modelControl'), choice: () => h.optional('modelChoice') },
    }),
  );
  const capture = once(
    () =>
      new Capture({
        ...{ clock, log, store, ledger, stems: retriever.stems },
        ask: {
          ...{ clock, redactor, client: () => h.port('modelClient'), allowed: () => h.port('allowedChain') },
          ...{ budget: () => h.port('budget'), chain: (of) => chain('background', of) },
        },
        sinks: {
          ...{ teaching: sinks.teaching, elsewhere: sinks.elsewhere, ownerWords: sinks.ownerWords },
          answers: sinks.answers,
          promises: (t, g, kept) => {
            const loops = kept.map((f): OpenLoop => ({
              ...{ ref: f.id, by: f.origin === 'owner' ? 'owner' : 'bot', text: f.value },
              ...{ ...(f.due === null ? {} : { due: f.due }), sourceId: f.source ?? f.id },
            }));
            offer(t, g.space, loops);
            const of = { space: g.space, bot: g.bot, threadId: g.threadId };
            clock.setTimer(0, () => void sinks.loops?.(of, loops).catch(failed('loops')));
          },
        },
        shared: (space, predicate) => {
          const kind = predicateOf(predicate)?.sensitive;
          if (kind === undefined || kind === null) return false;
          const text = store().readTx((r) => home().view(r)?.read(`spaces/${space}/sharing.yaml`)) ?? null;
          return readSharing(text)[kind] === 'all';
        },
        forget: (refs, reason, where) => forgetter.forget(refs, reason, where),
        forgetIn: (t, refs, reason, where) => {
          forgetter.begin(t, refs, reason, where);
          forgetSoon();
        },
        note: (t, fact, pages, deviceId) => note(t, home(), fact, pages, deviceId),
        unread: (why) =>
          report('reader', why === null || why === 'failed' ? null : `nothing reads what you say: ${why}`),
      }),
  );
  /** What the owner said they would do on a day is worth a second look by the part that notices things. */
  function offer(t: Tx, space: string, loops: readonly OpenLoop[]): void {
    const finders = h.optional('finders');
    for (const l of loops) {
      if (finders === null || l.by !== 'owner' || l.due === undefined) continue;
      finders.offer(t, {
        ...{ kind: 'promise', space, subject: l.ref, evidence: [l.sourceId], quote: l.text },
        fields: { due: l.due },
        labels: { spaces: [space], private: false, untrusted: false, privateSources: [] },
      });
    }
  }

  // -- What a turn and a session get

  const awake: Embedder = {
    embed: (texts, signal) => embedder().embed(texts, signal),
    wake,
    get model() {
      return embedder().model;
    },
  };
  const recall = new TurnRecall({
    ...{ clock, log, store, ledger, capture, retriever, embedder: () => awake },
    contextOf: (runId) => h.port('spaceContext').of(runId),
    prefixOf: (blob) => readJson<Prefix>(blobs(), blob),
  });
  const kept = (threadId: string): { text: string; labels: Labels } => {
    const run = store().readTx((r) =>
      r.prepare('SELECT id FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1').get([threadId]),
    );
    if (run === undefined) return { text: '', labels: NOTHING };
    const ctx = h.port('spaceContext').of(String(run['id']));
    return store().readTx((r) => keptOf(r, retriever, ctx));
  };
  promptPart(
    'volatile',
    (i) => {
      // A start lets this module wait for its turn. Who says something now wants it read now.
      void h.need('memory').catch(failed('start'));
      return recall.give(i);
    },
    ['recall', 'labels'],
  );
  promptPart('kept', (threadId) => Promise.try(() => kept(threadId)));

  const isSensitive = (r: Reader, text: string): boolean => speaksSensitive(r, retriever.stems, text);
  const service = new Memory({
    ...{ clock, store, ledger, capture, forgetter, forgetSoon, home, isSensitive, kept, sinks },
  });
  h.provide('memoryService', service);
  h.provide('oldMemory', oldMemory({ ledger, retriever }));
  h.provide('knowledge', { share: (bot, space) => service.share(bot, space) });
  h.provide('retriever', retriever);
  h.provide('embedder', awake);
  h.provide('textVectors', new CachedVectors({ clock, embedder: () => awake }));
  h.provide('similar', meanings);
  h.provide('indexer', documents);
  const proposalNow = (t: Tx, id: string, scope?: string): string =>
    upToDate(t, { ledger, proposals: () => h.port('proposals') }, id, scope);
  h.extend('proposals', (q) =>
    q.addApplier(
      applierOfFacts(
        ledger,
        () => clock.now(),
        (t, refs, reason) => {
          forgetter.begin(t, refs, reason);
          forgetSoon();
        },
        // The answer to the tap is a refusal, which leaves nothing behind. So the new pair comes once it has ended.
        (id, scope) =>
          void clock.setTimer(0, () => {
            try {
              store().tx((t) => proposalNow(t, id, scope));
            } catch (e) {
              failed('proposal')(e);
            }
          }),
      ),
    ),
  );
  h.extend('devices', (d) => {
    d.onDisowned((t, gone) => {
      forgetSoon();
      return takeBackMemory(t, { ledger, forgetter, home }, gone);
    });
    // What waited is read once the transaction of the caller has ended. After a stop the next start does it.
    d.onVouched((t, deviceId) => {
      noteRounds(t, deviceId, clock.now());
      clock.setTimer(0, () => void comeIn().catch(failed('vouched')));
    });
  });
  const contextOf = (runId: string) => h.port('spaceContext').of(runId);
  h.extend('toolRegistry', (r) => {
    r.register(
      memoryTool({
        ...{ clock, store, retriever, ledger, contextOf, home, labels: () => h.port('labels') },
        ...{ roster: () => h.port('roster'), proposals: () => h.port('proposals') },
      }),
    );
    r.register(sessionSearch({ clock, store, retriever, contextOf }));
  });
  // Neither reads an address nor sends anything to one.
  for (const tool of ['memory', 'session_search']) registerFacts(tool, '*', []);
  h.extend('homeRepo', (repo) => {
    repo.onChange((t, change) => {
      const originOf = (path: string, piece: string): Origin =>
        originOfPart(t, repo, path, piece, change.origin);
      for (const { path, text } of change.files) indexFile(t, index, path, text, originOf);
    });
    for (const file of ['owner/PROFILE.md', 'owner/STANDING.md', 'bots/*/memory/*/MEMORY.md'])
      repo.addCheck(file, (_, text) => store().readTx((r) => checkSensitive(r, retriever.stems, text)));
  });
  h.extend('purger', (p) => {
    p.place(
      chatPlace({
        ...{ store, blobs: () => h.port('blobs'), indexer: () => documents, now: () => h.clock.now() },
      }),
    );
    p.onForget((e) => forgetter.again(e));
    p.onRecord((t, refs) => {
      ledger.forgotten(t, refs);
    });
    p.onDone((t) => void readFiles(t));
  });
  onRunOver((t, runId, { state }) => {
    keepSaid(t, { ledger, now: clock.now() }, runId, state === 'succeeded');
  });
  const reviewed = (): ReviewParts => ({
    ...{ home: home(), roster: h.port('roster'), proposals: h.port('proposals'), ledger },
  });
  const REVIEW = 'memory-review';
  const days = new RealDays(clock);
  registerSystemJob(REVIEW, 'daily@08:00', () =>
    Promise.try(() => {
      if (days.isOrdinary()) store().tx((t) => review(t, reviewed(), clock.now()));
    }),
  );

  // -- The memory sheet

  const hasBot = (t: Reader, slug: string, space?: string): boolean => {
    const bot = h.port('roster').find(t, slug);
    return bot?.state === 'active' && (space === undefined || bot.rights.spaces.includes(space));
  };
  mountMemory({
    ...{ clock, ledger, forgetter, hasBot, purger: () => h.port('purger') },
    sheet: (t, q) => sheet(t, { stems: retriever.stems, clock }, q),
    opened(ref) {
      const chat = ref.slice(OLD_CHAT.length);
      if (store().readTx((r) => needsChatIndex(r, chat))) store().tx((t) => indexAgain(t, documents, chat));
    },
    steered: (t) => offerSharing(t, reviewed()),
    async read(given) {
      const { bot, space, text } = given;
      const run = store().readTx((r) => {
        if (!hasBot(r, bot, space)) throw new XinuError('invalid_argument', 'bot is not in this space');
        return r
          .prepare(
            `SELECT r.id, r.thread_id FROM runs r JOIN threads t ON t.id = r.thread_id
             WHERE r.bot = ? AND r.space = ? AND t.private_to IS NULL ORDER BY r.rowid DESC LIMIT 1`,
          )
          .get([bot, space]);
      });
      if (run === undefined) return capture().byHand({ ...given, near: [], run: null });
      const id = String(run['id']);
      const about = { ctx: contextOf(id), text, limit: LIMITS.items, maxTokens: LIMITS.tokens };
      const items = await retriever.search({ ...about, purpose: 'tool' });
      const near = store().readTx((r) => items.flatMap(refsOf).flatMap((ref) => ledger.read(r, ref) ?? []));
      return capture().byHand({ ...given, near, run: { id, threadId: String(run['thread_id']) } });
    },
  });

  // -- What the owner taps

  onQuestion(MEMORY, { inTalk: true, over: (r, { cardId, answer }) => whyMoot(r, cardId, answer) });
  onNoticeAction(FORGOTTEN, (t, card, action) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'there is nothing to raise');
    forgetter.undoCard(t, card.id);
    forgetSoon();
  });
  onNoticeAction(SETTLED, (t, card, action) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'there is nothing to raise');
    unsettle(t, ledger, card.id);
  });
  onNoticeAction(TOLD, (t, card, action) => {
    const change = toldBy(t, card.id);
    if (action !== 'undo' || change === null) throw new XinuError('unsupported', 'there is nothing to undo');
    ledger.undoAudience(t, change);
  });

  // -- What follows the end of a run

  const waiting = new Map<string, { cancel(): void }>();
  let stopped = false;
  /** The second reading, a quarter of an hour after the last run of a thread, and never while the owner is at it. */
  function later(threadId: string): void {
    if (stopped) return;
    waiting.get(threadId)?.cancel();
    const timer = clock.setTimer(IDLE_MS + 1_000, () => {
      waiting.delete(threadId);
      void capture().session(threadId).catch(failed('session'));
    });
    waiting.set(threadId, timer);
  }
  function ended(runId: string): void {
    const run = store().tx((t) => {
      underAnswer(t, { ledger, nameOf, upToDate: proposalNow }, runId);
      const round = keepRound(t, { runId, newId, now: clock.now() });
      if (round !== null) keeper.arrived(round);
      return t.prepare('SELECT thread_id, source FROM runs WHERE id = ?').get([runId]);
    });
    if (run?.['source'] !== 'owner') return;
    void capture()
      .run(runId)
      .then(() => {
        store().tx((t) => offerSharing(t, reviewed()));
      })
      .catch(failed('capture'))
      .finally(() => later(String(run['thread_id'])));
  }
  /** Rounds of runs that ended while nobody listened, counted from the last one and not from today: a stop can be long. */
  function missedRounds(t: Tx): void {
    const last = Number(t.prepare('SELECT max(ended_at) AS at FROM runs').get()?.['at'] ?? 0);
    keepRounds(t, withoutRound(t, Math.min(clock.now(), last) - REDO_MS));
  }
  const withoutRound = (r: Reader, after: number): string[] =>
    r
      .prepare(
        `SELECT id FROM runs WHERE ended_at > ? AND id NOT IN (
           SELECT file_sha FROM chunks WHERE kind = 'round') ORDER BY rowid`,
      )
      .all([after])
      .map((r) => String(r['id']));
  function keepRounds(t: Tx, runs: readonly string[]): void {
    const strangers = new Strangers(t);
    for (const runId of runs) {
      const round = keepRound(t, { runId, newId, now: clock.now(), strangers });
      if (round !== null) keeper.arrived(round);
    }
  }
  /**
   * The rounds that waited for the owner's word about a device: all since the first that it had a part in, as the
   * question may have been open for long. A few at a time, so that nobody waits. A stop in between begins it again.
   */
  async function heldRounds(): Promise<void> {
    const from = store().readTx(roundsFrom);
    if (from === null) return;
    const runs = store().readTx((r) => withoutRound(r, from - 1));
    for (let n = 0; n < runs.length; n += ROUNDS_AT_ONCE) {
      if (stopped) return;
      store().tx((t) => keepRounds(t, runs.slice(n, n + ROUNDS_AT_ONCE)));
      await othersFirst();
    }
    if (stopped) return;
    // Another device may have been called theirs meanwhile, whose first word is older.
    store().tx((t) =>
      t.prepare('DELETE FROM meta WHERE key = ? AND value = ?').run([ROUNDS_FROM, String(from)]),
    );
  }
  /** What a device said and answered while the owner was still asked about it, which they have now called theirs. */
  async function comeIn(): Promise<void> {
    if (stopped) return;
    await heldRounds();
    await capture().redoAnswers();
    await capture().redo();
  }
  /** What was kept of a message whose words the owner has given to the vault since ("Save this") goes for good. */
  async function givenToVault(): Promise<void> {
    const refs = store().readTx((r) =>
      r
        .prepare(
          `SELECT DISTINCT f.id FROM vault_takes v JOIN messages m ON m.id = v.source JOIN facts f ON f.source_msg = m.id
           WHERE abs(v.created_at - m.created_at) > ?`,
        )
        .all([AT_ONCE_MS])
        .map((f) => String(f['id'])),
    );
    if (refs.length === 0) return;
    const purger = h.port('purger');
    const gathered = await purger.gather(refs);
    store().tx((t) => purger.begin(t, gathered, false));
    await purger.resume();
  }
  function saw(events: readonly EventRow[]): void {
    health.saw(events);
    if (events.some((e) => e.type === 'vault.saved')) void givenToVault().catch(failed('vault'));
    for (const e of events) {
      const p = e.payload as {
        runId?: string;
        state?: string;
        card?: { id: string; kind: string; state: string };
      };
      if (e.type === 'run.state' && p.runId !== undefined) {
        if (p.state === 'queued') wake();
        else if (ENDED.has(p.state ?? '')) ended(p.runId);
      } else if (e.type === 'card.updated' && p.card?.kind === 'question' && p.card.state === 'resolved')
        void capture().answered(p.card.id).catch(failed('answer'));
    }
  }
  const safely = (events: readonly EventRow[]): void => {
    try {
      saw(events);
    } catch (e) {
      log().error('memory.follow', e);
    }
  };

  /** What was left unread by a stop, or because its space was closed. A model may be asked here. */
  async function readRest(): Promise<void> {
    await capture().redo();
    for (const id of capture().unfinished()) later(id);
  }
  onSpaceOpened('memory', () => {
    if (stopped || unfollow === null) return;
    void capture().redoAnswers().then(readRest).catch(failed('redo'));
  });

  /** Brings the index to what the files say, where it has not followed each change. */
  function readFiles(t: Tx): void {
    const view = home().view(t);
    if (view === null) return;
    indexAll(t, index, view, (path, piece) =>
      originOfPart(t, home(), path, piece, home().lastChange(t, path)?.origin ?? 'untrusted'),
    );
  }

  let unfollow: (() => void) | null = null;
  return {
    async work(s: Store, attempt: Try): Promise<void> {
      unfollow ??= s.onCommit(safely);
      await forgetter.redo();
      await capture().redoAnswers();
      await givenToVault();
      if (!attempt.live()) return;
      s.tx((t) => {
        const last = t.prepare('SELECT last_run_at AS at FROM system_jobs WHERE name = ?').get([REVIEW])?.[
          'at'
        ];
        days.startFrom(typeof last === 'number' ? last : clock.now());
        readFiles(t);
        documents.tidy(t);
        missedRounds(t);
      });
      const lost = s.readTx((r) => {
        const view = home().view(r);
        return view === null ? [] : nowhereIn(view);
      });
      report(
        'notes',
        lost.length === 0 ? null : `no bot finds these notes, which name no space: ${lost.join(', ')}`,
      );
      // The start waits for no model.
      void heldRounds().then(readRest).catch(failed('redo'));
    },
    async stop(): Promise<void> {
      stopped = true;
      unfollow?.();
      unfollow = null;
      for (const t of waiting.values()) t.cancel();
      waiting.clear();
      capture().stop();
      embedder().stop?.();
      await capture().idle();
      retriever.stems.close();
    },
  };
}
const NOTHING: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}
