import type { JsonObject, Labels } from '@xinu/proto';
import { dayOf } from '../engine/zone.ts';
import type { Budget } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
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
import { type SentSource, bodyText, systemText, withIds } from './prompt.ts';
import { publish } from './publish.ts';
import { digester, labelsOfPage, linesOf, pageOf, sourceOf } from './rows.ts';
import { type ScanParts, type ScanReport, scan } from './scan.ts';
import type { Line, Page, Reader, Source, WikiKind } from './types.ts';

/** Rule 10, in characters: at most 8,000 tokens in, of which a text in English has about one for every four. */
const MOST_BODY = 24_000;
const MOST_TEXT = 4_000;
/** Of a source of the owner's own that is worked in by parts (rule 31). */
export const MOST_PIECE = 12_000;
const MOST_OUTPUT = 1_500;
const MOST_CLAIMED = 20;
const MOST_MS = 90_000;
const MOST_FAILURES = 3;

/** What was read of a source for one call. `to`: how far, when there is more of it. */
export type Piece = { text: string; title?: string; to?: number } | 'gone' | 'refused';
export interface NightParts extends ScanParts {
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Budget;
  chain: (of: { bot: string; threadId: string; space: string }) => Promise<ModelRef[]>;
  conventions: (r: Reader, space: string) => string;
  newId: (p: 'wkp' | 'wks' | 'wkl') => string;
  /** The text of a source that no feed has: what the owner added or said, and what a bot found. */
  own: (s: Source, readTo: number) => Piece;
}
export interface NightReport extends ScanReport {
  written: number;
  refused: number;
  /** Why nothing more was written, in words for the owner. */
  held?: string;
}
type Outcome = 'done' | 'failed' | 'stale' | 'over' | { held: string };

interface Claim {
  page: Page;
  sources: { source: Source; readTo: number }[];
  lines: Line[];
  labels: Labels;
  began: Began;
  /** Of everything that was ever worked into this page: with one of them switched off it is not written (rule 26). */
  kinds: WikiKind[];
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
    reports.set(space, { ...(await scan(p, space, signal)), written: 0, refused: 0 });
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
    });
    if (outcome === 'over') {
      report.held = 'The rest waits for the next night: this one has had its share';
      break;
    }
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
  };
}
/** What is still claimed waits again. A call that went wrong counts against each of them. */
function settle(t: Tx, c: Claim, isFailed: boolean): void {
  t.prepare(
    `UPDATE wiki_links SET failures = failures + ?1,
       state = iif(failures + ?1 >= ${MOST_FAILURES}, 'failed', 'waiting') WHERE page_id = ?2 AND state = 'claimed'`,
  ).run([isFailed ? 1 : 0, c.page.id]);
}

/** Reads what was claimed, asks one model once, and writes what passes. */
async function write(p: NightParts, c: Claim, report: NightReport, signal: AbortSignal): Promise<Outcome> {
  const { store, clock } = p;
  const { page } = c;
  const isStill = (r: Reader): boolean => stillHolds(r, c.began, c.kinds);
  const zone = store().readTx(p.zone);
  const redactor = p.redactor();
  const clean = (text: string): string => redactor.redact(text, 'provider', { thread: null }).text;
  const sent: SentSource[] = [];
  const read: { source: string; to?: number }[] = [];
  let labels = c.labels;
  let isUnread = false;
  let size = c.lines.reduce((n, l) => n + l.text.length + 20, 0);
  for (const { source, readTo } of c.sources) {
    if (signal.aborted || !store().readTx(isStill)) return 'stale';
    const piece = await readPiece(p, c, source, readTo, signal);
    if (piece === null) {
      isUnread = true;
      continue;
    }
    if (piece === 'gone' || piece === 'refused') {
      store().tx((t) => {
        t.prepare('UPDATE wiki_sources SET state = ? WHERE id = ? AND state = ?').run([
          piece,
          source.id,
          'present',
        ]);
        t.prepare(
          "UPDATE wiki_links SET state = 'done' WHERE source_id = ? AND state IN ('waiting', 'claimed')",
        ).run([source.id]);
      });
      continue;
    }
    const text = clean(piece.text.slice(0, source.kind === 'added' ? MOST_PIECE : MOST_TEXT));
    if (size + text.length > MOST_BODY && sent.length > 0) break;
    size += text.length;
    noteDigest(p, source, piece.text);
    sent.push({
      ...{ id: source.id, kind: source.kind, day: dayOf(source.at, zone).name, text },
      by: store().readTx((r) => writerOf(p, r, page.space, source)),
      title: piece.title === undefined ? null : clean(piece.title).slice(0, 300),
    });
    read.push({ source: source.id, ...(piece.to === undefined ? {} : { to: piece.to }) });
    labels = unionLabels(labels, source.labels);
  }
  // Something of it could not be read now: it is asked again in the next night, and not over and over in this one.
  if (sent.length === 0) return isUnread ? 'stale' : 'done';

  const title = nameShown(redactor, titleOf(p, page));
  const { body, names } = bodyText(page, title, c.lines, sent);
  const answer = await ask(p, c, { body, labels }, signal);
  if (typeof answer !== 'object' || 'held' in answer) return answer;
  const draft = draftIn(JSON.stringify(withIds(answer.said, names)));
  if (draft === null) return 'failed';
  const texts = sentOf(new Map(sent.map((s) => [s.id, `${s.title ?? ''}\n${s.text}\n${s.day}`])));
  const fit = judged(redactor, page.kind, draft, c.lines, texts);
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

/** Null: it cannot be read now, and waits. */
async function readPiece(
  p: NightParts,
  c: Claim,
  source: Source,
  readTo: number,
  signal: AbortSignal,
): Promise<Piece | null> {
  if (source.account === null) return p.own(source, readTo);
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
  const content = p.redactor().redact(body, 'provider', { thread: null }).text;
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
        if (gate.isOver) return 'over';
        p.log().info('wiki.no_answer', { page: c.page.id, why: e.code });
        return 'failed';
      } else if (e.type === 'stop' && e.reason === 'refused') return 'failed';
    }
  } catch (e) {
    if (gate.isOver || (e instanceof XinuError && e.code === 'out_of_budget')) return 'over';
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
