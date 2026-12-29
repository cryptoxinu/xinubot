import { findRow } from '../connections/rows.ts';
import type { Account } from '../connections/types.ts';
import { type Handle, domainOf } from '../connectors/shared/handles.ts';
import { bindingIn } from '../connectors/shared/account-work.ts';
import { dayOf } from '../engine/zone.ts';
import type { Logger } from '../log.ts';
import type { People, Person } from '../memory/people.ts';
import { holds } from '../memory/tombstones.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { isShared, registrable } from '../trackers/domains.ts';
import type { FeedItem, WikiFeed } from './feeds/types.ts';
import { unfit } from './checks.ts';
import { began, isUsable, stillHolds, switchOf } from './guard.ts';
import { link, pagesIn, putSource, titleKey } from './rows.ts';
import { type StartParts, insertPage, isOwn, labelOf, pageNamed } from './start.ts';
import { FIRST_DAYS, MOST_DAYS, type Page, type Reader } from './types.ts';

export interface ScanParts extends StartParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  people: () => People;
  feeds: () => readonly WikiFeed[];
  newId: (p: 'wkp' | 'wks') => string;
  zone: (r: Reader) => string;
}
export interface ScanReport {
  /** Days of an account of which there may be more than was read. */
  cut: { account: string; day: string }[];
  /** Accounts that could not be read to the end. */
  unread: string[];
}

/** `cursors.position` of the stream `wiki`. */
interface Position {
  binding: number;
  /** The last day that had ended when it was read. */
  day: string;
  /** Nothing of this day or before it is ever read here: the account came from the other space then. */
  floor?: string;
}
const STREAM = 'wiki';
const plus = (day: string, days: number): string => Temporal.PlainDate.from(day).add({ days }).toString();

function positionOf(r: Reader, account: string): Position | 'moved' | null {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([account, STREAM]);
  if (row === undefined) return null;
  const p = JSON.parse(String(row['position'])) as Partial<Position>;
  return p.day === undefined || p.binding === undefined ? 'moved' : (p as Position);
}
const setPosition = (t: Tx, account: string, p: Position, now: number): void =>
  void t
    .prepare(
      `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
    )
    .run([account, STREAM, JSON.stringify(p), now]);

/** Lets the next night read the last weeks once more. What is there already stays one source. */
export function lookBack(t: Tx, space: string, zone: string, now: number): void {
  const from = plus(dayOf(now, zone).name, -FIRST_DAYS - 1);
  for (const x of t.prepare("SELECT id FROM accounts WHERE space = ? AND state <> 'removing'").all([space])) {
    const account = String(x['id']);
    const p = positionOf(t, account);
    if (p === null || p === 'moved' || p.day <= from) continue;
    setPosition(t, account, { ...p, day: p.floor !== undefined && p.floor > from ? p.floor : from }, now);
  }
}

/** The first part of the night (rules 3 to 7): code alone finds what is new and which pages it belongs to. */
export async function scan(p: ScanParts, space: string, signal: AbortSignal): Promise<ScanReport> {
  const report: ScanReport = { cut: [], unread: [] };
  const on = p.store().readTx((r) => switchOf(r, space));
  if (on === null) return report;
  for (const feed of p.feeds().filter((f) => on.kinds.includes(f.kind)))
    for (const a of feed.accounts(space)) {
      if (signal.aborted) return report;
      try {
        if (!(await scanAccount(p, space, feed, a, signal, report))) report.unread.push(a.id);
      } catch (e) {
        // One account that does not answer holds up none of the others, and its position stays.
        p.log().error('wiki.scan', e, { account: a.id });
        report.unread.push(a.id);
      }
    }
  return report;
}

async function scanAccount(
  p: ScanParts,
  space: string,
  feed: WikiFeed,
  a: Account,
  signal: AbortSignal,
  report: ScanReport,
): Promise<boolean> {
  const { store, clock } = p;
  const start = store().tx((t) => {
    const on = switchOf(t, space);
    const row = findRow(t, a.id);
    if (on === null || row === null || row.space !== space || !isUsable(t, row)) return null;
    const zone = p.zone(t);
    const today = dayOf(clock.now(), zone).name;
    const binding = bindingIn(t, row);
    const known = positionOf(t, a.id);
    if (known === 'moved') setPosition(t, a.id, { binding, day: today, floor: today }, clock.now());
    const first = plus(dayOf(on.at, zone).name, -FIRST_DAYS - 1);
    const at =
      known === 'moved'
        ? { binding, day: today, floor: today }
        : known?.binding === binding
          ? known
          : { binding, day: first, ...(known?.floor === undefined ? {} : { floor: known.floor }) };
    return { began: began(t, space, on, [row]), today, zone, row, at };
  });
  if (start === null) return false;
  const { today, zone, row } = start;
  let { at } = start;
  const oldest = plus(today, 1 - MOST_DAYS);
  let day = plus(at.floor !== undefined && at.floor > at.day ? at.floor : at.day, 1);
  // After a long time off the last weeks alone are read: a page of now does not wait for those of a year ago.
  if (day < oldest) day = oldest;
  const last = feed.wholeDays === true ? plus(today, -1) : today;
  const hasPage = (handle: Handle): boolean =>
    store().readTx((r) => {
      const person = p.people().byHandle(r, { space }, handle);
      return person !== null && pageOfPerson(r, space, person.entityId) !== null;
    });
  const look = { last, zone, hasPage };
  for (; day <= last; day = plus(day, 1)) {
    if (signal.aborted || !store().readTx((r) => stillHolds(r, start.began, [feed.kind]))) return false;
    const [account] = start.began.accounts;
    const under = { signal, ...(account === undefined ? {} : { signIn: account.signIn }) };
    const found = await feed.scan(row, day, under, look);
    if (found.isCut) report.cut.push({ account: a.id, day });
    const next = day < today ? { ...at, day } : at;
    const isKept = store().tx((t) => {
      if (!stillHolds(t, start.began, [feed.kind])) return false;
      keepDay(p, t, { space, feed, row, binding: at.binding, zone, items: found.items });
      setPosition(t, a.id, next, clock.now());
      return true;
    });
    if (!isKept) return false;
    at = next;
  }
  return true;
}

interface Day {
  space: string;
  feed: WikiFeed;
  row: Account;
  binding: number;
  zone: string;
  items: readonly FeedItem[];
}
/** The sources and links of one day, in one transaction with the position. */
function keepDay(p: ScanParts, t: Tx, d: Day): void {
  const { space, feed, row } = d;
  // What the owner sent makes the people of whom the rest of the day may be read.
  const items = d.items.toSorted((x, y) => Number(x.by !== null) - Number(y.by !== null) || x.at - y.at);
  for (const i of items) {
    const isOwners = i.by === null;
    const people = i.by === undefined || i.by === null ? i.people : [i.by];
    const known = people.flatMap((s) => {
      const ctx = { space, privateSources: [row.id] };
      if (isOwners && i.begins) return p.people().ensure(t, ctx, s.handle, s.name, 'untrusted') ?? [];
      return p.people().byHandle(t, { space }, s.handle) ?? [];
    });
    if (isOwners && i.begins) for (const person of known) candidate(p, t, space, person);
    const pages = pagesFor(t, space, known, i.said);
    // Of somebody else only those with a page count, whatever stands in the subject.
    const isKnown = isOwners || known.some((x) => pageOfPerson(t, space, x.entityId) !== null);
    if (pages.length === 0 || (!isKnown && i.by !== undefined)) continue;
    const by = isOwners || i.by === undefined ? null : (known[0]?.entityId ?? null);
    const source = putSource(
      t,
      space,
      {
        ...{ kind: feed.kind, account: row.id, binding: String(d.binding) },
        item: `${feed.kind}:${row.id}:${i.item}`,
        ref: { ...i.ref, with: people.map((x) => `${x.handle.kind}:${x.handle.value}`).slice(0, 50) },
        ...{ title: i.title ?? null, at: i.at, byOwner: isOwners, by, labels: i.labels },
      },
      { newId: p.newId, now: p.clock.now() },
    );
    if (source === null) continue;
    for (const page of pages) link(t, page, source, p.clock.now());
    if (isOwners && i.begins) {
      for (const person of known) becomesPage(t, space, person, d.zone);
      beginCompanies(p, t, space, d.zone, known);
    }
  }
}

const pageOfPerson = (r: Reader, space: string, person: string): { id: string; state: string } | null => {
  const x = r.prepare('SELECT id, state FROM wiki_pages WHERE space = ? AND anchor = ?').get([space, person]);
  return x === undefined ? null : { id: String(x['id']), state: String(x['state']) };
};
/** Whoever the owner writes to may get a page. Until then the row is shown nowhere (rule 6). */
function candidate(p: ScanParts, t: Tx, space: string, person: Person): void {
  if (pageOfPerson(t, space, person.entityId) !== null) return;
  insertPage(p, t, space, {
    ...{ kind: 'person', anchor: person.entityId, title: person.name, aliases: [], state: 'candidate' },
  });
}

const mailDomains = (x: Person): string[] =>
  x.handles.flatMap((h) => (h.kind === 'email' ? (registrable(domainOf(h.value)) ?? []) : []));
/** The pages to which something belongs, by its people and by the names in it. No model has a say in it (rule 5). */
export function pagesFor(r: Reader, space: string, people: readonly Person[], said: string): string[] {
  const persons = people.flatMap((x) => pageOfPerson(r, space, x.entityId) ?? []);
  const domains = new Set(people.flatMap(mailDomains));
  const others = pagesIn(r, space).filter((page) =>
    page.kind === 'company'
      ? page.aliases.some((d) => domains.has(d))
      : page.kind === 'project' && isNamed(page, said),
  );
  return [
    ...new Set([...persons.filter((x) => x.state !== 'closed').map((x) => x.id), ...others.map((x) => x.id)]),
  ];
}
export const isNamed = (page: Pick<Page, 'title' | 'aliases'>, said: string): boolean =>
  [page.title, ...page.aliases].some((name) => name !== '' && holds(said.toLowerCase(), name.toLowerCase()));

const datesOf = (r: Reader, sql: string, given: readonly string[], zone: string): Set<string> =>
  new Set(
    r
      .prepare(sql)
      .all([...given])
      .map((x) => dayOf(Number(x['at']), zone).name),
  );
/** On two different dates the owner has written to them (rule 5). */
function becomesPage(t: Tx, space: string, person: Person, zone: string): void {
  const page = pageOfPerson(t, space, person.entityId);
  if (page?.state !== 'candidate') return;
  const dates = datesOf(
    t,
    `SELECT s.at FROM wiki_links k JOIN wiki_sources s ON s.id = k.source_id WHERE k.page_id = ? AND s.by_owner = 1`,
    [page.id],
    zone,
  );
  if (dates.size >= 2)
    t.prepare("UPDATE wiki_pages SET state = 'live', title = ? WHERE id = ?").run([person.name, page.id]);
}

/** Two people under one registered name, on two dates (rule 38). */
function beginCompanies(p: ScanParts, t: Tx, space: string, zone: string, people: readonly Person[]): void {
  for (const domain of new Set(people.flatMap(mailDomains))) {
    if (isShared(domain) || isOwn(t, space, domain)) continue;
    const title = labelOf(domain);
    if (unfit(p.redactor(), title) !== null) continue;
    const there = t
      .prepare('SELECT 1 AS n FROM wiki_pages WHERE space = ? AND anchor IS NULL AND title_key = ?')
      .get([space, titleKey(t, title)]);
    if (there !== undefined || pageNamed(t, space, domain) !== null || pageNamed(t, space, title) !== null)
      continue;
    const written = t
      .prepare(
        `SELECT DISTINCT s.id, s.at, w.value AS handle FROM wiki_sources s, json_each(s.ref, '$.with') w
         WHERE s.space = ? AND s.by_owner = 1 AND s.kind = 'mail' AND s.state <> 'blocked'
           AND w.value GLOB 'email:*' AND instr(w.value, ?) > 0`,
      )
      .all([space, domain])
      .filter((x) => registrable(domainOf(String(x['handle']))) === domain);
    const persons = new Set(
      written.flatMap((x) => {
        const value = String(x['handle']).slice('email:'.length);
        return p.people().byHandle(t, { space }, { kind: 'email', value })?.entityId ?? [];
      }),
    );
    const dates = new Set(written.map((x) => dayOf(Number(x['at']), zone).name));
    if (persons.size < 2 || dates.size < 2) continue;
    const page = insertPage(p, t, space, { kind: 'company', title, aliases: [domain], state: 'live' });
    for (const x of written) link(t, page, String(x['id']), p.clock.now());
  }
}
