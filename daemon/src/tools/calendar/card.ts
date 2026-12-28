import type { EventChanges } from '../../connectors/calendar/index.ts';
import { shownHandle } from '../../connectors/shared/handles.ts';
import type { Aim } from './change.ts';
import { whenText } from './words.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

/** On its own line and further in, so that no text of an event can be taken for a line of ours. */
const block = (text: string): string =>
  text === ''
    ? '    (nothing)'
    : text
        .split(/\r\n|[\n\r\u2028\u2029]/)
        .map((l) => `    ${l}`)
        .join('\n');
const line = (text: string): string => insideQuotes(text.replaceAll(/[\n\r\u2028\u2029]+/g, ' '));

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
const scopeOf = (aim: Aim): string[] => [
  ...(aim.scope === null ? [] : [aim.scope === 'this' ? 'Only this one of a series.' : 'The whole series.']),
  ...(aim.ahead === 0
    ? []
    : aim.scope === 'all'
      ? [aim.ahead > 20 ? 'More than 20 of it still come.' : `${aim.ahead} of it still come.`]
      : [aim.ahead > 20 ? 'These are more than 20 events.' : `These are ${aim.ahead} events.`]),
];

const UNSEEN = { title: 'its title', location: 'its place', notes: 'its notes' } as const;
/** What somebody who is added gets: the whole event, and not only what changes. */
function invitedTo(aim: Aim, zone: string): string[] {
  if (aim.asInvited === null) return [];
  const { isOnline, ...event } = aim.asInvited;
  const texts = aim.hidden.flatMap((k) => (k === 'files' ? [] : [UNSEEN[k]]));
  return [
    `Whoever is added gets the whole event:\n${block([`Title: ${line(event.title ?? '')}`, ...fieldsOf({ ...event, title: '' }, zone, true)].join('\n'))}`,
    ...(isOnline === true ? ['They also get the address with which one joins the online meeting.'] : []),
    ...(texts.length === 0
      ? []
      : [
          `They also get something that is hidden from bots and from this card, in ${texts.join(' and ')}. Look at the event in your calendar first.`,
        ]),
    ...(aim.hidden.includes('files')
      ? ['They also get the files that hang on it, which this card cannot show.']
      : []),
  ];
}
/** Who can read it there, whoever is told. */
function seenText({ seen }: Aim): string[] {
  if (seen === null) return [];
  if (seen.audience === 'only_owner') return ['Nobody else can see this calendar.'];
  const names = seen.readers.length === 0 ? '' : `:\n${block(seen.readers.map(line).join('\n'))}`;
  return [
    seen.audience === 'shared'
      ? `Others who can see this calendar${names}`
      : `The service does not say who can see this calendar${names === '' ? '.' : ` beside${names}`}`,
  ];
}

/** What the owner reads of a change before it is made: all of it, and nothing that is left out. */
export function cardText(aim: Aim, account: string, zone: string): string {
  const at = `“${line(aim.calendar)}” of ${line(account)}`;
  const title = aim.title === '' ? 'an event without a title' : `“${line(aim.title)}”`;
  const said = ((): string[] => {
    switch (aim.act) {
      case 'create':
        return [
          `New event in ${at}`,
          ...(aim.beside === undefined
            ? []
            : ['The same event was asked for before, and it is not known yet whether that one was made.']),
          ...scopeOf(aim),
          ...fieldsOf(aim.after ?? {}, zone, true),
        ];
      case 'update':
        return [
          `Change ${title} in ${at}`,
          ...scopeOf(aim),
          ...changesOf(aim.before ?? {}, aim.after ?? {}, zone),
          ...invitedTo(aim, zone),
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
    ...(aim.rooms.length === 0
      ? []
      : [
          `Rooms and things that are booked with it, whose keepers hear of it:\n${block(aim.rooms.map(line).join('\n'))}`,
        ]),
    ...(told.length === 0 && !aim.hidesPeople && aim.rooms.length === 0
      ? ['Nobody else is told of it.']
      : []),
    ...seenText(aim),
    ...(aim.act !== 'respond' && !aim.comesBack ? ['It cannot be undone from here.'] : []),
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
