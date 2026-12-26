import type { Json, JsonObject } from '@xinu/proto';
import { takeOut, withoutDigests } from '../errands/withdraw.ts';
import { type Swap, swapped } from '../redact/withheld.ts';
import type { CardContent } from '../store/index.ts';
import { type Changing, type OfSpace, rewrite } from './withdraw-entry.ts';
import { isSame, parsed } from './withdraw-values.ts';

/* The forms on the web without a value that is noticed late (R-545). What becomes of the form itself, `errands` says. */

const whole = { whole: 'all' } as const;

/** What was to be typed there is open again, and is not filled with the words in the place of the value. */
function planWithout(plan: JsonObject, swaps: readonly Swap[]): JsonObject {
  const next = swapped(plan, swaps, whole);
  const lines = (plan['lines'] as Json[]).filter((l) => isSame(swapped(l, swaps, whole), l));
  const { signed } = next;
  return {
    ...{ ...next, lines },
    ...(signed === undefined ? {} : { signed: withoutDigests(plan['signed'], signed) }),
  };
}

/** The pictures show the page with the value in it, and the digests of what was typed could be tried against guesses. */
function forget({ t, blobs }: Changing, id: string, swaps: readonly Swap[]): void {
  t.prepare(
    `UPDATE errand_releases SET fields = (SELECT json_group_object(key, '') FROM json_each(fields))
     WHERE errand_id = ?`,
  ).run([id]);
  const row = t.prepare('SELECT proof, card_id FROM errands WHERE id = ?').get([id]);
  const { before, after, ...rest } = parsed(row?.['proof'] ?? '{}') as JsonObject;
  t.prepare('UPDATE errands SET proof = ? WHERE id = ?').run([
    ...[JSON.stringify(swapped(rest, swaps, whole)), id],
  ]);
  for (const picture of [before, after]) if (typeof picture === 'string') blobs.dropNow(t, picture);
  const card = t.prepare('SELECT id, body FROM cards WHERE id = ?').get([row?.['card_id'] ?? null]);
  if (card === undefined || (before ?? after) === undefined) return;
  const body = parsed(card['body']) as JsonObject;
  delete body['proof'];
  t.updateCard(String(card['id']), { body: body as unknown as CardContent['body'] });
}

export const OF_ERRANDS = {
  errands: {
    columns: [
      ...(['address', 'purpose', 'for_id', 'origin', 'proposed_by', 'plan', 'record', 'outcome'] as const),
      ...(['reference', 'proof'] as const),
    ],
    from: 'errands x JOIN threads th ON th.id = x.thread_id',
    ...{ space: 'x.space', at: 'x.updated_at' },
    change(p, x, swaps) {
      const [{ t }, id] = [p, String(x['id'])];
      takeOut(t, id, () => {
        const texts = ['address', 'purpose', 'for_id', 'origin', 'proposed_by', 'outcome', 'reference'];
        rewrite(t, 'errands', x, texts, swaps);
        const [plan, record] = [parsed(x['plan']) as JsonObject, parsed(x['record'] ?? 'null')];
        const next = withoutDigests(record, swapped(record, swaps, whole));
        t.prepare('UPDATE errands SET plan = ?, record = ? WHERE id = ?').run([
          JSON.stringify(planWithout(plan, swaps)),
          ...[next === null ? null : JSON.stringify(next), id],
        ]);
        forget(p, id, swaps);
      });
    },
  },
  errand_lines: {
    columns: ['label', 'value', 'source'],
    from: `errand_lines x JOIN errands k ON k.id = x.errand_id JOIN threads th ON th.id = k.thread_id`,
    ...{ space: 'k.space', at: 'x.created_at' },
    change(p, x, swaps) {
      const id = String(x['errand_id']);
      takeOut(p.t, id, () => {
        rewrite(p.t, 'errand_lines', x, ['label', 'value', 'source'], swaps);
        forget(p, id, swaps);
      });
    },
  },
} as const satisfies Record<string, OfSpace>;
