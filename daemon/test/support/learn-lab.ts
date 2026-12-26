import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { digestOf } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import { jobs } from '../../src/engine/registry.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { setAccessManifest } from '../../src/policy/registries.ts';
import { builtinSkills } from '../../src/skills/disk-source.ts';
import type { Doubted, Verdict } from '../../src/skills/learn/challenge.ts';
import { skillsModule } from '../../src/skills/module.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { Called } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { rest } from './engine-start.ts';
import { manifests } from './full-access.ts';
import { DAY, type SchedulerLab, schedulerLab } from './scheduler-lab.ts';
import { NO_LABELS } from './temp-store.ts';

export type Step = [op: string, status?: 'done' | 'failed'];
export interface LearnLab extends SchedulerLab {
  /** The bot whose work is looked back at, with a chat in Personal. */
  threadId: string;
  /** The owner says something, and the bot makes these calls and answers. Gives the id of the run. */
  turn(text: string, o?: { steps?: Step[]; loads?: string[]; threadId?: string }): Promise<string>;
  messageOf(runId: string): string;
  /** The job of the week. */
  week(): Promise<void>;
  /** So much time goes by at once, in which nothing is done: a day in steps takes the tests seconds. */
  leap(ms: number): Promise<void>;
  findings(): { kind: string; count: number; refs: string[] }[];
  call(ctx: RunContext, tool: string, operation: string, args?: JsonObject): Promise<Called>;
  /** What was put before the second opinion, and what it answers. */
  doubted: Doubted[];
  verdict: Verdict;
  /** Signs full access for every bot, for the list of this build. */
  fullAccess(): void;
}

/** The scheduler with the real skills and tools, a bot that works in Personal, and no model. */
export async function learnLab(t: TestContext): Promise<LearnLab> {
  const got: Partial<ReturnType<typeof wireTools>> = {};
  const doubted: Doubted[] = [];
  const all = manifests(PRESENT);
  let verdict: Verdict = { keep: true };
  const lab = await schedulerLab(t, {
    wire(h) {
      Object.assign(got, wireTools(h));
      h.provide('accessManifest', all);
      setAccessManifest(all);
      h.provide('presence', {
        active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
        connected: () => true,
      });
    },
    tools: ({ root }) => [
      coreToolsModule({
        folder: root,
        toTrash: () => Promise.resolve(),
        quarantined: () => Promise.resolve(false),
      }),
      skillsModule({
        ...{ folder: root, builtin: builtinSkills() },
        trials: { run: (_, path) => Promise.resolve({ path, trial: 'no_sandbox' }) },
        sceptic(d) {
          doubted.push(d);
          return Promise.resolve(verdict);
        },
      }),
    ],
  });
  const { b } = lab;
  if ((await b.f.host?.need('skills')) !== 'ready') throw new Error(b.f.lines.join('\n'));
  await rest();
  let calls = 0;
  const x: LearnLab = Object.assign(lab, {
    ...{ threadId: b.thread('personal'), doubted },
    async turn(text: string, o: { steps?: Step[]; loads?: string[]; threadId?: string } = {}) {
      b.worker.next.push((ctx) => {
        ctx.commit((x) => {
          ctx.takeInputs(x);
          for (const [n, [name, status = 'done']] of (o.steps ?? []).entries()) {
            const [tool = '', operation = ''] = name.split('.');
            x.prepare(
              `INSERT INTO steps (id, run_id, n, kind, tool, operation, labels, status, started_at, created_at)
               VALUES (?, ?, ?, 'tool', ?, ?, ?, ?, ?, 0)`,
            ).run([
              ...[b.newId('stp'), ctx.run.id, 100 + n, tool, operation, JSON.stringify(NO_LABELS)],
              ...[status, b.clock.now()],
            ]);
          }
          for (const key of o.loads ?? [])
            x.prepare('INSERT INTO skill_loads (run_id, skill, created_at) VALUES (?, ?, ?)').run([
              ...[ctx.run.id, key, b.clock.now()],
            ]);
          x.putMessage({
            ...{ threadId: ctx.run.threadId, role: 'bot', source: 'bot', origin: 'agent', runId: ctx.run.id },
            blocks: [{ type: 'text', text: 'Here it is.' }],
          });
        });
        return { state: 'succeeded' };
      });
      const runId = b.say(o.threadId ?? x.threadId, text);
      await rest();
      // Nobody answers in the same moment.
      await lab.pass(60_000);
      return runId;
    },
    messageOf: (runId: string) =>
      String(
        b.read((r) =>
          r.prepare("SELECT id FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY n").get([runId]),
        )?.['id'],
      ),
    async week() {
      const job = jobs.get('learn.collect');
      if (job === undefined) throw new Error('there is no such job');
      await job.fn();
      await rest();
    },
    async leap(ms: number) {
      await b.clock.jump(ms);
      await rest();
    },
    findings: () =>
      b.read((r) =>
        r
          .prepare('SELECT kind, count, refs FROM learn_findings ORDER BY kind, key')
          .all([])
          .map((f) => ({
            ...{ kind: String(f['kind']), count: Number(f['count']) },
            refs: JSON.parse(String(f['refs'])) as string[],
          })),
      ),
    call(ctx: RunContext, name: string, operation: string, args: JsonObject = {}) {
      const { executor } = got;
      if (executor === undefined) throw new Error('not wired');
      const id = `call_${++calls}`;
      return executor.call({ id, name: 'tool_call', args: { op: 'call', name, operation, args } }, ctx);
    },
    fullAccess: () => b.item('thing_setting', 'full_access', { choice: 'on', manifest: digestOf(PRESENT) }),
    verdict,
  });
  Object.defineProperty(x, 'verdict', {
    get: () => verdict,
    set(v: Verdict) {
      verdict = v;
    },
  });
  return x;
}

/** Three things that code can find: a correction twice, a detour twice, and the same steps in three runs. */
export async function threeFindings(lab: LearnLab): Promise<void> {
  await lab.turn('Plan the trip to Bern');
  await lab.turn('No, the hotel must have parking');
  await lab.pass(DAY, DAY / 4);
  await lab.turn('Plan the trip to Basel');
  await lab.turn('I told you: a hotel with parking');
  for (let i = 0; i < 2; i++)
    await lab.turn('What does the shop say?', { steps: [['web_fetch.fetch', 'failed'], ['browser.open']] });
  for (let i = 0; i < 3; i++)
    await lab.turn('My week please', { steps: [['calendar.list'], ['mail.search'], ['sheet.create']] });
}
