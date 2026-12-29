import type { WayRow, WaysAnswer } from '@xinu/proto';
import { dayIn } from '../connectors/calendar/time.ts';
import type { Reader } from '../engine/rows.ts';
import { areasIn } from './choose.ts';
import type { Asked, Corrected } from './earlier.ts';
import { type Known, marksOf } from './known.ts';
import { weeksOf } from './measure.ts';
import { AREAS, areaOf, keyText } from './types.ts';
import { type NameOf, evidence, riskSaid, sentence } from './words.ts';

const MOST = 500;
const MOST_WORDS = 300;
const NOW_ON = 'Tap “From now on” on the next card if your bots should stop asking about this.';

const short = (s: string): string => {
  const line = s.replace(/\s+/g, ' ').trim();
  return [...line].length <= MOST_WORDS ? line : `${[...line].slice(0, MOST_WORDS).join('')}…`;
};

export interface PageOf {
  space: string;
  now: number;
  zone: string;
  known: Known;
  /** What was answered and put right before, all that a run could be given of it. */
  asked: readonly Asked[];
  corrected: readonly Corrected[];
  nameOf: NameOf;
  past: { hasMail: boolean; isRunning: boolean };
}
/** The page "How I do things" of one space (R-696, point 4). What was removed stays there, so that it can come back. */
export function pageOf(r: Reader, o: PageOf): WaysAnswer {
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
  const before = (key: string, text: string, at: number, evidence: string): WayRow => ({
    ...{ key, text, sure: 'said', lastAt: at, evidence: `${evidence} ${dayOf(at)}` },
    ...{ area: areasIn(text)[0] ?? 'asking', removed: known.removed.has(key) },
  });
  const earlier = [
    ...o.asked.map((q) =>
      before(q.key, `“${short(q.prompt)}” You answered: “${short(q.answer)}”`, q.at, 'you answered on'),
    ),
    ...o.corrected.map((c) =>
      before(c.key, `You put this right: “${short(c.text)}”`, c.at, 'you wrote it on'),
    ),
  ];
  const [talking] = marksOf(r, space, 'talking').keys();
  const isTalked = marksOf(r, space, 'talked').size > 0;
  const { hasMail, isRunning } = o.past;
  const looked = marksOf(r, space, 'looked').size > 0;
  return {
    ...{
      space,
      off: AREAS.filter((a) => known.off.has(a)),
      ways: [...said, ...risks, ...done, ...earlier].slice(0, MOST),
    },
    weeks: weeksOf(r, { space, now, zone }),
    talk: talking !== undefined ? 'open' : isTalked ? 'done' : 'new',
    past: isRunning ? 'running' : looked ? 'done' : hasMail ? 'new' : 'none',
    ...(talking === undefined ? {} : { threadId: talking }),
  };
}
