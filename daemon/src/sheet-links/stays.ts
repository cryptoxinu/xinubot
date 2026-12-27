import type { NoticeCard } from '@xinu/proto';
import { plain } from '../connections/identity.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { findRow, titleOf } from '../trackers/rows.ts';
import { type Collection, isEmpty } from '../trackers/types.ts';
import { shown } from '../trackers/values.ts';
import { type Link, fileOf, nameOf } from './link.ts';
import { marksOf, noteTold } from './marks.ts';
import { openOf, resolve, tell } from './notices.ts';
import { type Stay, differencesOf, digestOfCell, isTold } from './out.ts';

/** The card of values that stay in the tracker, as their cells hold something else. One tap puts them there after all. */
export const STAYS = 'sheet_stays';
const [MOST_NAMED, MOST_LETTERS] = [12, 80];

const quoted = (text: string): string => `“${plain(text, MOST_LETTERS)}”`;
/** A tap can put it there: the cell holds a value or words, and no formula. */
const mayGo = ({ why }: Stay): boolean => why === 'words' || why === 'before';

function lineOf(t: Reader, c: Collection, s: Stay): string {
  const row = findRow(t, s.recordId);
  const of = `${s.field.replaceAll('_', ' ')} of ${plain(titleOf(c, row?.data ?? {}), MOST_LETTERS)}`;
  const value = isEmpty(s.value) ? `that the ${of} is empty` : `the ${of}, ${quoted(shown(s.value))},`;
  const stays = `so ${value} stays in the tracker`;
  const cell = s.ref ?? 'Its cell';
  if (s.says !== undefined) return `${cell} cannot hold it, ${stays}: ${plain(s.says, 300)}`;
  if (s.why === 'formula') return `${cell} holds a formula or an error, ${stays}`;
  if (s.why === 'unlike') return `${cell} cannot hold it so that it is read as the same value, ${stays}`;
  const holds =
    s.shown === undefined ? 'something else' : s.shown.trim() === '' ? 'nothing' : quoted(s.shown);
  return s.why === 'before'
    ? `${cell} held ${holds} before both went into each other, ${stays}`
    : `${cell} holds ${holds}, ${stays}`;
}

/**
 * Tells the owner once of each value that does not go into the sheet. While the card of others is still open, one card names
 * them all.
 */
export function tellStays(t: Tx, c: Collection, link: Link, all: readonly Stay[]): void {
  const marks = marksOf(t, link);
  const fresh = all.filter((s) => !isTold(marks, s));
  if (fresh.length === 0) return;
  const open = openOf(t, link, STAYS);
  const named = open.length === 0 ? fresh : all;
  for (const id of open) resolve(t, id);
  const more = named.length - MOST_NAMED;
  const lines = [
    ...named.slice(0, MOST_NAMED).map((s) => `• ${lineOf(t, c, s)}.`),
    ...(more > 0 ? [`• and ${more} more.`] : []),
  ];
  const isOffer = named.some(mayGo);
  const other: NoticeCard['other'] = { label: 'Put it there after all' };
  tell(t, link, {
    ...{ code: STAYS, isFromOutside: true, actions: isOffer ? ['other', 'ack'] : ['ack'] },
    text: `${fileOf(link)} stays as it is where it differs from ${nameOf(link.collection)}:\n${lines.join('\n')}`,
    ...(isOffer ? { other } : {}),
  });
  noteTold(
    t,
    link,
    fresh.map((s) => {
      const cell = mayGo(s) && s.shown !== undefined ? digestOfCell(s.shown) : '';
      return { name: s.name, field: s.field, mark: { rev: s.rev, cell } };
    }),
  );
}

/** Whether something of what the owner was told is still so. */
export function isStanding(r: Reader, c: Collection, link: Link): boolean {
  const marks = marksOf(r, link);
  const { outs, old } = differencesOf(r, c, link);
  return [...outs, ...old].some((o) => isTold(marks, o));
}
