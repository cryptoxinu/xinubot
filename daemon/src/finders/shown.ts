import type { FindCard, Noticed, NoticedAct, NoticedChoice } from '@xinu/proto';
import type { Find } from './types.ts';
import { OFFERS } from './words.ts';

/** What can be done now, as some of it needs a part of the daemon or a source that is not there. */
export interface Able {
  draft: boolean;
  remind: boolean;
  hold: boolean;
}
const isAble = (f: Find, able: Able, { act }: NoticedChoice): boolean =>
  act === 'done' ||
  (!f.prepared.some((p) => p.kind === KIND_OF[act]) &&
    (act === 'draft'
      ? able.draft && f.fields.threadId !== undefined
      : act === 'hold'
        ? able.hold
        : able.remind));
export const KIND_OF: Readonly<Record<NoticedAct, 'draft' | 'reminder' | 'hold' | null>> = {
  ...{ draft: 'draft', remind: 'reminder', repeat: 'reminder', hold: 'hold', done: null },
};
/** Two on the card and the rest behind it. When the first cannot be done, what stood behind moves up. */
export function choicesOf(f: Find, able: Able): { choices: NoticedChoice[]; extra: NoticedChoice[] } {
  const { choices, extra } = OFFERS[f.kind];
  const all = [...choices, ...extra].filter((c) => isAble(f, able, c));
  const done = all.filter((c) => c.act === 'done');
  const rest = all.filter((c) => c.act !== 'done');
  const first = [...rest.slice(0, 2 - done.length), ...done];
  return { choices: first, extra: rest.slice(2 - done.length) };
}

const common = (f: Find, able: Able): Omit<FindCard, 'findId'> => {
  const { choices, extra } = choicesOf(f, able);
  return {
    ...{ kind: f.kind, title: f.title, why: f.why, namedBy: f.namedBy, choices, extra },
    ...(f.quote === null ? {} : { quote: f.quote }),
    ...(f.fields.lines === undefined ? {} : { lines: f.fields.lines }),
    ...(f.clock === null ? {} : { clock: f.clock }),
    from: f.from,
    prepared: f.prepared
      .filter((p) => p.hold === undefined || p.hold.state === 'wanted' || p.hold.state === 'held')
      .map(({ kind, text, threadId }) => ({ kind, text, ...(threadId === undefined ? {} : { threadId }) })),
    more: [
      'later',
      'not_right',
      'less',
      ...(f.from.some((x) => x.kind === 'mail') ? ['open_source' as const] : []),
    ],
  };
};
/** Once the owner has ended it, the card has no answers any more, and the way back alone. */
export const cardOf = (f: Find, able: Able, isEnded = false): FindCard => ({
  ...{ findId: f.id, ...common(f, able) },
  ...(isEnded ? { choices: [], extra: [], more: ['undo'] } : {}),
});
export const noticedOf = (f: Find, able: Able): Noticed => ({
  ...{ id: f.id, space: f.space, state: f.state, at: f.toldAt ?? f.createdAt },
  ...common(f, able),
});
