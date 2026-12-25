import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import type { Tx } from '../store/index.ts';

/** What of the tool changes how the house is called and set up. */
const SETS_UP = ['name', 'room', 'group', 'runs', 'save'];

/**
 * What devices that were never the owner's have done in the house, by their taps, their words and their runs. Nothing is
 * switched back by itself: what is right in the house now, only somebody who stands in it knows.
 */
export function namedOfHouse(t: Tx, { devices, runs }: Disowned): string[] {
  const causes = [...devices.map((d) => `you:${d}`), ...runs.map((r) => `bot:${r}`)];
  const switched = t
    .prepare(
      `SELECT p.name FROM house_log l JOIN house_parts p ON p.id = l.part_id
       WHERE l.cause IN (SELECT value FROM json_each(?)) AND l.result IN ('sent', 'confirmed', 'no_answer')
       GROUP BY p.id ORDER BY min(l.id)`,
    )
    .all([JSON.stringify(causes)])
    .map((x) => String(x['name']));
  const setUp = t
    .prepare(
      `SELECT count(*) AS n FROM steps WHERE tool = 'house' AND status = 'done'
         AND operation IN (SELECT value FROM json_each(?)) AND run_id IN (SELECT value FROM json_each(?))`,
    )
    .get([JSON.stringify(SETS_UP), JSON.stringify(runs)]);
  return [
    ...(switched.length === 0
      ? []
      : [`It switched in your house: ${named(switched)}. Look whether it is as you want it.`]),
    ...(setUp?.['n'] === 0
      ? []
      : ['Names, rooms or groups of your house were changed for it. Look at them where your house is.']),
  ];
}
