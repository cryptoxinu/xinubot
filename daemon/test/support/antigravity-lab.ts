import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, ModelSignIn } from '@xinu/proto';
import { antigravityPlanModule } from '../../src/runtime/antigravity-plan/index.ts';
import { NEXT, SECOND, act } from './codex-lab.ts';
import { signed } from './engine-start.ts';
import { FakeAntigravity, type FakeOptions, GOOD_CODE, type Play } from './fake-antigravity.ts';
import { accountId } from './sign-in.ts';
import { doors } from './three-models.ts';
import { fakeTool, words } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** The plan answers so, as often as it is asked, where a test says nothing else. */
export const PLAN_SAID = 'From the plan of Google.';
const answers: Play = (a) => {
  a.use(10, 5);
  a.answer(PLAN_SAID);
};

/** As the owner chooses it. The program has it as `gemini-main-low` and `gemini-main-high`. */
export const MODEL = 'gemini-main';

export interface Lab extends WholeDaemon {
  google: FakeAntigravity;
  account: string;
  desk: ReturnType<typeof fakeTool>;
}
/** The whole daemon, whose first sign-in is a Google plan that the owner has signed for. The switch is on. */
export async function lab(
  t: TestContext,
  o: FakeOptions = {},
  says: { trains?: string; plan?: boolean } = {},
): Promise<Lab> {
  let google: FakeAntigravity | null = null;
  const desk = fakeTool('desk', { read: { does: () => words('the lamp is blue') } });
  const d = await wholeDaemon(t, [NEXT, NEXT, NEXT], {
    ...{ tools: [desk], signIns: [SECOND] },
    swap: (m, root) => {
      if (m.name !== 'antigravity-plan') return m;
      const logins = join(root, 'runtimes', 'logins', 'antigravity');
      google = new FakeAntigravity(join(root, 'stand-in'), {
        logins,
        plays: [answers, answers, answers],
        ...o,
      });
      return antigravityPlanModule({ folder: root, start: google.start, isOpen: true });
    },
  });
  assert.ok(google !== null, 'the daemon has no such part');
  // An account of its own, as in the app. That of the key goes: what was heard of its models says nothing of a plan's.
  const account = accountId('3');
  const models = [{ id: MODEL, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  // The entry that was signed first names the model that answers first, so signing it anew keeps its place.
  const [entry] = d.rows("SELECT created_at FROM policy_items WHERE key = 'personal/fake'");
  const at = Number(entry?.['created_at']) - 1;
  d.store.tx((tx) => {
    tx.prepare("DELETE FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'").run([]);
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'My plan', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([
      account,
      JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'antigravity', models } }),
    ]);
    const value: JsonObject = {
      ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: says.trains ?? 'no' },
      ...{ models: [{ model: MODEL, role: 'primary' }], profiles: { [account]: true } },
      billing: { plan: says.plan !== false, overage: false, account },
    };
    signed(tx, { kind: 'provider_entry', key: 'personal/fake', value, at, version: 2 });
  });
  return { ...d, google, account, desk };
}

export const stateOf = async (d: Lab): Promise<ModelSignIn> =>
  (await doors(d)).signIns.find((x) => x.id === d.account) ?? assert.fail('it is not in the list');

/** As the owner does it in the app: the page opens, and its code comes back. */
export async function signIn(d: Lab, code = GOOD_CODE): Promise<ModelSignIn> {
  await act(d, d.account, 'start');
  let s = await stateOf(d);
  assert.equal(s.state, 'waiting', JSON.stringify(s));
  await d.phone.change('POST', `/models/sign-ins/${d.account}`, { act: 'code', code });
  for (let n = 0; n < 500 && ['waiting', 'getting_ready'].includes(s.state); n++) {
    await new Promise((go) => setTimeout(go, 10));
    s = await stateOf(d);
  }
  return s;
}
