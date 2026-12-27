import type { JsonObject } from '@xinu/proto';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../../tools/labels.ts';
import type { ReadyView } from '../../views/ready.ts';
import { textOf } from '../types.ts';
import { digitsOf } from '../values.ts';
import { type Aims, type Standing, labelsOf } from './aims.ts';
import { figureUnit, courseWords, goalWords, labelOf } from './words.ts';
import { timeWords } from './days.ts';

/** All aims of a space on one card: where each stands, and whether it is on course (R-653). Nobody types a figure of it. */
export const AIMS_VIEW = 'aims';

export const aimsView = (aims: () => Aims): ReadyView => ({
  make(r, at) {
    const all = aims().standing(r, at);
    if (all.length === 0)
      return {
        none: 'the owner has no aim yet. One is set when they say a number that they want to reach',
        view: { title: 'Aims', blocks: [{ type: 'text', id: 'none', text: 'There is no aim now.' }] },
      };
    return {
      view: { title: all.length === 1 ? 'Your aim' : 'Your aims', blocks: all.map(blockOf) },
      labels: all.map((x) => labelsOf(x.c)).reduce(unionLabels, NONE),
    };
  },
  touches({ type, payload }, at) {
    return type === 'record.changed' && textOf((payload as JsonObject)['space']) === at.space;
  },
});

function blockOf({ aim, c, state, today }: Standing): JsonObject {
  const { what } = aim;
  const { currency } = what.goal;
  const size = currency === undefined ? 1 : 10 ** digitsOf(currency);
  const unit = currency ?? figureUnit(c, what);
  const course = courseWords(c, what, state);
  // A meter fills up. What is to go down says its aim in words.
  const isUp = what.goal.n > state.start;
  const note = [isUp ? timeWords(what, today) : `The aim is ${goalWords(c, what, today)}`, course];
  return {
    ...{ type: 'stat', id: `aim_${aim.n}`, label: labelOf(c, what).slice(0, 80), value: state.level / size },
    ...(unit === undefined ? {} : { unit: unit.slice(0, 20) }),
    ...(isUp ? { goal: what.goal.n / size } : {}),
    note: note.filter((x) => x !== '').join('. '),
  };
}
