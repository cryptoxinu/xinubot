import type { TestContext } from 'node:test';
import type { Json, MandateChangeAnswer, MandateOffer } from '@xinu/proto';
import { attentionRulesModule } from '../../src/attention/rules.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import { HABITS_REFUSED } from '../../src/house/rules/refusal.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import type { Automation, AutomationId } from '../../src/scheduler/automation.ts';
import { schedulerModule } from '../../src/scheduler/module.ts';
import type { Disk } from '../../src/scheduler/ready/free-disk.ts';
import { type Occurrence, type Stored, occurrencesWhere, readStored } from '../../src/scheduler/rows.ts';
import type { Ran, ScriptJob, Scripts } from '../../src/scheduler/scripts.ts';
import type { Asked, Proposed, Versions } from '../../src/scheduler/versions.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { type BotsTest, botsStart } from './bots-start.ts';
import { rest } from './engine-start.ts';
import { signSheet } from './mandates.ts';
import { FakePushes } from './pushes.ts';
import { putItem, signLimit } from './signer.ts';
import type { Script as RunScript } from './scripted-worker.ts';
import { NO_LABELS } from './temp-store.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** Monday, 18 January 2027 at 09:00 in Berlin. */
export const NINE = Date.UTC(2027, 0, 18, 8);

/** Stands for the sandbox: answers with what the test says, and holds a script when it is told to. */
export class FakeScripts implements Scripts {
  readonly seen: ScriptJob[] = [];
  answer: (j: ScriptJob) => Json | Promise<Json> = () => ({ result: 'nothing' });
  /** The most that were at work together. */
  most = 0;
  #now = 0;

  async run(j: ScriptJob, signal: AbortSignal): Promise<Ran> {
    this.seen.push(j);
    this.most = Math.max(this.most, ++this.#now);
    try {
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
      });
      const output = await Promise.race([Promise.resolve(this.answer(j)), stopped]);
      return { output: JSON.stringify(output), exitCode: 0, durationMs: 1 };
    } finally {
      this.#now -= 1;
    }
  }
}

export interface SchedulerLab {
  b: BotsTest;
  scripts: FakeScripts;
  /** What the phone was told. */
  pushes: FakePushes;
  versions: Versions;
  /** Puts it in force: at once when it is free, else with the owner's signature. */
  make(a: Automation, from?: Partial<Asked>): Promise<Proposed>;
  propose(a: Automation, from?: Partial<Asked>): Proposed;
  sign(...made: Proposed[]): Promise<void>;
  stored(slug?: string): Stored;
  all(slug?: string): Occurrence[];
  states(slug?: string): string[];
  notices(code?: string): string[];
  /** The cards of this kind, as text. */
  told(kind: string): string[];
  /** `run`: the most that one run may cost, when a test needs more than usual. */
  limits(day: number, month: number, run?: number): void;
  runs(): { id: string; state: string; occurrence: string | null }[];
  pass(ms: number, step?: number): Promise<void>;
}
export const id = (slug = 'shop'): AutomationId => ({ bot: 'primary', slug });
/** A run that shows the owner something. */
export const tells =
  (markdown = 'The shop has it again.'): RunScript =>
  (ctx) => {
    ctx.commit((t) => {
      ctx.takeInputs(t);
      say(t, ctx, markdown);
    });
    return { state: 'succeeded' };
  };
const say = (
  t: Parameters<Parameters<RunContext['commit']>[0]>[0],
  ctx: RunContext,
  markdown: string,
): void =>
  void t.putCard({
    ...{ kind: 'text', threadId: ctx.run.threadId, runId: ctx.run.id, createdBy: 'bot', labels: NO_LABELS },
    body: { markdown },
  });

/** The real store, engine, policy, bots and scheduler, a phone in Berlin at nine in the morning, and no model. */
export async function schedulerLab(
  t: TestContext,
  o: {
    wire?: (h: Host) => void;
    zone?: string;
    disk?: Disk;
    isOffline?: () => boolean;
    modules?: (dir: DataDir) => DaemonModule[];
    /** The real tools, for a test that provides their registry in `wire`. */
    tools?: (dir: DataDir) => DaemonModule[];
    /** Those of `modules` that have begun before the test goes on. */
    needs?: string[];
  } = {},
): Promise<SchedulerLab> {
  const scripts = new FakeScripts();
  const pushes = new FakePushes();
  const wire = (h: Host): void => {
    pushes.wire(h);
    o.wire?.(h);
  };
  const b = await botsStart(t, wire, o.tools, (dir) => [
    attentionRulesModule(),
    ...(o.modules?.(dir) ?? []),
    schedulerModule({
      ...{ dir, scripts, offersRefused: HABITS_REFUSED, isOffline: o.isOffline ?? (() => false) },
      ...(o.disk === undefined ? {} : { disk: o.disk }),
    }),
  ]);
  b.worker.usual = (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    return { state: 'nothing_to_do' };
  };
  b.tx((x) => x.prepare("UPDATE devices SET kind = 'phone', time_zone = ?").run([o.zone ?? 'Europe/Berlin']));
  const lab: SchedulerLab = {
    ...{ b, scripts, pushes },
    get versions() {
      return b.port('automations') as Versions;
    },
    propose: (a, from = {}) =>
      b.tx((x) =>
        lab.versions.propose(x, a, { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], ...from }),
      ),
    async sign(...made) {
      b.tx((x) =>
        lab.versions.enable(
          x,
          made.map((m) => m.ref),
          'enable',
          { deviceId: b.phone.deviceId },
        ),
      );
      await rest();
    },
    async make(a, from) {
      const made = lab.propose(a, from);
      if (made.free) await rest();
      else await lab.sign(made);
      return made;
    },
    stored: (slug) => b.read((r) => readStored(r, id(slug))),
    all: (slug) => b.read((r) => occurrencesWhere(r, 'automation = ?', [slug ?? 'shop'])),
    states: (slug) => lab.all(slug).map((x) => x.state),
    notices: (code) =>
      b
        .cards('notice')
        .filter((c) => code === undefined || c.body['code'] === code)
        .map((c) => c.body['text'] as string),
    told: (kind) => b.cards(kind).map((c) => (c.body['markdown'] ?? c.body['text']) as string),
    limits(day, month, run) {
      b.tx((x) => {
        for (const [key, value] of Object.entries({ day, month, ...(run === undefined ? {} : { run }) })) {
          const body = { ceilingMicro: Math.round(value * 1_000_000) };
          const [at, epoch] = [b.clock.now(), epochOf(x)];
          putItem(x, {
            ...{ kind: 'limit', key, value: body, at },
            signature: signLimit(b.phone, { key, ...body, epoch, at }),
          });
        }
      });
    },
    runs: () =>
      b.read((r) =>
        r
          .prepare("SELECT id, state, occurrence_id FROM runs WHERE source = 'automation' ORDER BY id")
          .all([])
          .map((x) => ({
            ...{ id: String(x['id']), state: String(x['state']) },
            occurrence: x['occurrence_id'] as string | null,
          })),
      ),
    async pass(ms, step = ms) {
      for (let left = ms; left > 0; left -= step) await b.clock.advance(Math.min(step, left));
      await rest();
    },
  };
  // The tests count from nine in the morning.
  b.clock.set(NINE - b.clock.now());
  const isReady = async (): Promise<void> => {
    for (const name of ['scheduler', ...(o.needs ?? [])])
      if ((await b.f.host?.need(name)) !== 'ready') throw new Error(b.f.lines.join(''));
    pushes.follow(b.f.host);
    await rest();
  };
  await isReady();
  const crash = b.crash.bind(b);
  b.crash = async (meanwhile) => {
    await crash(meanwhile);
    // While everything is paused the routines do not start. The test ends the pause and waits for them.
    await isReady().catch((e: unknown) => {
      if (!(e instanceof XinuError && e.code === 'paused')) throw e;
    });
  };
  lab.limits(10, 100);
  await rest();
  return lab;
}

/** A mandate that lets this bot make the job of this name. */
export async function jobMandate(lab: SchedulerLab, name: string, days: number): Promise<string> {
  const { b } = lab;
  const offer = await b.route<MandateOffer>('POST /mandates/pending', {
    body: {
      clientOpId: `op-${name}-0001`,
      draft: {
        ...{ bot: 'primary', space: 'personal', purpose: 'Looks after the shop.' },
        balance: { modelDayMicro: 1_000_000, modelMonthMicro: 5_000_000 },
        notAfter: b.clock.now() + days * DAY,
        add: [
          {
            ...{ tool: 'schedule', operation: 'create', covers: ['automation'] },
            subject: { kind: 'job', bot: 'primary', name },
          },
        ],
      },
    },
  });
  const { mandates } = await b.route<{ mandates: MandateChangeAnswer[] }>('POST /mandates/confirm', {
    body: { clientOpId: `op-${name}-0002`, selections: [signSheet(b.phone, offer, { now: b.clock.now() })] },
  });
  const [made] = mandates;
  if (made === undefined) throw new Error('nothing was signed');
  return made.mandateId;
}
