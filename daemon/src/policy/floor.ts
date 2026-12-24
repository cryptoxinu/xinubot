import type { Case } from './case.ts';
import { isFirstContact } from './contacts-sent.ts';
import { type Copy, earlierCopies, reachesTooMany } from './duplicates.ts';
import { floorRules } from './registries.ts';
import { mcpServer, settingOf } from './settings.ts';
import type { Fired } from './steps.ts';

/** What a registered floor may answer. Anything else could carry words of a page into the log. */
const REASON = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export interface Floor {
  /** Empty: the action is not on the floor. */
  rules: Fired[];
  copies: Copy[];
}

/** A read sends nothing, and what it brings back carries its space in the labels. A server is told something by it. */
const isMereRead = (c: Case): boolean => c.a.effect === 'read' && !c.external && mcpServer(c.a.tool) === null;

/** Step 4 (R-021): what needs a signature on this exact action, whatever the mode and the grants. */
export function floorOf(c: Case): Floor {
  const { a, t, run, now } = c;
  const reasons = new Set<string>();
  const add = (reason: string): void => void reasons.add(`floor.${reason}`);

  if (settingOf(t, { bot: run.bot, space: run.space, tool: a.tool, operation: a.operation }) === 'always_ask')
    add('always_ask');
  // `purchase` is a hard block and `unclassified_control` a tightener; a name nobody knows is a floor.
  for (const risk of a.risks) if (risk !== 'purchase' && risk !== 'unclassified_control') add(risk);
  if (c.external && a.labels.spaces.some((s) => s !== run.space)) add('crosses_spaces');
  if (c.account !== null && c.account.space !== run.space && !isMereRead(c)) add('crosses_spaces');

  let copies: Copy[] = [];
  if (c.sends && c.keys !== null) {
    const strangers = c.recipients.some((p) => isFirstContact(t, p.account, p.handle, a.repliedTo ?? []));
    if (strangers || c.recipients.length === 0) add('first_contact');
    const id = { ...c.keys, intentId: a.intentId ?? '', actionId: a.actionId ?? null };
    if (reachesTooMany(t, id, c.recipients, now)) add('same_text');
    copies = earlierCopies(t, id, now);
    for (const copy of copies) reasons.add(copy.rule);
  }

  for (const fn of floorRules(c.where)) {
    try {
      // A copy, so that one rule cannot change what the next one reads.
      const reason: unknown = fn({ ...a, payload: Uint8Array.from(a.payload) });
      if (reason !== null) add(typeof reason === 'string' && REASON.test(reason) ? reason : 'error');
    } catch {
      add('error');
    }
  }
  return { rules: [...reasons].map((ruleId) => ({ step: 4, ruleId })), copies };
}
