import type { CardRecord, DigestCard, DigestItem, Json, Labels } from '@xinu/proto';
import { morningItems } from '../attention/morning.ts';
import { SPACES } from '../bots/names.ts';
import { withDeadline } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { readMeta } from '../gateway/meta.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import { Registry } from '../registry.ts';
import type { EngineContent, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { threadBehind } from '../tools/cards/digest.ts';
import { NONE } from '../tools/labels.ts';
import type { Automation, AutomationId } from './automation.ts';
import { awayItem } from './away.ts';
import { RESULTS } from './delivery.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { type GateInput, type GateOutput, registerGate } from './registries.ts';
import {
  type Occurrence,
  type Stored,
  audienceOf,
  automationsWhere,
  findAutomation,
  occurrencesWhere,
} from './rows.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** What began so shortly before the morning card is waited for, and so long (rule 44). */
const FRESH_MS = 30 * MINUTE_MS;
export const WAIT_MS = 5 * MINUTE_MS;
/** A section of another part of the daemon that has not answered by then is named as missing. */
const SECTION_MS = 30_000;
const MOST_ITEMS = 200;
const SUMMARY_CHARS = 600;
const TITLE_CHARS = 120;

/** What a lane adds for one space, and the accounts that any of it came from: with one of those it is forgotten. */
export interface Section {
  items: DigestItem[];
  accounts: string[];
}
/** Meetings, deadlines, mail that asks for something. Code, and no model. `since`: when the last morning card went out. */
export type BriefSection = (space: string, now: number, since: number) => Promise<Section>;
const registered = new Registry<string, BriefSection>('section of the morning card');
/** In `wire`. The name stands over its items, beside the space. */
export const registerBriefSection = (name: string, fn: BriefSection): void => registered.add(name, fn);

/** What the registered sections say, asked outside of any transaction. */
export interface Sections {
  found: ({ space: string; name: string } & Section)[];
  /** Those that did not answer. */
  missing: string[];
}
/** The morning card as it would be now, with what is taken into it. */
export interface Composed {
  card: DigestCard;
  labels: Labels;
  /** The cards that it stands for from now on. */
  takes: string[];
}
/** Port `brief`, for whoever shows the same thing at another time. It sends nothing and changes nothing. */
export interface Brief {
  compose(): Promise<Composed>;
  /** Whether it comes within the hour, so that what is found meanwhile waits for it. */
  isNear(r: Reader): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    brief: Brief;
  }
}

export const BRIEF_GATE = 'brief_items';
/** The check that every morning card has: whether there is anything in its own space for a model to write about. */
export function registerBriefGate(p: Parts): void {
  registerGate(BRIEF_GATE, async (i: GateInput): Promise<GateOutput> => {
    const space = p.store().readTx((r) => findAutomation(r, { bot: i.bot, slug: i.automation })?.space) ?? '';
    const [items, more] = [
      p.store().readTx((r) => gatheredIn(p, r).filter((g) => g.s.space === space).length),
      (await askSections(p, [space])).found.flatMap((x) => x.items).length,
    ];
    if (items + more === 0) return { wake: false, labels: NONE };
    // Numbers only: what was gathered stays with who gathered it (rule 45).
    return {
      ...{ wake: true, labels: NONE },
      context: `Gathered for the card since the last one: ${items + more}.`,
    };
  });
}

export async function askSections(p: Parts, spaces: readonly string[] = SPACES): Promise<Sections> {
  const now = p.clock.now();
  const since = p.store().readTx((r) => {
    // Only one that every device sees is switched on.
    const s = automationsWhere(r, 'enabled = 1').find(
      (x) => isShared(r, x) && inForce(p, r, x)?.brief === true,
    );
    return s === undefined ? now - DAY_MS : lastOf(r, s, now);
  });
  const all: Sections = { found: [], missing: [] };
  await Promise.all(
    spaces.flatMap((space) =>
      registered.keys().map(async (name) => {
        const fn = registered.get(name);
        if (fn === undefined) return;
        try {
          const said = await withDeadline(p.clock, SECTION_MS, fn(space, now, since), () => tooLong(name));
          if (said.items.length > 0) all.found.push({ space, name, ...said });
        } catch (e) {
          p.log().error('scheduler.brief_section', e);
          all.missing.push(name);
        }
      }),
    ),
  );
  const order = (x: { space: string; name: string }): number =>
    SPACES.findIndex((space) => space === x.space) * registered.keys().length +
    registered.keys().indexOf(x.name);
  all.found.sort((a, b) => order(a) - order(b));
  return { ...all, missing: [...new Set(all.missing)] };
}
const tooLong = (name: string): XinuError => new XinuError('timeout', `the section ${name} took too long`);

/** Every device sees the morning card, so what one talk alone had asked for is not on it, nor that it is missing. */
const isShared = (r: Reader, s: Stored): boolean => audienceOf(r, s) === 'space';

interface Gathered {
  s: Stored;
  a: Automation;
  card: { id: string; kind: string; body: Json; fallback: string | null; labels: Labels };
}
/** The cards that were gathered for the morning and that nobody has been told of yet, the oldest first. */
function gatheredIn(p: Parts, r: Reader): Gathered[] {
  return r
    .prepare(
      `SELECT c.id, c.kind, c.body, c.fallback, c.labels, o.bot, o.automation FROM deliveries d
         JOIN cards c ON c.id = d.card_id JOIN occurrences o ON o.id = d.occurrence_id
         JOIN threads h ON h.id = c.thread_id
       WHERE c.state = 'open' AND d.seen_at IS NULL AND h.private_to IS NULL
         AND c.kind IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
           SELECT 1 FROM attention_log l WHERE l.item_id IN (c.id, o.run_id) AND l.channel IN ('notify', 'urgent'))
       ORDER BY d.rowid`,
    )
    .all([JSON.stringify(RESULTS)])
    .flatMap((x) => {
      const id = { bot: String(x['bot']), slug: String(x['automation']) };
      const [s, a] = [findAutomation(r, id), inForce(p, r, id)];
      if (s === null || a?.delivery.notify !== 'brief' || !isShared(r, s)) return [];
      const card = {
        ...{ id: String(x['id']), kind: String(x['kind']), body: JSON.parse(String(x['body'])) as Json },
        fallback: x['fallback'] === null ? null : String(x['fallback']),
        labels: JSON.parse(String(x['labels'])) as Labels,
      };
      return [{ s, a, card }];
    });
}

const cut = (text: string, most: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= most ? line : `${line.slice(0, most - 1)}…`;
};
const heading = (space: string, name: string): string =>
  `${space.charAt(0).toUpperCase()}${space.slice(1)} · ${name}`;

/**
 * The items of a card, each named by the card that it came on, so that an answer finds the bot that gathered it. One that
 * the owner has settled there already is left out.
 */
function itemsOf(r: Reader, { a, card }: Gathered, section: string): DigestItem[] {
  if (card.kind === 'digest') {
    const done = readMeta<Record<string, Json>>(r, `digest_done:${card.id}`, {});
    return (card.body as unknown as DigestCard).items
      .filter((i) => !Object.hasOwn(done, i.id))
      .map((i) => ({ ...i, id: `${card.id}/${i.id}`, section }));
  }
  const { markdown, name, title } = card.body as { markdown?: string; name?: string; title?: string };
  return [
    {
      ...{ id: `${card.id}/card`, title: cut(a.name, TITLE_CHARS), section },
      summary: cut(markdown ?? card.fallback ?? title ?? name ?? 'Open it to see it.', SUMMARY_CHARS),
      ...{ source: { kind: 'card', ref: card.id }, asksOwner: false, actions: ['open', 'dismiss'] },
    },
  ];
}
/** L13b: begins a chat in which the bot drafts the answer to one conversation and has read nothing else. */
export type StartReply = (
  t: Tx,
  i: {
    bot: string;
    space: string;
    item: { channel: string; account: string } & Record<string, string>;
    deviceId: string;
  },
) => { threadId: string; runId: string };
/** What an answer hands back when a chat has begun. */
export const REPLY = 'reply';

/** An item of a digest: seen, put away, or answered by the bot that has gathered it (rules 35 and 36 of L20). */
export const digestAnswer =
  (o: { start: () => StartReply | null }): CardAnswer =>
  (t, card, answer, { deviceId }) => {
    const { action, item: id } = answer as { action?: Json; item?: Json };
    if (action === 'open') return 'stays';
    if (action === 'dismiss') return 'final';
    if (action !== 'draft_reply') throw new XinuError('invalid_argument', 'no item is answered like that');
    const items = card.kind === 'digest' ? card.body.items : [];
    const item = items.find((i) => i.id === id);
    const thread = item?.actions.includes('draft_reply') === true ? threadBehind(item.source) : null;
    if (thread === null)
      throw new XinuError('invalid_argument', 'this item cannot be answered', { field: 'item' });
    const start = o.start();
    if (start === null)
      throw new XinuError('unsupported', 'no bot can write a reply yet', { kind: 'not_built', lane: 'L13b' });
    const { threadId } = start(t, { ...gatheredBy(t, card, item?.id ?? ''), item: thread, deviceId });
    return { stays: { ref: REPLY, id: threadId }, settles: true };
  };
/** Of the morning card, whose items are named by the card that they came on, the bot of that card. */
function gatheredBy(r: Reader, card: CardRecord, item: string): { bot: string; space: string } {
  const [from = '', ...rest] = item.split('/');
  const row = r
    .prepare('SELECT h.bot, h.space FROM cards c JOIN threads h ON h.id = c.thread_id WHERE c.id = ?')
    .get([rest.length === 0 ? card.id : from]);
  if (row === undefined) throw new XinuError('not_found', 'the card that this came on is gone');
  return { bot: String(row['bot']), space: String(row['space']) };
}

/** Whether something that began a short while ago for the card is still at work. */
export function isGathering(p: Parts, r: Reader, dueAt: number): boolean {
  return occurrencesWhere(r, "state IN ('due', 'running') AND due_at > ? AND due_at <= ?", [
    ...[dueAt - FRESH_MS, dueAt],
  ]).some((o) => {
    const s = findAutomation(r, o);
    return s !== null && isShared(r, s) && inForce(p, r, o)?.delivery.notify === 'brief';
  });
}

/** What should have come and did not, in one line (rule 44). */
function missingFrom(p: Parts, r: Reader, since: number, now: number, sections: Sections) {
  const lines: string[] = sections.missing.map((name) => `“${name}” could not be read.`);
  let labels = NONE;
  for (const s of automationsWhere(r, 'enabled = 1')) {
    const a = inForce(p, r, s);
    if (a?.delivery.notify !== 'brief' || !isShared(r, s)) continue;
    const last = occurrencesWhere(
      r,
      "bot = ? AND automation = ? AND state <> 'coalesced' AND due_at > ? AND due_at <= ?",
      [s.bot, s.slug, since, now],
      'due_at DESC, id DESC LIMIT 1',
    )[0];
    const why = s.holds.length > 0 ? 'stands still' : last === undefined ? null : wentWrong(last);
    if (why === null) continue;
    lines.push(`“${a.name}” ${why}.`);
    labels = unionLabels(labels, s.labels);
  }
  return { lines, labels };
}
function wentWrong(o: Occurrence): string | null {
  if (o.state === 'failed') return 'failed';
  if (o.state === 'skipped') return 'was not started';
  return o.state === 'due' || o.state === 'running' ? 'is not done yet' : null;
}

/** When the last one was sent, else a day ago. */
function lastOf(r: Reader, { bot, slug }: AutomationId, now: number): number {
  const at = r
    .prepare(
      `SELECT max(d.delivered_at) AS at FROM deliveries d JOIN occurrences o ON o.id = d.occurrence_id
       WHERE o.bot = ? AND o.automation = ? AND d.dedupe_key = o.id || ?`,
    )
    .get([bot, slug, MORNING])?.['at'];
  return typeof at === 'number' ? at : now - DAY_MS;
}
/** Ends the key of the one delivery of a morning card, whatever its run has shown before. */
export const MORNING = ':morning';

/**
 * Puts the card together, by code alone (rule 44): what its own run wrote, what was gathered in each space, what the other
 * parts of the daemon add, and what is missing. No model reads any of it (rule 45).
 */
export function composeBrief(
  p: Parts,
  r: Reader,
  morning: { s: Stored; a: Automation } | null,
  own: readonly string[],
  sections: Sections,
): Composed {
  const now = p.clock.now();
  const from = morning === null ? now - DAY_MS : lastOf(r, morning.s, now);
  const items: DigestItem[] = [];
  const gaps: DigestCard['range']['gaps'] = [];
  const takes: string[] = [];
  // One in a private talk takes nothing away from the other devices.
  const isForAll = morning === null || isShared(r, morning.s);
  let labels = NONE;
  let leftOut = 0;
  const add = (found: readonly DigestItem[], of: Labels, card?: Gathered['card']): void => {
    const fits = found.slice(0, Math.max(0, MOST_ITEMS - items.length));
    leftOut += found.length - fits.length;
    const source = card?.kind === 'digest' ? (card.body as unknown as DigestCard) : null;
    if (source !== null) {
      leftOut += source.leftOut;
      gaps.push(...source.range.gaps);
    }
    if (fits.length > 0 || (source !== null && (source.leftOut > 0 || source.range.gaps.length > 0)))
      labels = unionLabels(labels, of);
    items.push(...fits);
    // One that did not fit whole stays where it is.
    if (card !== undefined && fits.length === found.length && isForAll) takes.push(card.id);
  };
  if (morning !== null)
    for (const card of cardsBy(r, own))
      add(itemsOf(r, { ...morning, card }, heading(morning.s.space, morning.a.name)), card.labels, card);
  const gathered = gatheredIn(p, r);
  for (const space of SPACES) {
    for (const g of gathered.filter((x) => x.s.space === space))
      add(itemsOf(r, g, heading(space, g.a.name)), g.card.labels, g.card);
    for (const x of sections.found.filter((y) => y.space === space))
      add(
        x.items.map((i) => ({ ...i, section: heading(space, x.name) })),
        { spaces: [space], private: true, untrusted: true, privateSources: x.accounts },
      );
  }
  const missing = missingFrom(p, r, from, now, sections);
  if (missing.lines.length > 0)
    add(
      [
        {
          ...{ id: 'missing', title: 'Not everything came', summary: cut(missing.lines.join(' '), 2000) },
          ...{ source: { kind: 'xinu', ref: 'missing' }, asksOwner: false, actions: [] },
        },
      ],
      missing.labels,
    );
  const isQuiet = items.length === 0 && leftOut === 0 && gaps.length === 0;
  const away = awayItem(r);
  if (away !== null) add([away.item], away.labels);
  add(morningItems(r), NONE);
  const title = isQuiet ? 'Nothing needs you' : dayWords(now, ownerZone(r));
  const range = { from: gaps.reduce((at, g) => Math.min(at, g.from), from), to: now, gaps };
  return { card: { title, range, leftOut, items }, labels, takes };
}
const dayWords = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    ...{ weekday: 'long', day: 'numeric', month: 'long', timeZone: zone },
  }).format(at);

const cardsBy = (r: Reader, ids: readonly string[]): Gathered['card'][] =>
  r
    .prepare(
      `SELECT id, kind, body, fallback, labels FROM cards
       WHERE state = 'open' AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all([JSON.stringify(ids)])
    .map((x) => ({
      ...{ id: String(x['id']), kind: String(x['kind']), body: JSON.parse(String(x['body'])) as Json },
      fallback: x['fallback'] === null ? null : String(x['fallback']),
      labels: JSON.parse(String(x['labels'])) as Labels,
    }));

/** What it stands for is there no more by itself. */
export function takeOver(t: Tx, takes: readonly string[]): void {
  for (const id of takes) t.updateCard(id, { state: 'superseded' });
}
export const asCard = (c: Composed): EngineContent => ({ kind: 'digest', body: c.card });
