import type { JsonObject } from '@xinu/proto';
import { othersFirst } from '../../clock.ts';
import type { Store, Tx } from '../../store/index.ts';
import { skip } from './asking.ts';
import { partsOf } from './convert/memory.ts';
import { Keys } from './keys.ts';
import type { Clean, Sealing } from './sealing.ts';
import type { ReportItem } from './types.ts';

/** What stands in the place of a pasted text once it was taken apart, and what the report calls it. */
export const PASTED = 'pasted text';

/** A line that was pasted: its words, or what the report says of one that held a secret. */
export type PastedLine = { part: string; text: string; day?: string } | { item: ReportItem };
export interface Pasted {
  lines: PastedLine[];
  /** With the row of the import: what the vault has taken, and the keys by which it is known again. */
  write: (t: Tx, importId: string) => void;
  undo: () => Promise<void>;
}

/**
 * Takes a pasted text apart before anything of it is written: each line is one thing (R-293), and a value goes to the
 * vault, or away, as it does on its way into a proposal. What is left can be kept until the import has read it.
 */
export async function takeApart(
  o: { store: () => Store; sealing: Sealing; now: () => number; space: string; isDry: boolean },
  text: string,
): Promise<Pasted> {
  const { store, sealing, now, space, isDry } = o;
  const path = `spaces/${space}/notes/pasted-text.md`;
  const isSecret = sealing.secretsIn(path, text);
  const taken = new Map<string, Clean>();
  const undo = (): Promise<void> => sealing.undo([...taken.values()]);
  /** Of a line that holds a value. The vault gets it once. */
  const secret = async (part: string, words: string): Promise<ReportItem> => {
    const item = { source: PASTED, part, kind: 'pasted' as const, notes: [] };
    const { key, before } = store().readTx((r) => {
      const keys = new Keys('', now);
      const key = keys.of(r, PASTED, words, `vault:${space}`);
      return { key, before: keys.before(r, key) };
    });
    if (taken.has(key) || before.was !== 'new')
      return skip(item, 'secret_only', 'its value was dealt with before');
    const clean = await sealing.of(path, words);
    taken.set(key, clean);
    return skip({ ...item, notes: clean.notes.length > 0 ? clean.notes : [LEFT_OUT] }, 'secret_only');
  };
  const lines: PastedLine[] = [];
  try {
    for (const [n, p] of partsOf(text, { eachLine: true }).entries()) {
      const part = `entry ${n + 1}`;
      if (isSecret(p)) {
        lines.push({ item: await secret(part, p.text) });
        await othersFirst();
      } else lines.push({ part, text: p.text, ...(p.day === undefined ? {} : { day: p.day }) });
    }
  } catch (e) {
    await undo();
    throw e;
  }
  return {
    ...{ lines, undo },
    write(t, importId) {
      if (isDry) return;
      sealing.write(t, [...taken.values()]);
      const keys = new Keys(importId, now);
      for (const [key, { sealed }] of taken) if (sealed !== undefined) keys.put(t, key, null);
    },
  };
}
/** A line in the middle of a key says by itself nothing of what it is. */
const LEFT_OUT = 'left out: a key or a token';

export const asMore = ({ lines }: Pasted): JsonObject => ({ pasted: lines as unknown as JsonObject[] });
export const linesIn = (more: JsonObject): PastedLine[] | null =>
  Array.isArray(more['pasted']) ? (more['pasted'] as unknown as PastedLine[]) : null;
