import { changesOf } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { LEARN_LOOP } from '../../scheduler/offer.ts';
import type { PlannedChange, SkillProposal } from '../change.ts';
import { LEAST_MS, LEAST_RUNS, countRuns } from './collect.ts';

const MOST_PROPOSED = 3;
const LEAST_CASES = 2;

/** The run of the weekly look back that this run is, or works for; null for any other. */
export function loopRunOf(r: Reader, runId: string): string | null {
  const root = r
    .prepare('SELECT a.id, a.automation FROM runs r JOIN runs a ON a.id = r.root_id WHERE r.id = ?')
    .get([runId]);
  return root?.['automation'] === LEARN_LOOP ? String(root['id']) : null;
}

const blocked = (why: string): never => {
  throw new XinuError('policy_blocked', why);
};

/** What the weekly look back may propose: less than a bot that talks with the owner (rules 20 and 21). */
export function requireNarrow(
  r: Reader,
  root: string,
  ask: SkillProposal,
  o: {
    plan: Pick<PlannedChange, 'scripts' | 'tools'>;
    folder: string;
    bot: string;
    space: string;
    now: number;
  },
): void {
  if (new Set(ask.evidence).size < LEAST_CASES)
    throw new XinuError('invalid_argument', 'name at least two cases that show it', { field: 'evidence' });
  const calls = r
    .prepare(
      `SELECT count(*) AS n FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.root_id = ? AND s.kind = 'tool' AND s.tool = 'skill_admin' AND s.operation = 'propose'`,
    )
    .get([root]);
  // The step of this call stands there already.
  if (Number(calls?.['n']) > MOST_PROPOSED)
    blocked(`At most ${MOST_PROPOSED} proposals come out of one look back.`);
  if (o.plan.scripts.length > 0 || o.plan.tools.length > 0)
    blocked('A look back proposes no script and no tool. Propose the words alone.');
  if (ask.change !== 'retire') return;
  const changes = changesOf(r, o.folder, 1000);
  if (changes.some((c) => c.origin === 'owner' || c.proposalId === undefined))
    blocked('The owner wrote this one, or a part of it, so nobody retires it but they.');
  const first = changes.at(-1)?.at ?? o.now;
  if (o.now - first < LEAST_MS || countRuns(r, { bot: o.bot, space: o.space }, first) < LEAST_RUNS)
    blocked('Fewer than ten runs or two weeks say nothing about a skill.');
}
