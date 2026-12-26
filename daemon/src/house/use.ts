import type { PartId } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, dayStart, ownerZone } from '../engine/zone.ts';

const DAYS = 14;
/** Several touches of a thing within this are one use of it: one evening with a dimmer is not twenty. */
const USE_MS = 10 * 60_000;
/** A strip or a widget shows four to eight, and leaves out what a tap must not switch. */
const MOST = 20;

/**
 * What the owner acted on most, by a tap or a sentence of his, in the last whole days (R-474). Today does not count yet,
 * so that a tile stays all day where his thumb has found it. What a bot, a rule or a switch did is no use of his.
 */
export class Use {
  #of = '';
  #parts: PartId[] = [];

  /** The most used first, of the parts that are there. */
  often(r: Reader, now: number, there: ReadonlySet<string>): PartId[] {
    const zone = ownerZone(r);
    const { name } = dayOf(now, zone);
    if (`${zone} ${name}` !== this.#of) {
      this.#parts = r
        .prepare(
          `SELECT part_id FROM house_log
           WHERE at >= ? AND at < ? AND (cause = 'you' OR cause GLOB 'you:*')
           GROUP BY part_id ORDER BY count(DISTINCT at / ?) DESC, max(at) DESC, part_id LIMIT ?`,
        )
        .all([dayStart(now, zone, -DAYS), dayStart(now, zone, 0), USE_MS, MOST])
        .map((row) => String(row['part_id']));
      this.#of = `${zone} ${name}`;
    }
    return this.#parts.filter((id) => there.has(id));
  }
}
