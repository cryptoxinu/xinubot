import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, ModelSignIn } from '@xinu/proto';
import { rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { claudePlanModule } from '../../src/runtime/claude-plan/module.ts';
import { codexPlanModule } from '../../src/runtime/codex-plan/index.ts';
import { wordOf } from '../../src/runtime/codex-plan/rpc.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { Eyes } from '../pictures/support/eyes.ts';
import { withShortLegs } from './checkpoints.ts';
import { signed } from './engine-start.ts';
import { FakeCodex, type FakeCodexOptions } from './fake-codex.ts';
import { PlanProbe, type Step } from './plan-daemon.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { SignIn } from './sign-in.ts';
import { posting } from './strangers.ts';
import { doors } from './three-models.ts';
import { fakeTool, words } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** The model that answers when the plan does not. */
export const SECOND = {
  ...{ id: '2', label: 'Another', slug: 'other', wire: 'openai' as const, model: 'second' },
  role: 'primary' as const,
};
export const NEXT = { events: [{ text: 'From your next model.' }, { stop: 'end' as const }] };

export interface Lab extends WholeDaemon {
  codex: FakeCodex;
  account: string;
  desk: ReturnType<typeof fakeTool>;
  /** It writes to somebody, for which the owner is asked. */
  post: ReturnType<typeof fakeTool>;
}
/** The whole daemon, whose first sign-in is a ChatGPT plan that the owner has signed in to and signed for. */
export async function lab(
  t: TestContext,
  o: FakeCodexOptions = {},
  says: {
    trains?: string;
    plan?: boolean;
    claude?: Step[];
    third?: Omit<SignIn, 'baseUrl' | 'keyName'>;
    /** The part of Xinu Host that reads pictures. */
    eyes?: Eyes;
    /** What the models answer that are no plan. */
    turns?: (seen: Seen) => Turn;
    /** After so many steps a leg of the run is over (L87). */
    stepLimit?: number;
    /** The daemon before this one, which has ended. All that it left is there: the sign-in, what was signed, the runs. */
    again?: Lab;
  } = {},
): Promise<Lab> {
  const codex = new FakeCodex({ models: [{ id: 'main', window: 200_000 }], ...o });
  const desk = fakeTool('desk', { read: { does: () => words('the lamp is blue') } });
  const post = posting();
  const d = await wholeDaemon(t, says.turns ?? [NEXT, NEXT, NEXT], {
    ...{ tools: [desk, post], signIns: [SECOND, ...(says.third === undefined ? [] : [says.third])] },
    ...(says.eyes === undefined ? {} : { fixtures: says.eyes.fixtures }),
    ...(says.again === undefined
      ? {}
      : { again: { root: says.again.root, secrets: Object.fromEntries(says.again.mac.secrets) } }),
    swap: (m, root) => {
      if (m.name === 'claude-plan' && says.claude !== undefined)
        return claudePlanModule({
          // It is billed under `other`, which the lane has to look up, as a key can hold the vendor's own name.
          transport: new PlanProbe(says.claude),
          billing: () => ({ planOnly: true, overageEnabled: false }),
          loginRoot: join(root, 'claude', 'login'),
          workDir: (thread) => join(root, 'claude', 'work', thread),
        });
      if (m.name === 'agent-loop' && says.stepLimit !== undefined) return withShortLegs(m, says.stepLimit);
      if (m.name !== 'codex-plan') return m;
      codex.o.logins = join(root, 'runtimes', 'logins', 'codex');
      return codexPlanModule({ folder: root, start: codex.start });
    },
  });
  if (says.eyes !== undefined) says.eyes.folder = dataDir(d.root).blobs;
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  const account = String(row?.['id']);
  if (says.again !== undefined) return { ...d, codex, account, desk, post };
  const models = [{ id: 'main', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  const billing = { plan: says.plan !== false, overage: false, account };
  // The entry that was signed first names the model that answers first, so signing it anew keeps its place.
  const [entry] = d.rows("SELECT created_at FROM policy_items WHERE key = 'personal/fake'");
  const at = Number(entry?.['created_at']) - 1;
  d.store.tx((tx) => {
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([
      JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'codex', models } }),
      account,
    ]);
    const value: JsonObject = {
      ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: says.trains ?? 'no' },
      ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [account]: true }, billing },
    };
    signed(tx, { kind: 'provider_entry', key: 'personal/fake', value, at, version: 2 });
  });
  return { ...d, codex, account, desk, post };
}
export const act = async (
  d: WholeDaemon,
  id: string,
  what: 'start' | 'cancel' | 'sign_out',
): Promise<ModelSignIn> =>
  (await d.phone.change('POST', `/models/sign-ins/${id}`, { act: what }))['signIn'] as unknown as ModelSignIn;
/** As the owner does it in the app, until the program has said how it went. */
export async function signIn(d: WholeDaemon & { account: string }): Promise<ModelSignIn> {
  let s = await act(d, d.account, 'start');
  for (let n = 0; n < 500 && ['waiting', 'getting_ready'].includes(s.state); n++) {
    await new Promise((go) => setTimeout(go, 10));
    s = (await doors(d)).signIns.find((x) => x.id === d.account) ?? assert.fail('it is not in the list');
  }
  return s;
}
export async function send(
  d: WholeDaemon,
  text: string,
  thread?: string,
): Promise<{ run: string; state: string; said: string }> {
  const run = wordOf((await d.phone.send(thread ?? (await d.thread()), text))['runId']);
  const state = await d.settled(run);
  const said = d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run)
    .map((r) => String(r['blocks']))
    .join('\n');
  return { run, state, said };
}

/** Makes the sign-in of `other` one at a Claude plan, at which the owner has signed in and for whose bill they signed. */
export function asClaudePlan(d: Lab): string {
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'other'");
  const models = [{ id: 'second', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  const provider = { slug: 'other', kind: 'plan_login', runtime: 'claude', models };
  const id = String(row?.['id']);
  const [entry] = d.rows("SELECT value, created_at FROM policy_items WHERE key = 'personal/other'");
  const billing = { plan: true, overage: false, account: id };
  const value = { ...(JSON.parse(String(entry?.['value'])) as JsonObject), billing };
  const at = Number(entry?.['created_at']);
  d.store.tx((tx) => {
    signed(tx, { kind: 'provider_entry', key: 'personal/other', value, at, version: 2 });
    rememberAccount(tx, id, { email: 'owner@example.test', organization: 'Acme' }, 0);
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), id]);
  });
  return id;
}
