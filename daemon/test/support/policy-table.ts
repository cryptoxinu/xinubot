import type { TestContext } from 'node:test';
import type { Labels } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import type { Decision, ProposedAction } from '../../src/policy/types.ts';
import { type Call, read } from '../fakes/fixture-tools.ts';
import type { AtWork } from './engine-start.ts';
import { type PolicyTest, policyStart } from './policy-start.ts';
import { NO_LABELS } from './temp-store.ts';

export const write = (more: Partial<Call> = {}): Call => ({
  ...{ ...read('/plan'), tool: 'fixture_write', operation: 'write', effect: 'internal_write' },
  ...more,
});
/** An effect outside that is no message. */
export const other = (more: Partial<Call> = {}): Call => ({
  ...{ ...read('/thing'), tool: 'fixture_other', operation: 'do', effect: 'external_effect' },
  ...more,
});

export interface Table {
  p: PolicyTest;
  w: AtWork;
  /** Judges under these labels, in a run with these columns. */
  judge: (
    call: Call,
    labels?: Labels,
    run?: Record<string, string | number>,
    more?: Partial<ProposedAction>,
  ) => Promise<Decision>;
}

/** One started daemon and one run at work, whose columns each judgement sets as it needs them. */
export async function table(t: TestContext, o: { wire?: (h: Host) => void } = {}): Promise<Table> {
  const p = await policyStart(t, o);
  p.known(p.mail, 'sam@known.example');
  p.known(p.slack, 'C1', 'C2');
  const w = await p.atWork();
  return {
    ...{ p, w },
    async judge(call, labels = NO_LABELS, run = {}, more = {}) {
      const set = { mode: 'ask', attended: 1, source: 'owner', bot: 'primary', space: 'work', ...run };
      p.tx((t) =>
        t
          .prepare('UPDATE runs SET mode = ?, attended = ?, source = ?, bot = ?, space = ? WHERE id = ?')
          .run([set.mode, set.attended, set.source, set.bot, set.space, w.run.id]),
      );
      // The mode of a run counts as long as the owner's signature on that of its bot does.
      if (set.mode === 'run_everything') p.everything(set.bot);
      return await p.judge(w.ctx, call, { labels, ...more });
    },
  };
}
export const ruleIds = (d: Decision): string[] => d.rules.map((r) => r.ruleId);
