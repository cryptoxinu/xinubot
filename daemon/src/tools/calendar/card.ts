import type { EventChanges } from '../../connectors/calendar/index.ts';
import { shownHandle } from '../../connectors/shared/handles.ts';
import type { Aim } from './change.ts';
import { whenText } from './words.ts';

/** On its own line and further in, so that no text of an event can be taken for a line of ours. */
const block = (text: string): string =>
  text === ''
    ? '    (nothing)'
    : text
        .split(/\r\n|[\n\r\u2028\u2029]/)
        .map((l) => `    ${l}`)
        .join('\n');
const line = (text: string): string => text.replaceAll(/[\n\r\u2028\u2029]+/g, ' ');

const WORDS = { title: 'Title', location: 'Place', notes: 'Notes', recurrence: 'Repeats' } as const;
const time = (d: EventChanges, zone: string): string =>
  d.start === undefined || d.end === undefined ? '' : whenText(d.start, d.end, zone);
const people = (all: readonly string[] | undefined): string =>
  (all ?? []).map((value) => shownHandle({ kind: 'email', value })).join('\n');

/** Every field that this holds, whole. */
function fieldsOf(d: EventChanges, zone: string, isWhole: boolean): string[] {
  const texts = (['title', 'location', 'notes', 'recurrence'] as const).flatMap((k) => {
    const text = d[k];
    return text === undefined || (isWhole && text === '') ? [] : [`${WORDS[k]}:\n${block(text)}`];
  });
  const invited =
    d.attendees === undefined || (isWhole && d.attendees.length === 0)
      ? []
      : [`Invited:\n${block(people(d.attendees))}`];
  return [...(d.start === undefined ? [] : [`Time:\n${block(time(d, zone))}`]), ...texts, ...invited];
}
/** Each field that changes, as it is and as it will be (rule 6). */
function changesOf(before: EventChanges, after: EventChanges, zone: string): string[] {
  const one = (name: string, from: string, to: string): string =>
    `${name}, now:\n${block(from)}\n${name}, then:\n${block(to)}`;
  return [
    ...(after.start === undefined ? [] : [one('Time', time(before, zone), time(after, zone))]),
    ...(['title', 'location', 'notes', 'recurrence'] as const).flatMap((k) =>
      after[k] === undefined ? [] : [one(WORDS[k], before[k] ?? '', after[k])],
    ),
    ...(after.attendees === undefined
      ? []
      : [one('Invited', people(before.attendees), people(after.attendees))]),
  ];
}
const ANSWERS = { accepted: 'Yes', declined: 'No', tentative: 'Maybe' } as const;
const scopeOf = (aim: Aim): string[] =>
  aim.scope === null
    ? []
    : [aim.scope === 'this' ? 'Only this one of a series.' : 'The whole series.'].concat(
        aim.ahead === 0
          ? []
          : [aim.ahead > 20 ? 'More than 20 of it still come.' : `${aim.ahead} of it still come.`],
      );

/** What the owner reads of a change before it is made: all of it, and nothing that is left out. */
export function cardText(aim: Aim, account: string, zone: string): string {
  const at = `“${line(aim.calendar)}” of ${line(account)}`;
  const title = aim.title === '' ? 'an event without a title' : `“${line(aim.title)}”`;
  const said = ((): string[] => {
    switch (aim.act) {
      case 'create':
        return [`New event in ${at}`, ...fieldsOf(aim.after ?? {}, zone, true)];
      case 'update':
        return [
          `Change ${title} in ${at}`,
          ...scopeOf(aim),
          ...changesOf(aim.before ?? {}, aim.after ?? {}, zone),
        ];
      case 'delete':
        return [`Delete ${title} from ${at}`, ...scopeOf(aim), ...fieldsOf(aim.before ?? {}, zone, true)];
      case 'respond':
        return [
          `Answer “${ANSWERS[aim.response ?? 'tentative']}” to ${title} in ${at}`,
          ...scopeOf(aim),
          `Time:\n${block(time(aim.before ?? {}, zone))}`,
          ...(aim.comment === undefined ? [] : [`With these words:\n${block(aim.comment)}`]),
        ];
    }
  })();
  const told = aim.told.map(
    ({ handle, isNew }) =>
      `${shownHandle({ kind: 'email', value: handle })}${isNew ? ' (you have never written to them)' : ''}`,
  );
  return [
    ...said,
    ...(told.length === 0 ? [] : [`These people are told of it:\n${block(told.join('\n'))}`]),
    ...(aim.hidesPeople ? ['The service does not say who else is told of it.'] : []),
    ...(told.length === 0 && !aim.hidesPeople ? ['Nobody else is told of it.'] : []),
  ].join('\n\n');
}
/** One line for the notice that has Undo. */
export function doneText(aim: Aim, zone: string): string {
  const title = aim.title === '' ? 'An event without a title' : `“${line(aim.title)}”`;
  const at = time(aim.after ?? {}, zone);
  switch (aim.act) {
    case 'create':
      return `${title} is in your calendar: ${at}.`;
    case 'delete':
      return `${title} was deleted from your calendar (${time(aim.before ?? {}, zone)}).`;
    case 'respond':
      return `${title} was answered.`;
    case 'update':
      return at === '' ? `${title} was changed.` : `${title} was moved to ${at}.`;
  }
}
