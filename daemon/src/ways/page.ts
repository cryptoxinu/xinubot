import type { WayRow, WaysAnswer } from '@xinu/proto';
import { dayIn } from '../connectors/calendar/time.ts';
import type { Reader } from '../engine/rows.ts';
import { type Known, marksOf } from './known.ts';
import { weeksOf } from './measure.ts';
import { AREAS, areaOf, keyText } from './types.ts';
import { type NameOf, evidence, riskSaid, sentence } from './words.ts';

const MOST = 200;
const NOW_ON = 'Tap “From now on” on the next card if your bots should stop asking about this.';

/** The page "How I do things" of one space (R-696, point 4). What was removed stays there, so that it can come back. */
export function pageOf(
  r: Reader,
  o: {
    space: string;
    now: number;
    zone: string;
    known: Known;
    nameOf: NameOf;
    past: { hasMail: boolean; isRunning: boolean };
  },
): WaysAnswer {
  const { space, now, zone, known, nameOf } = o;
  const dayOf = (at: number): string => dayIn(at, zone);
  const said = known.said.map((s): WayRow => ({
    ...{ key: keyText(s.key), area: areaOf(s.key), text: s.text, sure: 'said', lastAt: s.at },
    ...{ evidence: `you said so on ${dayOf(s.at)}`, removed: false },
  }));
  const done = known.ways.flatMap((w): WayRow[] => {
    const text = sentence(w, 'you', nameOf);
    const key = keyText(w.key);
    if (text === null) return [];
    const isHabit = w.key.name === 'do' && w.side === 'yes' && w.sure === 'sure';
    return [
      {
        ...{ key, area: areaOf(w.key), text, evidence: evidence(w, dayOf), sure: w.sure, lastAt: w.lastAt },
        removed: known.removed.has(key),
        ...(isHabit ? { hint: NOW_ON } : {}),
      },
    ];
  });
  // One row for one key, also where two bots were told of it.
  const risks = [...new Map(known.risks.map((s) => [keyText(s.key), s])).entries()].map(
    ([key, s]): WayRow => ({
      ...{ key, area: areaOf(s.key), text: riskSaid(s.text), sure: 'sure', lastAt: s.at },
      ...{ evidence: `a bot told you on ${dayOf(s.at)}`, removed: false },
    }),
  );
  const [talking] = marksOf(r, space, 'talking').keys();
  const isTalked = marksOf(r, space, 'talked').size > 0;
  const { hasMail, isRunning } = o.past;
  const looked = marksOf(r, space, 'looked').size > 0;
  return {
    ...{
      space,
      off: AREAS.filter((a) => known.off.has(a)),
      ways: [...said, ...risks, ...done].slice(0, MOST),
    },
    weeks: weeksOf(r, { space, now, zone }),
    talk: talking !== undefined ? 'open' : isTalked ? 'done' : 'new',
    past: isRunning ? 'running' : looked ? 'done' : hasMail ? 'new' : 'none',
    ...(talking === undefined ? {} : { threadId: talking }),
  };
}
