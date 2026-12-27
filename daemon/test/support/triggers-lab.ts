import type { TestContext } from 'node:test';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Engine } from '../../src/engine/engine.ts';
import { faultPoints, watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import type { StillTrue } from '../../src/scheduler/registries.ts';
import { type Occurrence, occurrencesWhere } from '../../src/scheduler/rows.ts';
import type { WatchFolder } from '../../src/scheduler/triggers/folder-ears.ts';
import { triggersModule } from '../../src/scheduler/triggers/module.ts';
import {
  type FoundFiring,
  type Look,
  type SourceName,
  type TriggerSource,
  type Watch,
  registerTriggerSource,
} from '../../src/scheduler/triggers/port.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { jsonBlob } from '../../src/tools/stored.ts';
import { automation } from './automations.ts';
import { rest } from './engine-start.ts';
import { putBot } from './put-bot.ts';
import { type SchedulerLab, schedulerLab } from './scheduler-lab.ts';
import type { Script } from './scripted-worker.ts';
import { NO_LABELS } from './temp-store.ts';

/** A place outside that things come into. It outlives the daemon, as a mailbox does. */
export class Feed implements TriggerSource {
  items: FoundFiring[] = [];
  /** Those that were looked at, by automation. */
  looks: string[] = [];
  /** So many at one look. */
  page = 100;
  every: number | null = 5;
  fails: (() => Error) | null = null;
  /** A look waits for it. */
  gate: Promise<unknown> | null = null;
  /** A time that it knows. */
  at: number | null = null;
  /** For one that has to ask its service before the work. */
  confirm?: NonNullable<TriggerSource['confirm']>;
  names?: NonNullable<TriggerSource['names']>;
  holds: (keys: readonly string[], when: 'start' | 'delivery') => StillTrue = (keys) => ({ keys });

  add(key: string, event: JsonObject = {}, labels: Labels = NO_LABELS): void {
    this.items.push({ key, event: { key, ...event }, labels });
  }
  everyMinutes(): number | null {
    return this.every;
  }
  begin(): Json {
    return { seen: this.items.length };
  }
  nextAt(): number | null {
    return this.at;
  }
  recheck(_: unknown, __: Watch, keys: readonly string[], when: 'start' | 'delivery'): StillTrue {
    return this.holds(keys, when);
  }
  async poll(w: Watch, state: Json | null): Promise<Look> {
    this.looks.push(w.slug);
    const { seen } = state as { seen: number };
    const [upTo, fails, gate] = [Math.min(this.items.length, seen + this.page), this.fails, this.gate];
    await gate;
    if (fails !== null) throw fails();
    return {
      firings: this.items.slice(seen, upTo),
      state: { seen: upTo },
      ...(upTo < this.items.length ? { more: true as const } : {}),
    };
  }
}

export const ACCOUNTS = {
  mail: 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ1',
  calendar: 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ2',
  slack: 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ3',
} as const;
export const byMail: Trigger = { kind: 'message', account: ACCOUNTS.mail, filter: [] };
export const bySlack: Trigger = { kind: 'message', account: ACCOUNTS.slack, filter: [] };

export interface TriggersLab extends SchedulerLab {
  /** Something is new there: the daemon is told, as a connection that listens tells it. */
  tell(name: SourceName): Promise<void>;
  /** What a run was given, by the firing that began it. */
  givenTo(o: Occurrence): string;
  /** The firings that started something, each with all it stands for. */
  groups(slug: string): Occurrence[][];
  putBots(...slugs: string[]): Promise<void>;
  /** What Xinu Host keeps. It outlives the daemon. */
  secrets: Map<string, string>;
  /** One of another bot, with the signature of the owner. */
  makeFor(bot: string, a: Automation): Promise<void>;
}

/** The scheduler with the module of the triggers, three accounts in `personal` and the sources that a test gives. */
export async function triggersLab(
  t: TestContext,
  sources: Partial<Record<SourceName, TriggerSource>> = {},
  o: {
    modules?: (dir: DataDir) => DaemonModule[];
    wire?: (h: Host) => void;
    watchFolder?: WatchFolder;
    isOffline?: () => boolean;
  } = {},
): Promise<TriggersLab> {
  const secrets = new Map<string, string>();
  const triggers: DaemonModule[] = [];
  const lab = await schedulerLab(t, {
    needs: ['triggers'],
    ...(o.isOffline === undefined ? {} : { isOffline: o.isOffline }),
    modules: (dir) => {
      triggers.push(triggersModule({ ...o, dir, hookPort: 0 }));
      return [...(o.modules?.(dir) ?? []), ...triggers.slice(-1)];
    },
    wire(h) {
      h.provide('secretSource', {
        get(name) {
          const value = secrets.get(name);
          return value === undefined
            ? Promise.reject(new XinuError('not_found', 'no such secret'))
            : Promise.resolve(value);
        },
      });
      h.provide('secretCarrier', {
        put: (name, value) => Promise.resolve(void secrets.set(name, value)),
        aside: () => Promise.reject(new Error('nobody asks for it here')),
      });
      for (const [name, source] of Object.entries(sources) as [SourceName, TriggerSource][])
        registerTriggerSource(name, source);
      o.wire?.(h);
    },
  });
  const { b } = lab;
  const abandon = b.f.abandon.bind(b.f);
  b.f.abandon = () => {
    abandon();
    // The system takes back the port of a process that was killed. Here it would stay open, and this file would not end.
    void triggers.at(-1)?.stop?.(0);
  };
  b.tx((x) => {
    for (const [kind, account] of Object.entries(ACCOUNTS))
      x.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', ?, ?, 'ok', 0, 1, 1, 1, '{}', 0)`,
      ).run([account, kind, `My ${kind}`]);
  });
  const more: Omit<TriggersLab, keyof SchedulerLab> = {
    secrets,
    async tell(name) {
      b.port('sourceChanged')(name);
      await rest();
    },
    givenTo: (o) =>
      b.read((r) =>
        r
          .prepare("SELECT blocks FROM messages WHERE run_id = ? AND origin = 'untrusted' ORDER BY n")
          .all([o.runId ?? ''])
          .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((x) => x.text))
          .join('\n'),
      ),
    groups: (slug) =>
      b.read((r) =>
        occurrencesWhere(r, 'automation = ? AND folded_into IS NULL', [slug]).map((first) => [
          first,
          ...occurrencesWhere(r, 'folded_into = ?', [first.id]),
        ]),
      ),
    async putBots(...slugs) {
      const { host } = b.f;
      if (host === null) throw new Error('no daemon is there');
      const at = b.clock.now();
      b.tx((x) => {
        for (const slug of slugs)
          putBot(host, x, { slug, spaces: ['personal'], soul: `${slug} helps.\n`, at });
      });
      await rest();
    },
    async makeFor(bot, a) {
      const made = lab.propose(a, { bot });
      if (!made.free) await lab.sign(made);
    },
  };
  // `versions` of the lab is a getter, and stays one: a daemon that starts again has others.
  return Object.assign(Object.create(lab) as SchedulerLab, more);
}

/** A run that can do nothing but answer: its words stand in its step, where the loop keeps them. */
export const speaks =
  (lab: SchedulerLab, ...answers: string[]): Script =>
  (ctx) => {
    for (const text of answers) {
      const { id } = ctx.beginStep({ kind: 'model' });
      const output = {
        role: 'assistant',
        parts: [{ kind: 'text', block: { type: 'text', text }, labels: NO_LABELS }],
      };
      const step = { v: 2, sessionId: 'ses_1', ref: null, input: [], through: 0, output };
      const blob = jsonBlob(lab.b.port('blobs'), step, { origin: 'agent', labels: NO_LABELS });
      ctx.commit((x) => {
        blob.put(x);
        x.prepare("UPDATE steps SET session_id = 'ses_1', result_blob = ? WHERE id = ?").run([
          blob.sha256,
          id,
        ]);
      });
    }
    ctx.commit((x) => void ctx.takeInputs(x));
    return { state: 'nothing_to_do' };
  };

/** Runs a script that finds nothing, each time something comes. */
export const watches = (slug: string, trigger: Trigger, more: Partial<Automation> = {}): Automation =>
  automation({ slug, name: `On ${slug}`, trigger, ...more });

/**
 * Lets the process die at the nth of these points from now: its database is closed under it, in the middle of a
 * transaction too, so nothing that it does after that is written. Says where that was.
 */
export function dieAt(
  lab: SchedulerLab,
  nth: number,
  isNear: (point: string) => boolean,
): { where: () => string | null } {
  let where: string | null = null;
  let left = nth;
  watchFaults((point) => {
    if (where !== null || !isNear(point) || --left > 0) return;
    where = point;
    const { f } = lab.b;
    const e = lab.b.port('engine') as Engine;
    // Its timers end with it.
    e.stopping = true;
    e.queue.close();
    e.wakes.close();
    const abandon = f.abandon.bind(f);
    f.abandon();
    // It is gone, so the crash that follows has nothing to put away.
    f.abandon = () => void (f.abandon = abandon);
    throw new Error(`killed at ${point}`);
  });
  return { where: () => where };
}
export const watchPoints = (): string[] => faultPoints().filter((p) => p.includes('_watch_'));
