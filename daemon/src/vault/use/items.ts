import type {
  CardLimit,
  Labels,
  VaultEnvelope,
  VaultHint,
  VaultKind,
  VaultPlace,
  VaultWrap,
} from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { sameJson } from '../../policy/case.ts';
import { doubtOf } from '../../policy/steps.ts';
import type { Row } from '../../store/index.ts';
import { choiceOf, scopeOf } from '../choice.ts';
import { FILE_FIELD } from '../kinds.ts';
import { elsewhere } from './elsewhere.ts';
import { botsOf, isSeenIn } from './plan.ts';

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

/** What stands for the field of a page. With its space it is the name of no header and of no field of a request. */
export const PAGE_FIELD = 'page field';
/**
 * A page can do with a code what it likes, unlike a service that gets one request. So the owner is asked for each code in
 * a page, whatever "Always" says of the site.
 */
const isAskedEachTime = (place: VaultPlace): boolean =>
  place.kind === 'service' && place.field === PAGE_FIELD;

/** An item of the vault that a run may use, and nothing of what is in it. */
export interface KeptItem {
  item: string;
  version: number;
  kind: VaultKind;
  title: string;
  hint: VaultHint;
  /** The names of its fields, without the seed of a code: nobody is given that. */
  fields: string[];
  places: VaultPlace[];
  choice: 'ask' | 'always';
}
/** Fields of it on their way to one place. Only a document gets more than one. */
export interface ItemUse extends Pick<KeptItem, 'item' | 'version' | 'kind' | 'title' | 'hint'> {
  fields: string[];
  place: VaultPlace;
  envelope: VaultEnvelope;
  hostWrap: VaultWrap | null;
  /** What the owner keeps it for, when this place is none of it. */
  keptFor: VaultPlace[];
  /** The owner's "Always" holds for this run, this bot and this very place, and nobody else had a word in it. */
  isAlways: boolean;
}

/**
 * What the bots of a run may use (R-321): an item of another space or for other bots is none here. A card is paid with at
 * a checkout and goes nowhere else (R-324).
 */
function ofBots(r: Reader, run: Run, isCard = false): Row[] {
  const bots = botsOf(r, run);
  return r
    .prepare(
      `SELECT i.*, v.envelope, v.host_wrap, v.fields FROM vault_items i
       JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.space = ? AND i.state = 'in_force' AND (i.kind = 'card') = ? ORDER BY i.title, i.id`,
    )
    .all([run.space, isCard ? 1 : 0])
    .filter((row) => {
      const { everyBot, bots: named } = scopeOf(row);
      return (everyBot || bots.every((b) => named.includes(b))) && choiceOf(r, row) !== 'never';
    });
}
/** The same without what this talk may not show, which is offered and said to nobody here. */
const rowsFor = (r: Reader, run: Run, isCard = false): Row[] =>
  ofBots(r, run, isCard).filter((row) => isSeenIn(r, run, String(row['id'])));
/**
 * How many this talk may not show (R-691): a number and no more, and none where a command line or a device in question had
 * a word.
 */
export const hiddenFrom = (r: Reader, run: Run): number =>
  doubtOf(r, run) === null ? ofBots(r, run).length - rowsFor(r, run).length : 0;

const itemOf = (r: Reader, row: Row): KeptItem => ({
  ...{ item: String(row['id']), version: Number(row['version']), kind: row['kind'] as VaultKind },
  ...{ title: String(row['title']), hint: parsed<VaultHint>(row['hint']), places: scopeOf(row).places },
  fields: parsed<{ name: string }[]>(row['fields'])
    .map((f) => f.name)
    .filter((name) => name !== 'seed'),
  choice: choiceOf(r, row) === 'always' ? 'always' : 'ask',
});

export const itemsFor = (r: Reader, run: Run): KeptItem[] => rowsFor(r, run).map((row) => itemOf(r, row));

/** Nobody but the owner has a word in this work, so a model may ask to read what they keep (L84, rule 28). */
export const isOwnersAlone = (r: Reader, run: Run): boolean =>
  doubtOf(r, run) === null && !hasOutsideText(r, run);

/** Whether this run has read anything that somebody else wrote. That is never an order (R-700), so the owner is asked. */
function hasOutsideText(r: Reader, { threadId }: Run): boolean {
  const row = r.prepare('SELECT labels FROM threads WHERE id = ?').get([threadId]);
  return row === undefined || parsed<Labels>(row['labels']).untrusted;
}

/** Null: there is no such item for this run, or it has no such field. */
export function useOf(
  r: Reader,
  run: Run,
  o: { item: string; fields: readonly string[]; place: VaultPlace },
): ItemUse | null {
  const row = rowsFor(r, run).find((x) => x['id'] === o.item);
  if (row === undefined) return null;
  const { item, version, kind, title, hint, fields, places, choice } = itemOf(r, row);
  if (o.fields.length === 0 || !o.fields.every((f) => fields.includes(f))) return null;
  // What opens a file goes to a person alone, with the file, and to nothing that would take it for a text.
  if (o.fields.includes(FILE_FIELD) && (o.fields.length > 1 || o.place.kind !== 'person')) return null;
  const wrap = row['host_wrap'];
  const isAlways =
    choice === 'always' &&
    !isAskedEachTime(o.place) &&
    typeof wrap === 'string' &&
    places.some((p) => sameJson(p, o.place)) &&
    run.origin === 'owner' &&
    doubtOf(r, run) === null &&
    !hasOutsideText(r, run);
  return {
    ...{ item, version, kind, title, hint, fields: [...o.fields], place: o.place, isAlways },
    keptFor: elsewhere(places, o.place),
    envelope: parsed<VaultEnvelope>(row['envelope']),
    hostWrap: typeof wrap === 'string' ? parsed<VaultWrap>(wrap) : null,
  };
}

/** A card of the owner's, for the one place that pays with it. */
export interface KeptCard extends KeptItem {
  /** What the owner signed for with "Always". Without one each purchase asks. */
  limit?: CardLimit;
  envelope: VaultEnvelope;
  hostWrap: VaultWrap | null;
  /** The work is the owner's own and nobody else had a word in it, but for pages that were read. */
  isOwners: boolean;
}
export const cardsFor = (r: Reader, run: Run): KeptCard[] =>
  rowsFor(r, run, true).map((row) => {
    const { limit } = scopeOf(row);
    const wrap = row['host_wrap'];
    return {
      ...itemOf(r, row),
      ...(limit === undefined ? {} : { limit }),
      envelope: parsed<VaultEnvelope>(row['envelope']),
      hostWrap: typeof wrap === 'string' ? parsed<VaultWrap>(wrap) : null,
      isOwners: run.origin === 'owner' && doubtOf(r, run) === null,
    };
  });
