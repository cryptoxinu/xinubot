import type { TestContext } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { engineModule } from '../../../daemon/src/engine/module.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { Host, ModuleEntry } from '../../../daemon/src/host.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import { modelsModule } from '../../../daemon/src/models/module.ts';
import { NO_PRICE, PriceBook } from '../../../daemon/src/models/prices.ts';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import type { ModelInfo, TokenUsage } from '../../../daemon/src/models/types.ts';
import { bytesFor, systemTokens, toolTokens } from '../../../daemon/src/prompt/estimate.ts';
import { promptPart } from '../../../daemon/src/prompt/parts.ts';
import { type RouteHandler, type RouteInput, routes } from '../../../daemon/src/routes.ts';
import { agentLoopModule } from '../../../daemon/src/runtime/module.ts';
import trace from '../../../daemon/test/scripts/ten-turns.json' with { type: 'json' };
import { PatternRedactor } from '../../../daemon/src/redact/pattern-redactor.ts';
import type { OpenedStore } from '../../../daemon/src/store/index.ts';
import { DevAuditSink } from '../../../daemon/test/support/dev-audit.ts';
import { FakeGate } from '../../../daemon/test/support/fake-gate.ts';
import { FakePolicy } from '../../../daemon/test/support/fake-policy.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { fakeModule, fakeStart } from '../../../daemon/test/support/fake-start.ts';
import { quickStore } from '../../../daemon/test/support/quick-store.ts';
import { DEVICE, NO_LABELS, typed } from '../../../daemon/test/support/temp-store.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { withoutHost } from '../../../daemon/test/support/without-host.ts';
import { cacheShare } from '../../src/cache-share.ts';
import { USED } from '../../src/usage.ts';
import type { ProviderSpec } from '../models/lab.ts';
import { type Verdict, verdictOf } from '../models/cache.ts';

const LONGEST_TURN_MS = 5 * 60_000;
/** Names, ids and brackets around the words take a little of each size. */
const AROUND = 25;
/** Invented words of about so many tokens. */
function text(tokens: number, mark: string): string {
  let made = '';
  for (let i = 0; made.length < bytesFor(tokens); i++)
    made += `${mark} ${i}: the lantern hangs by the gate. `;
  return made.slice(0, bytesFor(Math.max(1, tokens - AROUND)));
}

export interface TraceReport {
  provider: string;
  model: string;
  /** `incomplete`: not every turn came to its end, so nothing was learned. */
  verdict: Verdict | 'incomplete';
  /** Cached tokens over all input tokens for each turn; null where the provider stated no count. */
  shares: (number | null)[];
  requests: number;
  costMicro: number;
  trouble?: string;
}

/**
 * The ten-turn trace of 06-verification.md, 4.13, played warm by the product's own loop, engine and model layer against
 * one provider. The spending cap is the daemon's own limit. Everything that is sent is invented here.
 */
export async function playTrace(
  t: Pick<TestContext, 'after'>,
  o: { spec: ProviderSpec; key: string | null; capMicro: number },
): Promise<TraceReport> {
  const { spec, key } = o;
  const { slug } = spec;
  const baseUrl = spec.baseUrl ?? OWN_ADDRESS[spec.wire];
  if (baseUrl === undefined) throw new XinuError('invalid_argument', `${slug} needs a base address`);
  const clock = systemClock;
  const newId = idMaker(clock);
  const [account, thread, first] = [newId('acc'), newId('thr'), newId('thr')];
  const f = fakeStart(t as TestContext);
  let store!: OpenedStore;
  const gate = new FakeGate(() => store);
  const policy = new FakePolicy(() => gate);
  policy.allow('look.read');
  /** What the provider counted for each run, and whether it said how much came from its cache. */
  const counted = new Map<string, TokenUsage[]>();
  const running = { run: '' };
  let page = 0;
  let fill = 0;
  const look = fakeTool('look', {
    read: { does: () => words(text(trace.requests[1]?.adds ?? 0, `Page ${++page}, line`)) },
  });
  const stand = fakeModule('stand-ins-of-the-trace', {
    core: true,
    wire(h) {
      h.provide('gate', gate);
      h.provide('policy', policy);
      h.provide('audit', new DevAuditSink());
      h.provide('hostProbe', { sample: () => Promise.resolve({ loadPerCore: 0, freeDiskBytes: 2 ** 40 }) });
      h.provide('secretSource', {
        get: () =>
          key === null
            ? Promise.reject(new XinuError('provider_auth', `there is no key for ${slug}`))
            : Promise.resolve(key),
      });
    },
  });
  const parts = fakeModule('parts-of-the-trace', {
    core: true,
    wire(h: Host) {
      h.extend('toolRegistry', (r) => {
        r.register(look);
      });
      h.extend('modelClient', (c) => {
        const stream = c.stream.bind(c);
        c.stream = async function* (req, signal) {
          for await (const e of stream(req, signal)) {
            // One with a form to fill is no request of the talk: the daemon asks what an answer is (R-547).
            if (e.type === 'usage' && req.output === undefined)
              counted.set(running.run, [...(counted.get(running.run) ?? []), e.usage]);
            yield e;
          }
        };
      });
      promptPart('memory', () => Promise.resolve({ memory: text(fill, 'Fact'), spaceIndex: '' }));
      promptPart('volatile', () =>
        Promise.resolve({ recall: text(trace.volatile, 'Recalled'), openLoops: '', labels: NO_LABELS }),
      );
    },
  });
  const engine: ModuleEntry = { module: engineModule({ folder: f.dir.root }), whenPaused: true };
  // Every word of the trace is made up, so a server on this Mac may have it as well.
  const models = modelsModule({ vendorHere: () => true });
  const daemon = await f.start([stand, engine, models, agentLoopModule(), parts], {
    clock,
    steps: {
      // The usual one goes by a clock that stands still. The folder is gone afterwards.
      store: () =>
        (f.store = store =
          withoutHost(quickStore({ dir: f.dir, clock, redactor: new PatternRedactor(), log: f.log }))),
    },
  });
  const { host } = f;
  if (host === null) throw new XinuError('conflict', 'the daemon did not start');

  const provider = {
    slug,
    wire: spec.wire,
    baseUrl,
    auth: spec.auth ?? 'api_key',
    models: spec.models ?? [],
  };
  store.tx((tx) => {
    for (const id of [thread, first])
      tx.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, 'primary', 'personal', 'A trace', 1, ?, '[]', ?)`,
      ).run([id, JSON.stringify(NO_LABELS), clock.now()]);
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'A key', 'ok', 0, 1, 1, 1, ?, ?)`,
    ).run([account, JSON.stringify({ provider }), clock.now()]);
    for (const [model, [input, output]] of Object.entries(spec.prices ?? {}))
      new PriceBook(() => store, clock).put(tx, {
        ...{ ...NO_PRICE, input: Math.round(input * 1e6), output: Math.round(output * 1e6) },
        ...{ provider: slug, model, source: 'owner', validFrom: clock.now() },
      });
  });
  if ((await daemon.need('models')) !== 'ready')
    throw new XinuError('conflict', 'the model layer did not start');
  const model = spec.roles?.main ?? (await suggested(store, slug));
  if (model === undefined) throw new XinuError('not_found', `${slug} offers no model for a conversation`);
  store.tx((tx) => {
    const at = clock.now();
    // In a folder that is gone afterwards, for a text that is invented: no owner has said anything about a provider here.
    const entry = {
      ...{ slug, kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
      models: [{ model, role: 'primary' }],
    };
    signed(tx, { kind: 'provider_entry', key: `personal/${slug}`, value: entry, at });
    for (const limit of ['run', 'day', 'month'])
      signed(tx, { kind: 'limit', key: limit, value: { ceilingMicro: o.capMicro }, at });
  });

  /** Sends one message and waits for the end of its run; answers how it ended. */
  const ask = async (threadId: string, words_: string): Promise<{ run: string; state: string }> => {
    const { runId } = store.tx((tx) =>
      tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId: newId('msg'), threadId, blocks: typed(words_) }),
    );
    running.run = runId;
    host.port('engine').notify(threadId);
    for (const began = clock.now(); clock.now() - began < LONGEST_TURN_MS;) {
      const row = store.readTx((r) => r.prepare('SELECT state FROM runs WHERE id = ?').get([runId]));
      const state = String(row?.['state']);
      if (!['queued', 'running'].includes(state)) return { run: runId, state };
      await new Promise<void>((done) => clock.setTimer(20, done));
    }
    return { run: runId, state: 'too slow' };
  };

  // The prefix is filled up to its size with memory.
  const before = await ask(first, 'Answer with the number 1.');
  const prefix = JSON.parse(await firstPrefix(host, first)) as { tools: []; system: [] };
  fill = trace.prefix - toolTokens(prefix.tools) - systemTokens(prefix.system) + AROUND;

  const calls = trace.requests.length - 1;
  // A number is a result that code sees, so that nobody is asked what the answer is.
  const order = `Call the tool look with op "read" ${calls} times, each time alone and after the result of the last one. Then answer with the number 1 and nothing else.`;
  const shares: (number | null)[] = [];
  let trouble = before.state === 'succeeded' ? undefined : `the first request ended ${before.state}`;
  for (let n = 1; n <= trace.turns && trouble === undefined; n++) {
    const { run, state } = await ask(thread, `Turn ${n}. ${order}`);
    if (state !== 'succeeded') trouble = `turn ${n} ended ${state}`;
    const rows = counted.get(run) ?? [];
    // A share says nothing about a turn that was not played: the calls bring what each request adds.
    const made = look.ran.filter((r) => r.ctx.runId === run).length;
    if (trouble === undefined && (made !== calls || rows.length !== calls + 1))
      trouble = `turn ${n} made ${made} of ${calls} calls in ${rows.length} of ${calls + 1} requests`;
    const silent = rows.some((u) => u.unreported?.includes('cachedRead') === true);
    const share = cacheShare(rows.map((u) => ({ ...u, estimated: false })));
    shares.push(silent || share === 'unknown' ? null : share);
  }
  const used = store.readTx((r) => r.prepare(USED).get([]));
  return {
    ...{ provider: slug, model, shares, requests: Number(used?.['requests']) },
    verdict: trouble === undefined ? verdictOf(shares) : 'incomplete',
    costMicro: Number(used?.['cost_micro']),
    ...(trouble === undefined ? {} : { trouble }),
  };
}

/** The model that the product's own first entry for this provider names for talking. */
async function suggested(store: OpenedStore, slug: string): Promise<string | undefined> {
  const route = routes.get('GET /models') as RouteHandler<
    RouteInput<null, { provider: string; spaces: string }>,
    { models: ModelInfo[]; suggested: { entry: { models: { model: string; role?: string }[] } }[] }
  >;
  const q = { params: {}, query: { provider: slug, spaces: 'personal' }, body: null };
  const caller = { deviceId: DEVICE, kind: 'mac', epoch: 1 } as const;
  const prepared = await route.prepare?.(q, caller);
  const { response } = store.tx((tx) => route.handle(tx, q, caller, prepared));
  return response.suggested[0]?.entry.models.find((m) => m.role === 'primary')?.model;
}

/** The stored prefix of the only session of a thread. */
async function firstPrefix(host: Host, threadId: string): Promise<string> {
  const row = host.store.readTx((r) =>
    r.prepare('SELECT prefix_blob FROM sessions WHERE thread_id = ?').get([threadId]),
  );
  const parts: Uint8Array[] = [];
  for await (const part of host.port('blobs').open(String(row?.['prefix_blob']))) parts.push(part);
  return Buffer.concat(parts).toString();
}

const dollars = (micro: number): string => (micro / 1_000_000).toFixed(3);
/** Ids, numbers and results alone; no prompt and no answer. */
export function table(reports: readonly TraceReport[]): string {
  return reports
    .map((r) => {
      const shares = r.shares.map((s) => (s === null ? 'unknown' : s.toFixed(2))).join(' ');
      const why = r.trouble === undefined ? '' : ` (${r.trouble})`;
      const spent = `${r.requests} requests, $${dollars(r.costMicro)}`;
      return `${r.provider} ${r.model}: ${r.verdict}${why}; share by turn: ${shares}; ${spent}`;
    })
    .join('\n');
}
/** A provider that states no cache counts fails nobody; one that did not get to the end does. */
export const passedAll = (reports: readonly TraceReport[]): boolean =>
  reports.length > 0 && reports.every((r) => r.verdict === 'pass' || r.verdict === 'unknown');
