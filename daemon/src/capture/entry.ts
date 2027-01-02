import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Clock } from '../ports.ts';
import { OF_CODE } from '../money/views/same.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { collectionsIn, liveRows } from '../trackers/rows.ts';
import { wordsOf } from '../trackers/said.ts';
import {
  type Collection,
  type Evidence,
  type Schema,
  type Values,
  isEmpty,
  textOf,
} from '../trackers/types.ts';
import { sameKey, shown } from '../trackers/values.ts';
import { ENTRY, MARK, markOf } from './mark.ts';
import type { Reading } from './patterns.ts';

/** So many rows say what is usual. */
const MOST_BEFORE = 50;

/** Whether its rows are things that happened, one beside the other, and not things that are. */
export const isLog = ({ key }: Pick<Schema, 'key'>): boolean => key.length === 1 && key[0] === MARK;

/** What a sentence is read with: this day of the owner, their money and the sizes that they have had. */
export function readingFor(r: Reader, c: Collection, at: number): Reading {
  const zone = ownerZone(r);
  const there = liveRows(r, c);
  const rows = there.slice(-MOST_BEFORE);
  const isThere = (field: string, name: string): boolean => there.some((x) => sameKey(x.data[field], name));
  return {
    ...(isShipped(c.slug) ? { isTheirs: isThere } : {}),
    ...{ fields: c.schema.fields, today: dayOf(at, zone).name, currencies: currenciesOf(r, c.space) },
    now: {
      local: Temporal.Instant.fromEpochMilliseconds(at)
        .toZonedDateTimeISO(zone)
        .toPlainDateTime()
        .toString({ smallestUnit: 'minute' }),
      timeZone: zone,
    },
    before: (field) => rows.flatMap(({ data }) => (typeof data[field] === 'number' ? [data[field]] : [])),
  };
}
/** The currencies in which the owner has figures in this space. */
function currenciesOf(r: Reader, space: string): Set<string> {
  const found = new Set<string>();
  for (const c of collectionsIn(r, space)) {
    const money = c.schema.fields.filter((f) => f.type === 'money').map((f) => f.name);
    if (money.length === 0) continue;
    for (const { data } of liveRows(r, c))
      for (const f of money) {
        const v = data[f] as { currency?: unknown } | null | undefined;
        if (typeof v?.currency === 'string') found.add(v.currency);
      }
  }
  return found;
}

/** The place that these values are from: the message of the owner. */
export const ownersWord = (r: Reader, messageId: string, now: number): Evidence => ({
  ...{ kind: 'owner', ref: messageId, digest: sha256Hex(wordsOf(r, messageId)), observedAt: now },
});
/** What a row of the owner's own words may be shown to. */
export const labelsOf = (c: Collection): Labels => ({
  ...{ ...NONE, spaces: [c.space], private: c.schema.private },
});

/** The fields of a row that say which one it is, and the others. */
export const partedBy = ({ schema }: Collection, all: Values): { key: Values; values: Values } => {
  const isKey = ([f]: [string, unknown]): boolean => schema.key.includes(f);
  const entries = Object.entries(all);
  return {
    key: Object.fromEntries(entries.filter(isKey)),
    values: Object.fromEntries(entries.filter((e) => !isKey(e))),
  };
};
/** An entry of a log as it is written: with this day when none was said, and with its mark. */
export function filled(
  c: Collection,
  values: Values,
  o: { today: string; kind: 'said' | 'run' | 'photo'; of: string },
): { key: Values; values: Values } {
  const day = c.schema.fields.find((f) => f.type === 'date')?.name;
  const { [MARK]: _, ...rest } = values;
  void _;
  const all = day === undefined || !isEmpty(rest[day]) ? rest : { ...rest, [day]: o.today };
  const parts = c.schema.fields.filter((f) => f.name !== MARK).map((f) => all[f.name]);
  return { key: { [MARK]: markOf(o.kind, o.of, parts) }, values: all };
}

export const nameOf = (slug: string): string =>
  slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll('-', ' ');
/** How a row of those that ship is spoken of. */
const SPOKEN = new Map<string, (v: Values) => string>([
  [
    'money-transactions',
    (v) => (((v['amount'] as { minor?: number } | null | undefined)?.minor ?? 0) < 0 ? 'Paid' : 'Got'),
  ],
  ['money-accounts', () => 'Account'],
  ['holdings', () => 'Holding'],
]);
/** Whether it is one of those that ship, which somebody else keeps the figures of. */
export const isShipped = (slug: string): boolean => SPOKEN.has(slug);
/** What code writes beside an entry: its mark, who wrote it, and which line of a bank it is. No word is said of it. */
export const isOfCode = (slug: string, field: string): boolean =>
  field === MARK || field === 'source' || (isShipped(slug) && OF_CODE.includes(field));

const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);
/** `today`, `yesterday`, `12 December`. */
export function dayWords(day: string, today: string): string {
  const [d, now] = [Temporal.PlainDate.from(day), Temporal.PlainDate.from(today)];
  const away = d.until(now, { largestUnit: 'day' }).days;
  if (away === 0) return 'today';
  if (away === 1) return 'yesterday';
  return `${d.day} ${MONTHS[d.month - 1] ?? ''}${d.year === now.year ? '' : ` ${d.year}`}`;
}
/** A value as the owner would say it: `5 km`, `4.20 EUR`. */
export function valueWords({ schema, slug }: Collection, field: string, values: Values): string {
  const v = values[field];
  const unit = (schema.capture ?? []).flatMap((p) => p.slots).find((s) => s.field === field)?.unit;
  if (typeof v === 'number') return unit === undefined ? String(v) : `${v} ${unit}`;
  const money = v as { minor?: number; currency?: string } | null | undefined;
  // "Paid" says already that it is less.
  if (isShipped(slug) && typeof money?.minor === 'number' && field === 'amount')
    return shown({ ...money, minor: Math.abs(money.minor) });
  return shown(v);
}

/** `Runs: 5 km, today.` No name of a field stands in it. */
export function entryLine(
  c: Collection,
  data: Values,
  o: { today: string; isFirst?: boolean; was?: string },
): string {
  const fields = c.schema.fields.filter((f) => !isOfCode(c.slug, f.name));
  const dates = fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  const said = fields.filter((f) => !dates.includes(f) && !isEmpty(data[f.name]));
  const [day] = dates.flatMap((f) => {
    const v = data[f.name];
    if (isEmpty(v)) return [];
    return [typeof v === 'string' ? v : textOf((v as { local?: string }).local).slice(0, 10)];
  });
  const parts = [
    ...said.map((f) => valueWords(c, f.name, data)),
    ...(day === undefined || day === '' ? [] : [dayWords(day, o.today)]),
  ].join(', ');
  const name = SPOKEN.get(c.slug)?.(data) ?? nameOf(c.slug);
  const begun =
    o.isFirst === true && !isShipped(c.slug)
      ? `Started a log: ${name}. ${upper(parts)}.`
      : `${name}: ${parts}.`;
  return `${begun}${o.was === undefined ? '' : ` It was ${o.was}.`}`;
}
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Puts the one line into the talk. From then on the change goes by the name of its card. */
export function tellEntry(
  t: Tx,
  c: Collection,
  o: {
    text: string;
    changeId: string;
    threadId: string;
    runId?: string;
    isRead?: boolean;
    /** Of a row that a bot wrote in its own words: what its talk had read until then. */
    labels?: Labels;
  },
  rename: (t: Tx, from: string, to: string) => void,
): string | null {
  const card = putNotice(t, {
    ...{ code: ENTRY, text: o.text, actions: ['undo', 'ack'], threadId: o.threadId },
    // What was read in a picture is the word of whoever wrote it there.
    labels: unionLabels({ ...labelsOf(c), untrusted: o.isRead === true }, o.labels ?? NONE),
    ...(o.runId === undefined ? {} : { runId: o.runId }),
  });
  if (card !== null) rename(t, o.changeId, card);
  return card;
}
export const todayOf = (r: Reader, clock: Pick<Clock, 'now'>): string =>
  dayOf(clock.now(), ownerZone(r)).name;
