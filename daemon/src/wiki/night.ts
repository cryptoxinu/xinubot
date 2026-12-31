import type { JsonObject, Labels } from '@xinu/proto';
import { dayOf } from '../engine/zone.ts';
import { LIMIT_WORDS } from '../engine/budget.ts';
import type { Budget } from '../engine/types.ts';
import type { AllowedChain, ModelClient, ModelRef } from '../models/types.ts';
import type { People } from '../memory/people.ts';
import type { Redactor } from '../ports.ts';
import { BudgetGate } from '../runtime/budget-gate.ts';
import { checked, contextPolicy } from '../runtime/provider-check.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { findRow } from '../connections/rows.ts';
import { nameShown, sentOf } from './checks.ts';
import { draftIn, draftSchema, judged } from './draft.ts';
import { type Began, began, stillHolds, switchOf } from './guard.ts';
import { NightGate } from './night-gate.ts';
import { pieceAt } from './own.ts';
import { type SentSource, bodyText, systemText, withIds } from './prompt.ts';
import { publish } from './publish.ts';
import { digester, labelsOfPage, linesOf, pageOf, sourceOf } from './rows.ts';
import { type ScanParts, type ScanReport, scan } from './scan.ts';
import {
  HISTORY,
  type Line,
  MOST_HISTORY,
  MOST_PIECE,
  MOST_STORED,
  type Page,
  type Reader,
  type Source,
  type WikiKind,
} from './types.ts';

/** Rule 10, in characters: at most 8,000 tokens in, of which a text in English has about one for every four. */
const MOST_BODY = 24_000;
/** With less of its sources than that no request is worth its price. */
const LEAST_BODY = 1_500;
/** So many pages are passed over for their price in one night. What the others are written from is not even read then. */
const MOST_DEAR = 5;
const MOST_OUTPUT = 1_500;
const MOST_CLAIMED = 20;
const MOST_MS = 90_000;
const MOST_FAILURES = 3;

/** The whole text of a source as it reads now. */
export type SourceText = { text: string; title?: string } | 'gone' | 'refused';
export interface NightParts extends ScanParts {
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Budget;
  chain: (of: { bot: string; threadId: string; space: string }) => Promise<ModelRef[]>;
  conventions: (r: Reader, space: string) => string;
  newId: (p: 'wkp' | 'wks' | 'wkl') => string;
  /** The text of a source that no feed has: what the owner added or said, and what a bot found. */
  own: (s: Source) => SourceText;
}
export interface NightReport extends ScanReport {
  written: number;
  refused: number;
  /** Pages that wait, as the model costs more than what was left of the night. */
  dear: number;
  /** Sources of which only the beginning was read. */
  long: number;
  /** Why nothing more was written, in words for the owner. */
  held?: string;
}
type Outcome = 'done' | 'failed' | 'stale' | 'over' | 'dear' | { held: string };

interface Claim {
  page: Page;
  sources: { source: Source; readTo: number }[];
  lines: Line[];
  labels: Labels;
  began: Began;
  /** Of everything that was ever worked into this page: with one of them switched off it is not written (rule 26). */
  kinds: WikiKind[];
  /** Those of the sources against which a fault counts now: the one that is read, or all that the last request holds. */
  asked: string[];
}

/** At a start: a call that a stop cut off counts, and what it held waits again (rule 15). */
export const giveBack = (t: Tx): void =>
  void t.prepare("UPDATE wiki_links SET state = 'waiting' WHERE state = 'claimed'").run();

/** The nightly job: the new mail of both spaces by code, then the pages, the longest waiting first. */
export async function night(
  p: NightParts,
  spaces: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, NightReport>> {
  const reports = new Map<string, NightReport>();
  for (const space of spaces) {
    if (p.store().readTx((r) => switchOf(r, space)) === null) continue;
    reports.set(space, {
      ...(await scan(p, space, signal)),
      ...{ written: 0, refused: 0, dear: 0, long: 0 },
    });
  }
  const passed = new Set<string>();
  const held = new Set<string>();
  while (!signal.aborted) {
    const next = p.store().readTx((r) =>
      nextPage(
        r,
        [...reports.keys()].filter((s) => !held.has(s)),
        passed,
      ),
    );
    if (next === null) break;
    const report = reports.get(next.space);
    if (report === undefined) break;
    const claim = p.store().tx((t) => claimed(t, next));
    if (claim === null) {
      passed.add(next.id);
      continue;
    }
    let outcome: Outcome;
    try {
      outcome = await write(p, claim, report, signal);
    } catch (e) {
      p.log().error('wiki.write', e, { page: next.id });
      outcome = 'failed';
    }
    p.store().tx((t) => {
      settle(t, claim, outcome === 'failed');
      // It goes behind the others, or it would be the first one of every night.
      if (outcome === 'dear')
        t.prepare("UPDATE wiki_links SET queued_at = ? WHERE page_id = ? AND state = 'waiting'").run([
          ...[p.clock.now(), next.id],
        ]);
    });
    if (outcome === 'over') {
      report.held = 'The rest waits for the next night: this one has had its share';
      break;
    }
    if (outcome === 'dear') report.dear += 1;
    if ([...reports.values()].reduce((n, x) => n + x.dear, 0) >= MOST_DEAR) break;
    if (typeof outcome === 'object') {
      report.held = outcome.held;
      held.add(next.space);
    } else if (outcome !== 'done') passed.add(next.id);
  }
  return reports;
}

function nextPage(r: Reader, spaces: readonly string[], passed: ReadonlySet<string>): Page | null {
  const row = r
    .prepare(
      `SELECT p.* FROM wiki_links k JOIN wiki_pages p ON p.id = k.page_id JOIN wiki_sources s ON s.id = k.source_id
       WHERE k.state = 'waiting' AND p.state = 'live' AND s.state = 'present'
         AND p.space IN (SELECT value FROM json_each(?1)) AND p.id NOT IN (SELECT value FROM json_each(?2))
       ORDER BY k.queued_at, s.at, p.id LIMIT 1`,
    )
    .get([JSON.stringify(spaces), JSON.stringify([...passed])]);
  return row === undefined ? null : pageOf(row);
}

/** One transaction that takes the page's oldest sources and notes what the page is now. It spends nothing (rule 9). */
function claimed(t: Tx, page: Page): Claim | null {
  const on = switchOf(t, page.space);
  if (on === null) return null;
  const kinds = t
    .prepare(
      `SELECT DISTINCT s.kind FROM wiki_links k JOIN wiki_sources s ON s.id = k.source_id
       WHERE k.page_id = ? AND k.done_rev IS NOT NULL AND s.state <> 'blocked'`,
    )
    .all([page.id])
    .map((x) => x['kind'] as WikiKind);
  if (!kinds.every((k) => on.kinds.includes(k))) return null;
  const sources = t
    .prepare(
      `SELECT s.*, k.read_to FROM wiki_links k JOIN wiki_sources s ON s.id = k.source_id
       WHERE k.page_id = ? AND k.state = 'waiting' AND s.state = 'present'
         AND s.kind IN (SELECT value FROM json_each(?)) ORDER BY s.at, s.id LIMIT ?`,
    )
    .all([page.id, JSON.stringify(on.kinds), MOST_CLAIMED])
    .map((x) => ({ source: sourceOf(x), readTo: Number(x['read_to']) }));
  if (sources.length === 0) return null;
  const mark = t.prepare("UPDATE wiki_links SET state = 'claimed' WHERE page_id = ? AND source_id = ?");
  for (const { source } of sources) mark.run([page.id, source.id]);
  const ids = [...new Set(sources.flatMap((x) => x.source.account ?? []))];
  const accounts = ids.flatMap((id) => findRow(t, id) ?? []);
  return {
    ...{ page, sources, lines: linesOf(t, page.id), labels: labelsOfPage(t, page.id) },
    began: began(t, page.space, on, accounts),
    kinds: [...new Set([...kinds, ...sources.map((x) => x.source.kind)])],
    asked: [],
  };
}
/** What is still claimed waits again. A call that went wrong counts against each source that it was sent. */
function settle(t: Tx, c: Claim, isFailed: boolean): void {
  if (isFailed)
    t.prepare(
      `UPDATE wiki_links SET failures = failures + 1,
         state = iif(failures + 1 >= ${MOST_FAILURES}, 'failed', 'waiting') WHERE page_id = ? AND state = 'claimed'
         AND source_id IN (SELECT value FROM json_each(?))`,
    ).run([c.page.id, JSON.stringify(c.asked)]);
  t.prepare("UPDATE wiki_links SET state = 'waiting' WHERE page_id = ? AND state = 'claimed'").run([
    c.page.id,
  ]);
}

/** One source of a page, read whole. */
interface ReadSource {
  source: Source;
  readTo: number;
  text: string;
  title: string | null;
}
/**
 * As much of them as has room, the oldest first. One that has to be cut goes on where it ended in the next request, and none is
 * cut only because others went before it.
 */
function fitting(all: readonly ReadSource[], room: number): (ReadSource & { to?: number })[] {
  const taken: (ReadSource & { to?: number })[] = [];
  let left = room;
  for (const x of all) {
    const wanted = Math.min(x.text.length - x.readTo, MOST_PIECE);
    if (taken.length > 0 && wanted > left) break;
    const piece = pieceAt(x.text, x.readTo, Math.min(MOST_PIECE, left));
    taken.push({ ...x, ...piece });
    left -= piece.text.length;
  }
  return taken;
}

/** Keep what is hidden everywhere out as well as words withheld in these conversations alone. */
function cleanFor(redactor: Redactor, text: string, threads: Iterable<string | null>): string {
  let clean = text;
  for (const thread of threads) clean = redactor.redact(clean, 'provider', { thread }).text;
  return clean;
}

/** A source can have been mentioned in several conversations. Clean it in each before cutting it up. */
function cleanSource(p: NightParts, source: Source): (text: string) => string {
  const from = source.ref?.from ?? [];
  const threads = new Set<string | null>([null]);
  if (from.length > 0)
    p.store().readTx((r) => {
      const sql = 'SELECT DISTINCT thread_id FROM messages WHERE id IN (SELECT value FROM json_each(?))';
      for (const row of r.prepare(sql).all([JSON.stringify(from)])) threads.add(String(row['thread_id']));
    });
  const redactor = p.redactor();
  return (text) => cleanFor(redactor, text, threads);
}

/** Reads what was claimed, asks one model once, and writes what passes. */
async function write(p: NightParts, c: Claim, report: NightReport, signal: AbortSignal): Promise<Outcome> {
  const { store, clock } = p;
  const { page } = c;
  const isStill = (r: Reader): boolean => stillHolds(r, c.began, c.kinds);
  const zone = store().readTx(p.zone);
  const redactor = p.redactor();
  const all: ReadSource[] = [];
  let isUnread = false;
  let size = 0;
  for (const { source, readTo } of c.sources) {
    if (size >= MOST_BODY) break;
    if (signal.aborted || !store().readTx(isStill)) return 'stale';
    // One that cannot be read without a fault counts by itself, and holds up the page three times at most.
    c.asked = [source.id];
    const got = await wholeOf(p, c, source, signal);
    if (got === null) {
      isUnread = true;
      continue;
    }
    if (got === 'gone' || got === 'refused') {
      store().tx((t) => {
        t.prepare('UPDATE wiki_sources SET state = ? WHERE id = ? AND state = ?').run([
          got,
          source.id,
          'present',
        ]);
        t.prepare(
          "UPDATE wiki_links SET state = 'done' WHERE source_id = ? AND state IN ('waiting', 'claimed')",
        ).run([source.id]);
      });
      continue;
    }
    // Before it is cut, so that nothing stands half in one part and half in the next.
    const clean = cleanSource(p, source);
    const whole = clean(got.text);
    const text = whole.slice(0, MOST_STORED).replace(/[\uD800-\uDBFF]$/, '');
    if (whole.length > text.length && readTo === 0) report.long += 1;
    noteDigest(p, source, got.text);
    all.push({
      ...{ source, readTo, text },
      title: got.title === undefined ? null : clean(got.title).slice(0, 300),
    });
    size += Math.min(text.length - readTo, MOST_PIECE);
  }
  // Something of it could not be read now: it is asked again in the next night, and not over and over in this one.
  if (all.length === 0) return isUnread ? 'stale' : 'done';

  const title = page.anchor === null ? page.title : nameShown(redactor, titleOf(p, page));
  const lines = shownLines(c.lines);
  const words = lines.reduce((n, l) => n + l.text.length + 20, 0);
  let answer: Awaited<ReturnType<typeof ask>> = 'dear';
  let read: { source: string; to?: number }[] = [];
  let sent: SentSource[] = [];
  // Nothing has gone out when a request is too dear, so the next one is made from half as much.
  for (
    let room = Math.max(LEAST_BODY, MOST_BODY - words);
    answer === 'dear' && room >= LEAST_BODY;
    room = Math.floor(room / 2)
  ) {
    const part = fitting(all, room);
    sent = store().readTx((r) =>
      part.map(({ source, text, title: said }) => ({
        ...{ id: source.id, kind: source.kind, day: dayOf(source.at, zone).name, text, title: said },
        by: writerOf(p, r, page.space, source),
      })),
    );
    read = part.map(({ source, to }) => ({ source: source.id, ...(to === undefined ? {} : { to }) }));
    c.asked = part.map(({ source }) => source.id);
    const labels = part.reduce((l, { source }) => unionLabels(l, source.labels), c.labels);
    answer = await ask(p, c, { ...bodyText(page, title, lines, sent), labels }, signal);
  }
  if (typeof answer !== 'object' || 'held' in answer) return answer;
  const { names } = bodyText(page, title, lines, sent);
  const draft = draftIn(JSON.stringify(withIds(answer.said, names)));
  if (draft === null) return 'failed';
  const texts = sentOf(new Map(sent.map((s) => [s.id, `${s.title ?? ''}\n${s.text}\n${s.day}`])));
  const fit = judged(redactor, page.kind, draft, lines, texts);
  if (fit === null) {
    report.refused += draft.add.length + draft.drop.length;
    return 'failed';
  }
  const change = { space: page.space, pageId: page.id, baseRev: page.rev, add: fit.add, read };
  const outcome = store().tx((t) =>
    isStill(t) ? publish(t, change, { newId: p.newId, now: clock.now() }) : 'stale',
  );
  if (outcome === 'stale') return 'stale';
  report.written += fit.add.length;
  report.refused += fit.refused;
  return 'done';
}

/** All that holds now, and the newest of what is history. */
function shownLines(lines: readonly Line[]): Line[] {
  const past = lines.filter((l) => l.section === HISTORY && !l.byOwner);
  const old = new Set(past.slice(0, Math.max(0, past.length - MOST_HISTORY)));
  return lines.filter((l) => !old.has(l));
}

/** Null: it cannot be read now, and waits. */
async function wholeOf(
  p: NightParts,
  c: Claim,
  source: Source,
  signal: AbortSignal,
): Promise<SourceText | null> {
  if (source.account === null) return p.own(source);
  const feed = p.feeds().find((f) => f.kind === source.kind);
  const row = p.store().readTx((r) => (source.account === null ? null : findRow(r, source.account)));
  const under = c.began.accounts.find((a) => a.id === source.account);
  if (feed === undefined || row === null || under === undefined) return null;
  // It was read under another person, and is nobody's to ask for now.
  if (row.space !== c.page.space) return 'gone';
  return feed.read(row, source, { signal, signIn: under.signIn });
}
function noteDigest(p: NightParts, source: Source, text: string): void {
  if (source.textDigest !== null) return;
  p.store().tx((t) => {
    t.prepare('UPDATE wiki_sources SET text_digest = ? WHERE id = ? AND text_digest IS NULL').run([
      digester(t)(text),
      source.id,
    ]);
  });
}
const titleOf = (p: Pick<NightParts, 'store' | 'people'>, page: Page): string =>
  page.anchor === null
    ? page.title
    : p
        .store()
        .readTx((r) => p.people().get(r, { space: page.space }, page.anchor ?? '')?.name ?? page.title);
/** Whose words a source is. Null: the owner's. */
export function writerOf(
  p: { people: () => Pick<People, 'get'>; redactor: () => Redactor },
  r: Reader,
  space: string,
  s: Source,
): string | null {
  if (s.byOwner) return null;
  if (s.kind === 'event') return 'the calendar';
  if (s.kind === 'found') return `the bot ${s.by ?? ''}`.trim();
  const name = s.by === null ? undefined : p.people().get(r, { space }, s.by)?.name;
  return name === undefined ? 'somebody else' : nameShown(p.redactor(), name);
}

/** What the gate had against the last request. Null: nothing. */
function whyNot({ why }: Pick<NightGate, 'why'>): 'over' | 'dear' | { held: string } | null {
  if (why === null) return null;
  if (why.is !== 'budget') return why.is === 'spent' ? 'over' : 'dear';
  const limit = (LIMIT_WORDS as Readonly<Record<string, string>>)[why.limit ?? ''];
  return { held: `${limit ?? 'A spending limit'} is reached, so the rest waits` };
}

/** One request without tools. It counts under the limits of the unattended work of this space. */
async function ask(
  p: NightParts,
  c: Claim,
  { body, labels }: { body: string; labels: Labels },
  signal: AbortSignal,
): Promise<{ said: JsonObject } | Exclude<Outcome, 'done'>> {
  const { space } = c.page;
  const run = p.store().readTx((r) =>
    r
      .prepare(
        `SELECT r.id, r.bot, r.thread_id FROM runs r JOIN threads h ON h.id = r.thread_id
         WHERE r.space = ? AND h.private_to IS NULL ORDER BY r.rowid DESC LIMIT 1`,
      )
      .get([space]),
  );
  // What it costs stands with a piece of work, and there has been none here yet.
  if (run === undefined) return { held: 'No bot has worked in this space yet' };
  const of = { bot: String(run['bot']), threadId: String(run['thread_id']), space };
  const policy = contextPolicy(labels, space);
  const { chain, refusal } = checked(p.allowed(), await p.chain(of), policy);
  if (refusal !== null) return { held: refusal };
  const behind = new BudgetGate(p.budget().quiet());
  behind.step = { runId: String(run['id']), stepId: `wiki:${c.page.id}` };
  const gate = new NightGate({
    ...{ store: p.store, zone: p.zone, now: () => p.clock.now(), behind },
  });
  if (!p.store().readTx((r) => stillHolds(r, c.began, c.kinds))) return 'stale';
  const system = systemText(p.store().readTx((r) => p.conventions(r, space)));
  const content = cleanFor(p.redactor(), body, [null, of.threadId]);
  const stop = new AbortController();
  const timer = p.clock.setTimer(MOST_MS, () => stop.abort());
  let said = '';
  try {
    const answer = p.client().stream(
      {
        ...{ threadId: of.threadId, chain, policy, tools: [], maxOutputTokens: MOST_OUTPUT },
        ...{ cacheTtl: 'long', attempts: gate, output: draftSchema(c.page.kind) },
        system: [{ text: system, cacheMark: true }],
        messages: [{ role: 'user', content: [{ type: 'text', text: content }] }],
      },
      AbortSignal.any([signal, stop.signal]),
    );
    for await (const e of answer) {
      if (e.type === 'text') said += e.text;
      else if (e.type === 'error') {
        const over = whyNot(gate);
        if (over !== null) return over;
        p.log().info('wiki.no_answer', { page: c.page.id, why: e.code });
        return 'failed';
      } else if (e.type === 'stop' && e.reason === 'refused') return 'failed';
    }
  } catch (e) {
    const over = whyNot(gate);
    if (over !== null) return over;
    if (signal.aborted) return 'stale';
    if (stop.signal.aborted) return 'failed';
    throw e;
  } finally {
    timer.cancel();
  }
  const from = said.indexOf('{');
  if (from < 0) return 'failed';
  try {
    return { said: JSON.parse(said.slice(from, said.lastIndexOf('}') + 1)) as JsonObject };
  } catch {
    return 'failed';
  }
}
