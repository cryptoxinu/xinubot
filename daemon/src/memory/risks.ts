import type { Json } from '@xinu/proto';
import { isOfOwner, saidBy } from '../connections/offers.ts';
import { orderRun } from '../engine/again.ts';
import { readRun } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { Ledger } from './ledger.ts';
import { short, slug } from './predicates.ts';
import { type Stems, isStop } from './retrieve/stems.ts';
import { staysInside } from './rounds.ts';
import { holdsSecret } from './secrets.ts';
import { HIDDEN } from './tombstones.ts';
import type { Reader } from './types.ts';

// What an order can cost the owner is theirs to risk (R-699, point 6). A bot says it once for each kind of order. Once the
// answer that says it stands in the talk, it is kept here as a fact of the owner, under the key of a way (R-695), so that
// they see it and take it away. It gives no right: nothing in `policy/` reads it.

/** All that can be kept of a risk. A model picks one, and the words are ours. The names stand in every request: short ones. */
export const RISKS = {
  account: 'The service can close the account',
  money: 'Money can be lost',
  no_undo: 'It cannot be undone',
  seen: 'Others can see it',
  penalty: 'It can bring a fine or a claim',
} as const;
export type RiskName = keyof typeof RISKS;

const HEAD = 'way/risk:';
const keyOf = (risk: RiskName, about: string): string => `${HEAD}${short(`${risk}.${slug(about)}`)}`;
const valueOf = (risk: RiskName, about: string): string => `${RISKS[risk]}, and I know it: ${about}`;
const aboutOf = (risk: RiskName, value: string): string => value.slice(valueOf(risk, '').length);

export interface Told {
  /** The owner has not heard it yet: said once, beside the work. */
  say: boolean;
  /** Other kinds of orders of which they know this risk. */
  known: string[];
  /** Whether it is kept once the answer stands. */
  kept: boolean;
}
/** A risk that waits for the answer of its run. `after`: the last message that stood when it was asked about. */
interface Unsaid {
  risk: RiskName;
  about: string;
  sensitive: boolean;
  source: string;
  after: number;
}

/** What says the most about a kind of order: its words without the small ones, by their stems. */
const kindIn = (stems: Stems, text: string): Set<string> =>
  new Set((stems.of([text])[0] ?? []).filter((w) => !isStop(w)));

function knownIn(r: Reader, ctx: { space: string; bot: string }, risk: RiskName): string[] {
  return r
    .prepare(
      `SELECT value FROM facts WHERE scope = ? AND valid_to IS NULL AND origin = 'owner' AND substr(predicate, 1, ?) = ?
         AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?))
         AND id NOT IN (${HIDDEN}) ORDER BY n DESC`,
    )
    .all([`space:${ctx.space}`, `${HEAD}${risk}.`.length, `${HEAD}${risk}.`, ctx.bot])
    .map((f) => aboutOf(risk, String(f['value'])));
}

const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && a.isSubsetOf(b);

/**
 * Whether a risk is still to be said. What is known is so of the same act on the same kind of thing, and of nothing that
 * only holds it. `about` names the kind of order in the owner's own words: what stands in no message of theirs is never
 * kept, so that no page and no mail can say that they know something.
 */
export function tellRisk(
  t: Tx,
  p: { stems: Stems; now: number },
  o: {
    risk: RiskName;
    about: string;
    ctx: { runId: string; threadId: string; bot: string; space: string };
    /** Something from outside is in this talk. */
    isTainted: boolean;
    sensitive: boolean;
  },
): Told {
  const { risk, ctx } = o;
  const about = o.about.replace(/\s+/g, ' ').trim();
  const asked = kindIn(p.stems, about);
  const known = knownIn(t, ctx, risk);
  if (asked.size > 0 && known.some((k) => isSame(kindIn(p.stems, k), asked)))
    return { say: false, known: [], kept: true };
  const run = readRun(t, ctx.runId);
  const source = t
    .prepare(`SELECT id FROM messages WHERE run_id = ${orderRun('?')} AND role = 'owner' ORDER BY n LIMIT 1`)
    .get([run.id])?.['id'];
  const own = kindIn(p.stems, saidBy(t, run, o.isTainted).join('\n'));
  if (
    typeof source !== 'string' ||
    !isOfOwner(run) ||
    staysInside(t, ctx.threadId) ||
    holdsSecret(about) ||
    asked.size === 0 ||
    !asked.isSubsetOf(own)
  )
    return { say: true, known, kept: false };
  const waiting = readMeta<Json>(t, `risk_said:${run.id}`, []) as unknown as Unsaid[];
  if (!waiting.some((w) => w.risk === risk && isSame(kindIn(p.stems, w.about), asked))) {
    const after = Number(t.prepare('SELECT max(n) AS n FROM messages').get()?.['n'] ?? 0);
    const all = [...waiting, { risk, about, sensitive: o.sensitive, source, after }];
    writeMeta(t, `risk_said:${run.id}`, all as unknown as Json, p.now);
  }
  return { say: true, known, kept: true };
}

/**
 * At the end of a run: what its answer has said is known from now on. A run that failed, was stopped or gave no answer
 * after it was asked has said nothing, and the next one says it.
 */
export function keepSaid(t: Tx, p: { ledger: Ledger; now: number }, runId: string, isDone: boolean): void {
  const said = readMeta<Json>(t, `risk_said:${runId}`, []) as unknown as Unsaid[];
  if (said.length === 0) return;
  t.prepare('DELETE FROM meta WHERE key = ?').run([`risk_said:${runId}`]);
  if (!isDone) return;
  const { bot, space, threadId } = readRun(t, runId);
  const answer = t
    .prepare("SELECT max(n) AS n FROM messages WHERE thread_id = ? AND run_id = ? AND role = 'bot'")
    .get([threadId, runId])?.['n'];
  for (const { risk, about, sensitive, source, after } of said)
    if (Number(answer ?? 0) > after)
      p.ledger.write(t, {
        ...{ kind: 'preference', scope: `space:${space}`, space, subject: 'owner' },
        ...{ predicate: keyOf(risk, about), value: valueOf(risk, about), validFrom: p.now, saidAt: p.now },
        ...{ origin: 'owner', labels: NONE, sensitive },
        ...{ knownTo: sensitive ? [bot] : null, knownBy: 'rule', unsure: false },
        ...{ source, runId },
      });
}
