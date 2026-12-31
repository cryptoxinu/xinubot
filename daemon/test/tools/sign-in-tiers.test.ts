import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SignInFailure, SignInResult } from '../../src/browser/types.ts';
import { type SignInParts, signInTool } from '../../src/tools/sign-in/sign-in-tool.ts';
import type { ToolContext } from '../../src/tools/types.ts';

const ACCOUNT = 'acc_01JZ0000000000000000000000';

/** The tool with a way that answers in turn what it is told to, and a browser that only notes what is asked of it. */
function lab(answers: SignInResult[], known: 'ok' | SignInFailure | null | SignInParts['outcome'] = null) {
  const log: string[] = [];
  const site = { account: ACCOUNT, label: 'club' };
  const browser = {
    tabs: { ofRun: () => [] },
    doorOver: () => Promise.resolve(),
    sites: { begins: () => void log.push('begins') },
    refused: (id: string) => void log.push(`refused ${id}`),
    siteFor: () => site,
    take: () => Promise.resolve({ id: 'tab_1' }),
    isSignedIn: () => Promise.resolve(false),
    drop: () => Promise.resolve(void log.push('drop')),
    bySignIn: () => Promise.resolve(void log.push('owner')).then(() => ({ cardId: 'crd_1', until: 1 })),
  } as unknown as SignInParts['browser'];
  const tool = signInTool({
    ...{ browser, canClaim: () => true, outcome: typeof known === 'function' ? known : () => known },
    tiers: () => [
      {
        tier: 1,
        run: () => {
          log.push('send');
          return Promise.resolve(answers.shift() ?? assert.fail('it was asked once too often'));
        },
      },
    ],
  });
  const ask = async (runId: string): Promise<string> => {
    const ctx = {
      ...{
        runId,
        space: 'work',
        stepId: `step_${log.length}`,
        key: 'k',
        signal: new AbortController().signal,
      },
      clock: { now: () => 1 },
    } as unknown as ToolContext;
    const r = await tool.run('sign_in', { account: ACCOUNT }, ctx);
    if (r.wait !== undefined) return 'the owner';
    const [block] = r.content;
    const said = JSON.parse(block?.type === 'text' ? block.text : '{}') as { ok: boolean; reason?: string };
    return said.reason ?? 'ok';
  };
  return { log, ask, tool };
}

test('signin.refused_once: a login that the site refused stands at the account, and the same run sends it no second time', async () => {
  const x = lab([
    { ok: false, reason: 'rejected' },
    { ok: true, how: 'broker' },
  ]);
  assert.equal(await x.ask('run_1'), 'rejected');
  // Nobody counts as signed in there before the login goes (1340).
  assert.deepEqual(x.log, ['begins', 'send', `refused ${ACCOUNT}`, 'drop']);
  assert.equal(await x.ask('run_1'), 'the owner');
  assert.deepEqual(x.log.slice(4), ['begins', 'owner'], 'nothing was sent');
  assert.equal(await x.ask('run_2'), 'ok', 'another run is another order');
});

test('signin.refused_once: one that may have worked is not sent again either, and says nothing bad of the account', async () => {
  const x = lab([{ ok: false, reason: 'unconfirmed' }]);
  assert.equal(await x.ask('run_1'), 'unconfirmed');
  assert.equal(await x.ask('run_1'), 'the owner');
  assert.deepEqual(x.log, ['begins', 'send', 'drop', 'begins', 'owner']);
  // Nor after a restart, when only the rows know of it.
  const y = lab([], 'unconfirmed');
  assert.equal(await y.ask('run_1'), 'the owner');
  assert.deepEqual(y.log, ['begins', 'owner']);
});

test('card.own_answer: after a restart a sign-in is told from its own card, and not from another one of the run', async () => {
  const { tool } = lab([], (of) => ('card' in of && of.card === 'crd_1' ? 'denied' : 'ok'));
  const wait = { needs: 'sign_in', card: 'crd_1', expiresAt: 1 } as const;
  const end = { stepId: 'step_1', by: 'answer', wait, asked: ['crd_1'] } as const;
  const r = await tool.resume?.('sign_in', { account: ACCOUNT }, { runId: 'run_1' } as ToolContext, end);
  const [block] = r?.content ?? [];
  assert.deepEqual(JSON.parse(block?.type === 'text' ? block.text : ''), { ok: false, reason: 'denied' });
});
