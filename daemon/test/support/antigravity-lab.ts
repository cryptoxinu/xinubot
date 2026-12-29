import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, ModelSignIn } from '@xinu/proto';
import { antigravityPlanModule } from '../../src/runtime/antigravity-plan/index.ts';
import { NEXT, SECOND, act } from './codex-lab.ts';
import { signed } from './engine-start.ts';
import { FakeAntigravity, type FakeOptions, GOOD_CODE } from './fake-antigravity.ts';
import { doors } from './three-models.ts';
import { fakeTool, words } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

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
      google = new FakeAntigravity(join(root, 'stand-in'), { logins, ...o });
      return antigravityPlanModule({ folder: root, start: google.start, isOpen: true });
    },
  });
  assert.ok(google !== null, 'the daemon has no such part');
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  const account = String(row?.['id']);
  const models = [{ id: MODEL, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  // The entry that was signed first names the model that answers first, so signing it anew keeps its place.
  const [entry] = d.rows("SELECT created_at FROM policy_items WHERE key = 'personal/fake'");
  const at = Number(entry?.['created_at']) - 1;
  d.store.tx((tx) => {
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([
      JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'antigravity', models } }),
      account,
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
