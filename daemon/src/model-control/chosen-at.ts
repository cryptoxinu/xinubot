import { runsOfOrder } from '../engine/again.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { ModelRef } from '../models/types.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import { declinesOf } from '../runtime/declined.ts';
import type { Resolver } from './resolver.ts';
import { type From, type Role, SCOPES, type Selection, type Where } from './types.ts';

/**
 * When the owner last chose the model that this run begins with, wherever that stands: what they choose after a refusal
 * counts more than the refusal (L42e, rule 44). A change at a wider place says nothing here when a narrower one is in
 * force. A choice for the very message of the run is always the last word.
 */
export function chosenAt(
  r: Reader,
  resolver: Pick<Resolver, 'layers'>,
  { id, threadId, bot, space }: Pick<Run, 'id' | 'threadId' | 'bot' | 'space'>,
): number {
  const width = (from: From): number => (from === 'set_up' ? SCOPES.length : SCOPES.indexOf(from));
  const from = resolver.layers(r, 'talk', { runId: id, threadId, bot, space })[0]?.from ?? 'set_up';
  if (from === 'message') return Infinity;
  const at = (sql: string, ...of: string[]): number => Number(r.prepare(sql).get(of)?.['at'] ?? 0);
  // Each says also that a choice was taken away, after which something wider is in force again.
  const changes: Readonly<Record<Exclude<(typeof SCOPES)[number], 'message'>, () => number>> = {
    thread: () => Math.max(at(CHANGED, 'thread', threadId, 'talk'), at(SWITCHED, threadId)),
    bot: () => at(BOT_FILE, `bots/${bot}/BOT.yaml`),
    space: () => signedAt(r, space),
    everyone: () => at(CHANGED, 'everyone', '', 'talk'),
  };
  return Math.max(
    ...(['thread', 'bot', 'space', 'everyone'] as const).map((s) =>
      width(s) <= width(from) ? changes[s]() : 0,
    ),
  );
}

type Order = Pick<Run, 'rootId' | 'threadId'>;
const oneOf = (choice: Selection | null): ModelRef | null =>
  choice === null || choice.mode === 'automatic' ? null : (choice.refs[0] ?? null);
/**
 * The model that the owner has chosen for this talk since the order that this run takes up again was turned down. That tap
 * counts more than who was named for the order, and nothing else does (R-547, R-736): to leave the talk to Automatic, or to
 * take a choice away, names nobody who is to have those words. Of several that were chosen the first is the one. Null: none
 * was chosen since.
 */
export const givenTo = (r: Reader, order: Order): ModelRef | null =>
  oneOf(choicesSince(r, order).find((c) => !c.isUndone)?.choice ?? null);
/**
 * Whether they have chosen one at all since, also when the talk was left to Automatic again after that or the tap was taken
 * back: the order has been with that one, so whom it had named before opens nothing any more.
 */
export const wasGiven = (r: Reader, order: Order): boolean =>
  choicesSince(r, order).some(({ choice }) => oneOf(choice) !== null);

/**
 * What was chosen for this talk since its order was turned down, the newest first. Null: a choice was taken away. Each counts
 * from when it was made, as one that is taken back later has the time of that in `updated_at`.
 */
function choicesSince(
  r: Reader,
  { rootId, threadId }: Order,
): { choice: Selection | null; isUndone: boolean }[] {
  const declines = r
    .prepare(`SELECT id FROM runs WHERE id IN ${runsOfOrder('?1')}`)
    .all([rootId])
    .flatMap(({ id }) => declinesOf(r, String(id)).map((d) => d.at));
  if (declines.length === 0) return [];
  return r
    .prepare(
      `SELECT asked, state FROM model_changes
       WHERE state <> 'shown' AND scope_kind = 'thread' AND scope_id = ? AND role = 'talk' AND created_at >= ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .all([threadId, Math.max(...declines)])
    .map((x) => ({
      choice: (JSON.parse(String(x['asked'])) as { choice?: Selection | null }).choice ?? null,
      isUndone: x['state'] === 'undone',
    }));
}

/**
 * When the choice that stands at this place was made with the picker. The plan that the owner has put first since then
 * comes before the one that it names (R-148). What the space is set up with was no choice between two accounts.
 */
export function pickedAt(r: Reader, { from, role }: { from: From; role: Role }, w: Where): number {
  if (from === 'message') return Infinity;
  if (from === 'set_up') return 0;
  const id = { thread: w.threadId ?? '', bot: w.bot ?? '', space: w.space, everyone: '' }[from];
  return Number(r.prepare(CHANGED).get([from, id, role])?.['at'] ?? 0);
}

/** Read by path from the whole, as the value of an entry that is a text alone is no json. */
const CHANGED = `SELECT max(c.updated_at) AS at FROM model_changes c, json_each(c.steps) s
  WHERE c.state <> 'shown' AND json_extract(c.steps, s.fullkey || '.scope') = ?
    AND json_extract(c.steps, s.fullkey || '.id') = ? AND json_extract(c.steps, s.fullkey || '.role') = ?`;
/** To the model for writing and back (`PUT /threads/{id}/model`). */
const SWITCHED = `SELECT max(created_at) AS at FROM (
  SELECT created_at, payload ->> '$.thread.modelChoice' IS NOT
    lag(payload ->> '$.thread.modelChoice') OVER (ORDER BY seq) AS isOther
  FROM events WHERE thread_id = ? AND type = 'thread.updated') WHERE isOther`;
/** What the owner wrote in the file of the bot, or accepted. */
const BOT_FILE = `SELECT max(c.created_at) AS at FROM home_paths p JOIN home_changes c ON c.n = p.n
  WHERE p.path = ? AND (c.origin = 'owner' OR c.verb = 'accept')`;

/** The choice for a space stands in the entries of its providers, and counts from the signature on. */
const signedAt = (r: Reader, space: string): number =>
  Math.max(
    0,
    ...itemsInForce(r, 'provider_entry').flatMap(({ key, trust, since }) =>
      trust === 'in_force' && key.startsWith(`${space}/`) ? [since] : [],
    ),
  );
