/**
 * The questions of lane L12, asked of the daemon out of a built Xinu Host the way a phone asks them. So what is measured
 * is what the owner gets: the release build under the runtime of the app, with the embedder that lies beside it.
 *
 *   node evals/memory/built-app.ts <app>
 *
 * It passes when 45 of the 50 direct questions find their row within ten and 37 of the 40 paraphrases within six, the
 * bars of the lane, and when the same daemon without its embedder misses the second bar and says so in Health. The model
 * that answers is a script; what it was given to read is what counts.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import type { Duplex, Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { systemClock } from '../../daemon/src/clock.ts';
import { NO_PRICE, PriceBook } from '../../daemon/src/models/prices.ts';
import { owner, signed } from '../../daemon/test/support/engine-start.ts';
import { FakeHelper } from '../../daemon/test/support/fake-helper.ts';
import { HostMemory } from '../../daemon/test/support/host-memory.ts';
import { modelOnSocket, ownFolder } from '../../daemon/test/support/model-socket.ts';
import { GONE, killOnEnd } from '../../daemon/test/support/on-end.ts';
import { freePort } from '../../daemon/test/support/program.ts';
import { ScriptedClients, type ScriptedDevice } from '../../daemon/test/support/scripted-client.ts';
import { ScriptedProvider, nothingToKeep } from '../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../daemon/test/support/scripted-provider/wire-server.ts';
import { accountId } from '../../daemon/test/support/sign-in.ts';
import { isMain } from '../../tools/src/lib.ts';
import { DAY, type Questions, type Space, evalLab, questions, world } from './lab.ts';
import { live } from './measures.ts';
import { holdsWithin, recalledIn } from './recalled.ts';

const WARM = 'What should I look at today?';
const [LOOK_MS, WAIT_MS] = [20, 60_000];
/** How long the vectors of the month may take, on a machine that is busy with something else. */
const VECTORS_MS = 10 * 60_000;
const ROUND_MS = 2_000;
/** The embedder sleeps five minutes after its last use. */
const AWAKE_MS = 4 * 60_000;
export const BARS = { direct: { least: 45, within: 10 }, near: { least: 37, within: 6 } };

/** Where the runtime and the files of the daemon are. */
export interface Built {
  runtime: string;
  folder: string;
}
export interface Answered {
  of: string;
  ask: string;
  items: string[];
  value: string;
}

async function sees(what: string, fn: () => boolean, tail: () => string): Promise<void> {
  const end = performance.now() + WAIT_MS;
  while (!fn()) {
    if (performance.now() > end) throw new Error(`it never happened: ${what}\n${tail()}`);
    await setTimeout(LOOK_MS);
  }
}

/** The month of `world.yaml` in a data folder, up to today, and a model on a socket that both spaces may use. */
async function month(t: TestContext, socket: string): Promise<{ data: string; now: Map<string, string> }> {
  const w = world();
  const x = evalLab(t);
  const last = Math.max(...[...w.facts, ...w.sensitive, ...w.canaries, ...w.changes].map((f) => f.day));
  x.clock.set(Date.now() - (last + 2) * DAY - x.clock.now());
  const { now } = await live(x, w);
  x.clock.set(Date.now() - 60_000 - x.clock.now());
  const at = x.clock.now();
  const account = accountId('H');
  const model = { id: 'own', contextTokens: 200_000, maxOutputTokens: 16_000 };
  const provider = {
    ...{ slug: 'home', wire: 'openai_compatible', socket, auth: 'none' },
    models: [{ ...model, capabilities: ['cache'], efforts: [] }],
  };
  x.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'A model at home', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([account, JSON.stringify({ provider })]);
    new PriceBook(() => x.store, x.clock).put(tx, {
      ...NO_PRICE,
      ...{ provider: 'home', model: 'own', source: 'owner', validFrom: 0 },
      ...{ input: 0, cached: 0, write: 0, output: 0 },
    });
    for (const space of ['personal', 'work']) {
      const value = {
        ...{ slug: 'home', kind: 'model', dataClasses: ['public', 'personal', 'work'], trains: 'no', socket },
        ...{ models: [{ model: 'own', role: 'primary' }], profiles: { [account]: true } },
      };
      signed(tx, { kind: 'provider_entry', key: `${space}/home`, value, at });
    }
    for (const key of ['day', 'month'])
      signed(tx, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at });
    // The key that signed this is a row of the test, and no phone of the owner's.
    tx.prepare("UPDATE devices SET kind = 'node'").run();
    // Those of the tests have the number of the real model, and would pass for its own.
    tx.prepare('DELETE FROM vectors').run();
    // From here on a Xinu Host answers.
    tx.prepare('DELETE FROM host_heard').run();
  });
  x.close();
  return { data: x.dir.root, now };
}

/** The month, a phone, a model that is a script, and the daemon of the app as a program of its own. */
export class BuiltApp {
  readonly #t: TestContext;
  readonly #data: string;
  readonly #port: number;
  readonly #now: Map<string, string>;
  readonly #provider: ScriptedProvider;
  readonly #phone: ScriptedDevice;
  readonly #lines: string[] = [];
  #host: Pick<FakeHelper, 'secrets' | 'memory'>;
  #isPaired = false;
  #end: (() => Promise<void>) | null = null;

  private constructor(
    t: TestContext,
    o: {
      data: string;
      port: number;
      now: Map<string, string>;
      provider: ScriptedProvider;
      phone: ScriptedDevice;
    },
  ) {
    this.#t = t;
    this.#data = o.data;
    this.#port = o.port;
    this.#now = o.now;
    this.#provider = o.provider;
    this.#phone = o.phone;
    const memory = new HostMemory();
    memory.trust(owner);
    this.#host = { secrets: new Map(), memory };
  }

  static async make(t: TestContext): Promise<BuiltApp> {
    const provider = new ScriptedProvider(
      {
        models: [{ provider: 'home', model: 'own', contextTokens: 200_000, capabilities: ['cache'] }],
        turns: [],
        answer: (seen) => nothingToKeep(seen) ?? { events: [{ text: 'Noted.' }, { stop: 'end' }] },
      },
      systemClock,
    );
    const server = await wireServer(t, {
      ...{ script: provider, clock: systemClock, provider: { openai_compatible: 'home' } },
    });
    const socket = join(ownFolder(t), 'model.sock');
    await modelOnSocket(t, socket, server);
    const { data, now } = await month(t, socket);
    const port = await freePort();
    const phone = new ScriptedClients(t, { port, clock: systemClock }).device('phone');
    return new BuiltApp(t, { data, port, now, provider, phone });
  }

  #tail = (): string => this.#lines.slice(-12).join('\n');

  async start(built: Built): Promise<void> {
    const args = ['--disable-sigusr1', join(built.folder, 'xinud.mjs')];
    const p = spawn(built.runtime, [...args, '--port', String(this.#port), '--data', this.#data], {
      env: { HOME: '/var/empty', PATH: '/usr/bin:/bin', TMPDIR: tmpdir() },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    killOnEnd(this.#t, p);
    const { secrets, memory } = this.#host;
    const helper = new FakeHelper({
      ...{ fixtures: {}, memory, stream: p.stdio[3] as Duplex },
      secrets: Object.fromEntries(secrets),
    });
    this.#host = helper;
    const from = this.#lines.length;
    for (const stream of [p.stdout, p.stderr] as Readable[])
      createInterface(stream).on('line', (l) => this.#lines.push(l));
    const isGone = (): boolean => p.exitCode !== null || p.signalCode !== null;
    await sees(
      'the daemon serves',
      () => isGone() || this.#lines.slice(from).some((l) => l.includes('"step":"work"')),
      this.#tail,
    );
    if (isGone()) throw new Error(`the daemon ended before it served:\n${this.#tail()}`);
    this.#end = async () => {
      const gone = once(p, 'close');
      p.kill('SIGTERM');
      await gone;
      this.#phone.drop();
    };
    if (this.#isPaired) return;
    const { qr } = await helper.call('daemon.pairing_begin', {});
    await this.#phone.pair(qr, { approveKeyKind: 'enclave' });
    this.#isPaired = true;
  }
  async stop(): Promise<void> {
    await this.#end?.();
    this.#end = null;
  }

  /** What the model was given to read beside this question, in a conversation of its own. */
  async ask(text: string, space: Space): Promise<string[]> {
    const { thread } = await this.#phone.change('POST', '/threads', { bot: 'primary', space });
    const from = this.#provider.seen.length;
    await this.#phone.send((thread as { id: string }).id, text);
    const read = (): string | undefined =>
      this.#provider.seen
        .slice(from)
        .filter((s) => s.tools.length > 0)
        .map((s) => s.blocks.map((b) => b.text ?? '').join('\n'))
        .find((words) => words.includes(text));
    await sees(`the model is asked: ${text}`, () => read() !== undefined, this.#tail);
    return recalledIn(read() ?? '');
  }

  /** Asks these, each about a row of the month. */
  async all(asks: Questions['recall']): Promise<Answered[]> {
    const spaces = new Map(world().facts.map((f) => [f.id, f.space]));
    const out: Answered[] = [];
    for (const { of, ask } of asks) {
      const items = await this.ask(ask, spaces.get(of) ?? 'work');
      out.push({ of, ask, items, value: this.#now.get(of) ?? '' });
    }
    return out;
  }

  /** What Health says of the embedder; null when it says nothing. */
  async embedderHealth(): Promise<string | null> {
    const { components } = await this.#phone.call('GET', '/health');
    const said = (components as { component: string; state: string; detail?: string }[]).find(
      (c) => c.component === 'memory.embedder' && c.state !== 'ok',
    );
    return said === undefined ? null : (said.detail ?? said.state);
  }

  /** Asks something, so that the embedder wakes, and waits until it answers. */
  async awake(): Promise<void> {
    await this.ask(WARM, 'personal');
    const socket = join(this.#data, 'run', 'embed.sock');
    try {
      await sees(
        'the embedder answers',
        () => ((statSync(socket, { throwIfNoEntry: false })?.mode ?? 0) & 0o777) === 0o600,
        this.#tail,
      );
    } catch (e) {
      throw new Error(`Health says of the embedder: ${await this.embedderHealth()}`, { cause: e });
    }
  }

  /**
   * Rows that the daemon makes vectors for and that have none, as `missingFrom` in the daemon counts them. The daemon
   * keeps its store to itself while it runs, so this reads a copy; null when a write fell between its two files.
   */
  withoutVector(): number | null {
    const copy = mkdtempSync(join(tmpdir(), 'xinu-count-'));
    try {
      for (const name of ['xinu.db', 'xinu.db-wal'])
        if (existsSync(join(this.#data, name))) cpSync(join(this.#data, name), join(copy, name));
      const db = new DatabaseSync(join(copy, 'xinu.db'));
      try {
        const row = db
          .prepare(
            `SELECT (SELECT count(*) FROM facts WHERE id NOT IN (SELECT item FROM vectors)) +
                    (SELECT count(*) FROM chunks WHERE kind NOT IN ('document', 'pending')
                       AND id NOT IN (SELECT item FROM vectors)) AS n`,
          )
          .get();
        return Number(row?.['n']);
      } finally {
        db.close();
      }
    } catch (e) {
      if ((e as { code?: string }).code !== 'ERR_SQLITE_ERROR') throw e;
      return null;
    } finally {
      rmSync(copy, GONE);
    }
  }
  /** Waits until the daemon has made the vectors of the month, as it does whenever the embedder is awake. */
  async vectorsMade(say: (line: string) => void): Promise<void> {
    const began = performance.now();
    let asked = began;
    let last = -1;
    for (let left = this.withoutVector(); left !== 0; left = this.withoutVector()) {
      const at = performance.now();
      if (left !== null && left !== last) {
        say(`${Math.round((at - began) / 1000)} s: ${left} rows without a vector`);
        last = left;
      }
      if (at - began > VECTORS_MS) {
        const faults = this.#lines.filter((l) => /"level":"(?:error|warn)"/.test(l)).slice(-12);
        throw new Error(`${last} rows still have no vector\n${faults.join('\n')}\n${this.#tail()}`);
      }
      if (at - asked > AWAKE_MS) {
        asked = at;
        await this.awake();
      }
      await setTimeout(ROUND_MS);
    }
  }
}

const found = (all: readonly Answered[], within: number): Answered[] =>
  all.filter((a) => holdsWithin(a.items, a.value, within));

interface Score {
  direct: number;
  near: number;
}
async function score(x: BuiltApp, name: string): Promise<Score> {
  const { recall, paraphrase } = questions();
  const [direct, near] = [await x.all(recall), await x.all(paraphrase)];
  const of = (all: Answered[], what: string, within: number): number => {
    const there = found(all, within);
    console.log(`${name}: ${there.length} of ${all.length} ${what} within ${within}`);
    for (const a of all.filter((q) => !there.includes(q))) console.log(`    missed ${a.of}: ${a.ask}`);
    return there.length;
  };
  return {
    direct: of(direct, 'direct questions', BARS.direct.within),
    near: of(near, 'paraphrases', BARS.near.within),
  };
}

async function main(app: string): Promise<boolean> {
  const clean: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void clean.push(fn) } as unknown as TestContext;
  try {
    const folder = join(app, 'Contents', 'Resources', 'daemon');
    const built: Built = { runtime: join(folder, 'xinud'), folder };
    const x = await BuiltApp.make(t);
    await x.start(built);
    await x.awake();
    await x.vectorsMade(console.log);
    const real = await score(x, 'as built');
    const said = await x.embedderHealth();
    await x.stop();

    // The same without the model, to show that these questions need it and that nobody has to guess that it is gone.
    const poor = join(mkdtempSync(join(tmpdir(), 'xinu-words-')), 'daemon');
    clean.push(() => rmSync(join(poor, '..'), GONE));
    cpSync(folder, poor, { recursive: true });
    rmSync(join(poor, 'embedder'), { recursive: true });
    await x.start({ runtime: join(poor, 'xinud'), folder: poor });
    const words = await score(x, 'without the embedder');
    const warned = await x.embedderHealth();
    await x.stop();
    const checks: [string, boolean][] = [
      [`at least ${BARS.direct.least} direct questions`, real.direct >= BARS.direct.least],
      [`at least ${BARS.near.least} paraphrases`, real.near >= BARS.near.least],
      ['Health has nothing to say of the embedder', said === null],
      ['without the embedder the paraphrases miss their bar', words.near < BARS.near.least],
      ['and Health says why', warned?.includes('by words alone') === true],
    ];
    for (const [what, ok] of checks) console.log(`${ok ? 'pass' : 'MISS'}  ${what}`);
    return checks.every(([, ok]) => ok);
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}

if (isMain(import.meta.url)) {
  const [app, ...more] = process.argv.slice(2);
  if (app === undefined || more.length > 0) throw new Error('usage: built-app.ts <app>');
  process.exitCode = (await main(app)) ? 0 : 1;
}
