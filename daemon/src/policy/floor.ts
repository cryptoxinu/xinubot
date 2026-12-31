import { scheduledRepeat } from './text-work.ts';
import { reasonsIn } from './asks.ts';
import { ownerZone, dayOf } from '../engine/zone.ts';
import type { Case } from './case.ts';
import { isFirstContact } from './correspondents.ts';
import { type Copy, earlierCopies, pressCopies, reachesTooMany } from './duplicates.ts';
import type { AccessAnswer } from './kinds.ts';
import { speaksOfItself } from './own-voice.ts';
import { floorRules, isPurchase, nameOfOwner } from './registries.ts';
import { mcpServer, settingOf } from './settings.ts';
import type { Fired } from './steps.ts';
import type { Risk } from './types.ts';

/** Hard blocks, and `unclassified_control`, which is a tightener. A name nobody knows is a floor. */
const ELSEWHERE: ReadonlySet<string> = new Set([
  ...(['purchase', 'sign', 'password_change', 'unclassified_control'] satisfies Risk[]),
]);

export interface Floor {
  /** Empty: the action is not on the floor. */
  rules: Fired[];
  copies: Copy[];
}

/** A read sends nothing, and what it brings back carries its space in the labels. A server is told something by it. */
const isMereRead = (c: Case): boolean => c.a.effect === 'read' && !c.external && mcpServer(c.a.tool) === null;

/** What full access moves in one act, to the Trash or elsewhere, and in the owner's day (contracts, section 11). */
const MOVED_AT_ONCE = 20;
const MOVED_A_DAY = 100;
function movesTooMany({ a, t, now }: Case, items: number): boolean {
  if (items > MOVED_AT_ONCE) return true;
  const { from, to } = dayOf(now, ownerZone(t));
  const row = t
    .prepare(
      `SELECT coalesce(sum(json_extract(facts, '$.trashes')), 0) AS n FROM actions
       WHERE state IN ('dispatched', 'confirmed', 'unconfirmed') AND authorised_by = 'policy'
         AND dispatched_at >= ? AND dispatched_at < ? AND id <> ?`,
    )
    .get([from, to, a.actionId ?? '']);
  return Number(row?.['n']) + items > MOVED_A_DAY;
}

/** Step 4 (R-021): what needs a signature on this exact action, whatever the mode and the grants. */
export function floorOf(c: Case, access: AccessAnswer | null = null): Floor {
  const { a, t, run, now } = c;
  const reasons = new Set<string>();
  const add = (reason: string): void => void reasons.add(`floor.${reason}`);

  if (settingOf(t, { bot: run.bot, space: run.space, tool: a.tool, operation: a.operation }) === 'always_ask')
    add('always_ask');
  if (isPurchase(c.where)) add('money');
  for (const risk of a.risks) if (!ELSEWHERE.has(risk)) add(risk);
  if (c.external && a.labels.spaces.some((s) => s !== run.space)) add('crosses_spaces');
  if (c.account !== null && c.account.space !== run.space && !isMereRead(c)) add('crosses_spaces');
  if (c.external && speaksOfItself(a, nameOfOwner(t)) !== null) add('speaks_of_itself');
  // One move of up to 20 goes unasked with full access, so a hundred small ones a day are the most (R-163).
  if (access?.goes === 'own') {
    // A tool that does not say how much it moves to the Trash could mean everything.
    const items = a.trashes ?? (a.operation === 'trash' ? Infinity : 0);
    if (items > 0 && movesTooMany(c, items)) add(a.operation === 'trash' ? 'bulk_trash' : 'bulk_move');
  }

  let copies: Copy[] = [];
  if (c.sends && c.keys !== null) {
    const strangers = c.recipients.some((p) => isFirstContact(t, p.account, p.handle, a.repliedTo ?? []));
    // A post on X names nobody who could be new.
    if (strangers || (c.recipients.length === 0 && c.send?.channel !== 'x')) add('first_contact');
    const id = {
      ...{ ...c.keys, bare: a.bare ?? null, intentId: a.intentId ?? '' },
      ...(a.writtenAt === undefined ? {} : { writtenAt: a.writtenAt }),
      ...{ actionId: a.actionId ?? null, send: c.send },
    };
    if (reachesTooMany(t, id, c.recipients, now)) add('same_text');
    copies = earlierCopies(t, id, now).filter((copy) => !scheduledRepeat(c, copy));
  } else if (a.xPosts !== undefined) copies = pressCopies(t, a.intentId, a.actionId);
  for (const copy of copies) reasons.add(copy.rule);

  if (c.work?.answer === 'ask') for (const id of c.work.ruleIds) reasons.add(id);
  for (const fn of floorRules(c.where)) {
    try {
      // A copy, so that one rule cannot change what the next one reads.
      const found = reasonsIn(fn({ ...a, payload: Uint8Array.from(a.payload) }));
      // An answer in words of its own could carry those of a page into the log.
      for (const reason of found ?? ['error']) add(reason);
    } catch {
      add('error');
    }
  }
  return { rules: [...reasons].map((ruleId) => ({ step: 4, ruleId })), copies };
}
