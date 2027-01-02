import type {
  ErrandButton,
  ErrandChange,
  ErrandConsent,
  ErrandGap,
  ErrandLine,
  ErrandRecord,
  Json,
} from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { MoneyLines } from '../browser/classify.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { namesOn } from './along.ts';
import { digestOfWords } from './app-key.ts';
import { isEmptyValue } from './canonical.ts';
import { proposedLine } from './meaning.ts';
import { type SourceParts, type Value, digestOfValue, questionOf, shownOf, valueOf } from './sources.ts';
import { buttonOn, keptOn } from './verify.ts';
import { CHAT_PAGE } from './talk.ts';
import type { Errand, KeptField, KeptPage, Plan, PlanLine } from './types.ts';
import { MOST_FIELDS, MOST_NAMES, MOST_PAGES, MOST_RECIPIENTS, MOST_TARGETS } from './types.ts';
import { isNoChoice } from './words.ts';

/** Of a form whose end nobody has seen: it goes on for at most so many pages. */
const UNSEEN_PAGES = 10;
const MOST_CONSENTS = 50;

export const digestOfRecord = (r: ErrandRecord): string => sha256Hex(canonicalJson(r as unknown as Json));

export interface Sheet {
  record: ErrandRecord;
  gaps: ErrandGap[];
  /** For each line how the page wants it, so that the owner can change it as they would have answered it. */
  editors: ErrandGap[];
  /** What is typed, by the field. Of a file its digest. */
  values: Map<string, string>;
  /** Nothing that the page wants is open, so the owner can sign it. */
  isReady: boolean;
}

/** What a page brings with it: its own answer to a field, a box that is cleared, terms that the owner agrees to. */
function ownOfPage(p: SourceParts, f: KeptField): PlanLine | null {
  if (f.refused !== undefined) return null;
  if (f.isNew === true) return { field: f.id, source: { kind: 'new_password', field: f.id } };
  if (f.consent === 'terms') return { field: f.id, source: { kind: 'terms', field: f.id } };
  // What the page has ticked and does not need is cleared, whatever its words are (rule 10).
  if (f.kind === 'check' && !f.required)
    return f.value === 'true' ? { field: f.id, source: { kind: 'blank', field: f.id } } : null;
  if (isEmptyValue(f.kind, f.value) || f.kind === 'password' || f.kind === 'code') return null;
  // "Please choose" is no choice.
  if (f.options !== undefined && isNoChoice(shownOf(f, f.value))) return null;
  const digest = digestOfWords(p.key(), f.value);
  return { field: f.id, source: { kind: 'default', field: f.id, digest } };
}

/** Every question at its first place, as the page asked it last: it can have come to want it, or to offer something else. */
export function fieldsOf(p: Pick<Plan, 'pages'>): { page: number; field: KeptField }[] {
  const all = new Map<string, { page: number; field: KeptField }>();
  for (const { page, fields } of p.pages) for (const field of fields) all.set(field.id, { page, field });
  return [...all.values()];
}

/** Every line for these pages: what was planned, else an approved answer that is sure to be meant, else what the page has. */
export function linesFor(p: SourceParts, plan: Pick<Plan, 'pages' | 'lines'>): PlanLine[] {
  const given = new Map(plan.lines.map((l) => [l.field, l]));
  return fieldsOf(plan).flatMap(({ field: f }) => {
    const line = given.get(f.id) ?? proposedLine(p, f) ?? ownOfPage(p, f);
    return line === null ? [] : [line];
  });
}

const cut = (s: string, n: number): string => s.slice(0, n);
function gapOf(p: SourceParts, o: { page: number; f: KeptField; line?: PlanLine; why?: string }): ErrandGap {
  const { f, line, why } = o;
  const isDraft = line?.source.kind === 'draft';
  // What they typed there the last time, also before they said that it may be used again.
  const last = p.answers.find(p.r, p.space, questionOf(f))[0]?.text;
  return {
    ...{ field: f.id, page: o.page, label: f.label, kind: f.kind, required: f.required },
    ...(f.help === undefined ? {} : { help: f.help }),
    ...(f.options === undefined ? {} : { options: f.options }),
    ...(f.maxChars === undefined || f.maxChars < 1 ? {} : { maxChars: f.maxChars }),
    ...(why === undefined ? {} : { why: cut(why, 300) }),
    ...(isDraft ? { draft: cut(line?.text ?? '', 20_000) } : {}),
    ...(last === undefined || last === '' || isDraft ? {} : { last: cut(last, 20_000) }),
    ...(line === undefined ? {} : { source: line.source }),
  };
}

/** The pages after this one: how many the sheet lets the form be sent on for. */
function stepsOf({ pages, isWhole, chat }: Plan): number {
  // Before a chat each page is sent on once, and the last one leads into its window.
  if (chat !== undefined) return new Set(pages.map((x) => x.page).filter((n) => n !== CHAT_PAGE)).size;
  const known = Math.max(
    pages.filter((x) => x.isPart !== true).length,
    ...pages.map((x) => x.pagesKnown ?? 0),
  );
  const isToldAll = isWhole || pages.some((x) => x.pagesKnown !== undefined);
  return Math.min(MOST_PAGES, isToldAll ? Math.max(0, known - 1) : UNSEEN_PAGES);
}

/**
 * The sheet as it is now: each line with where it comes from, what is open, and the record that the owner signs. All of it
 * is made anew from the rows, so nothing that a page or a model says can stand in it as something else. `isLaidOut`: the
 * owner has it before them, so only what was put on it then counts, and no answer that came later.
 */
export function sheetOf(p: SourceParts, e: Errand, rev: number, o: { isLaidOut?: true } = {}): Sheet {
  const { plan } = e;
  if (e.by === null) throw new Error('nobody has ordered this form yet');
  const lines: ErrandLine[] = [];
  const consents: ErrandConsent[] = [];
  const gaps: ErrandGap[] = [];
  const editors: ErrandGap[] = [];
  const values = new Map<string, string>();
  const planned = new Map((o.isLaidOut === true ? plan.lines : linesFor(p, plan)).map((l) => [l.field, l]));
  for (const { page, field: f } of fieldsOf(plan)) {
    const line = planned.get(f.id);
    if ((f.kind === 'password' && f.isNew !== true) || f.kind === 'code') continue;
    const v: Value | null = line === undefined ? null : valueOf(p, f, line);
    if (v === null || 'why' in v || line === undefined) {
      const isOpen = line !== undefined || f.required;
      if (isOpen)
        gaps.push(
          gapOf(p, {
            page,
            f,
            ...(line === undefined ? {} : { line }),
            ...(v !== null && 'why' in v ? { why: v.why } : {}),
          }),
        );
      continue;
    }
    if (line.source.kind === 'draft') gaps.push(gapOf(p, { page, f, line }));
    else if (f.isNew !== true) editors.push(gapOf(p, { page, f, line }));
    values.set(f.id, v.value);
    lines.push({
      ...{ field: f.id, page, label: cut(f.label, 2000), shown: cut(v.shown, 20_000), source: v.source },
      ...{ held: v.held, digest: digestOfValue(f.kind, v.value) },
    });
    if (f.consent === 'terms' && v.value === 'true' && consents.length < MOST_CONSENTS)
      consents.push({
        ...{ field: f.id, label: cut(f.label, 2000) },
        ...(f.link === undefined ? {} : { link: cut(f.link, 2000) }),
      });
  }
  const { pages, files, submit, again } = plan;
  const steps = stepsOf(plan);
  const buttons = buttonsOn(pages);
  const whole = pages.filter((x) => x.isPart !== true).length;
  const { said, count, digest } = moneyIn(pages);
  const scripts = [...new Set(pages.flatMap((x) => x.scripts.origins))];
  const record: ErrandRecord = {
    ...{ v: 1 as const, errandId: e.id, rev, instruction: instructionOf(e, e.by), formDigest: e.formDigest },
    receives: [...new Set(pages.flatMap((x) => x.receives))].sort(),
    scripts: {
      count: Math.max(scripts.length, ...pages.map((x) => x.scripts.count)),
      origins: scripts.slice(0, 8),
    },
    ...{ lines, consents },
    later: {
      known: plan.isWhole,
      files: files.map(({ name, sha256 }) => ({ name, sha256 })),
      pages: plan.isWhole ? 0 : Math.max(0, steps + 1 - whole),
    },
    releases: { steps, submit },
    obligation: worstOf(pages.map((x) => x.obligation)),
    puzzle: pages.some((x) => x.puzzle !== 'none'),
    carries: {
      to: targetsOn(pages),
      names: namesOn(pages),
      ...(buttons.length === 0 ? {} : { buttons }),
    },
    ...(count === 0 ? {} : { money: { said, count, digest } }),
    ...(again === undefined ? {} : { again }),
    limit: plan.limit,
  };
  // A file that cannot go there is never left out in silence, also where the page would do without one.
  const isOpen = gaps.some(
    (g) => g.draft === undefined && (g.required || (g.why !== undefined && g.source?.kind === 'file')),
  );
  return { record, gaps, editors, values, isReady: !isOpen && again?.ticked !== false };
}
const numbersOf = (pages: readonly KeptPage[]): number[] =>
  [...new Set(pages.map((x) => x.page))].sort((a, b) => a - b);
/** The one button of each page that is pressed, with its word, what it adds and where it sends the page. */
const buttonsOn = (pages: readonly KeptPage[]): ErrandButton[] =>
  numbersOf(pages).flatMap((page) => {
    const b = buttonOn(keptOn({ pages: [...pages], more: [] }, page));
    if (b === undefined) return [];
    const { label, to, sends } = b;
    return [{ page, label, ...(to === undefined ? {} : { to }), ...(sends === undefined ? {} : { sends }) }];
  });
/** Where the form is sent. Of a page whose button is another one since, only where that one sends it. */
const targetsOn = (pages: readonly KeptPage[]): string[] => {
  const all = numbersOf(pages).flatMap((page) => {
    const kept = keptOn({ pages: [...pages], more: [] }, page);
    const to = buttonOn(kept)?.to;
    return to === undefined ? kept.flatMap((x) => x.to) : [to];
  });
  return [...new Set(all)].sort();
};
/** What the pages say of money. Of a page that has changed since only what it says now. */
function moneyIn(pages: readonly KeptPage[]): MoneyLines {
  const now = [...new Map(pages.map((x) => [x.page, x.money])).values()].filter((m) => m.count > 0);
  return {
    said: now.flatMap((m) => m.said).slice(0, 10),
    count: now.reduce((n, m) => n + m.count, 0),
    digest: sha256Hex(now.map((m) => m.digest).join(' ')),
    isDue: now.some((m) => m.isDue),
  };
}
/** More than a person reads on one sheet. Null: it fits. */
export function tooMuch({ pages }: Pick<Plan, 'pages'>): string | null {
  const count = (of: (x: KeptPage) => readonly string[]): number => new Set(pages.flatMap(of)).size;
  if (count((x) => x.receives) > MOST_RECIPIENTS)
    return `the form reaches more than ${MOST_RECIPIENTS} addresses, which is more than a sheet can name`;
  if (count((x) => x.to) > MOST_TARGETS || count((x) => x.names) > MOST_NAMES)
    return 'the form sends along more than a sheet can name';
  if (count((x) => x.fields.map((f) => f.id)) > MOST_FIELDS)
    return `the form asks more than ${MOST_FIELDS} questions, which is more than a sheet holds`;
  return null;
}
const worstOf = (all: readonly ErrandRecord['obligation'][]): ErrandRecord['obligation'] =>
  all.includes('payment') ? 'payment' : all.includes('unknown') || all.length === 0 ? 'unknown' : 'none';

function instructionOf(e: Errand, by: NonNullable<Errand['by']>): ErrandRecord['instruction'] {
  return {
    ...{ errandId: e.id, site: e.origin, address: e.address, purpose: e.purpose, ...by },
    ...(e.forId === undefined ? {} : { for: e.forId }),
  };
}

const pressed = ({ page, label, to, sends }: ErrandButton): string =>
  [
    `“${insideQuotes(label)}” on page ${page}`,
    ...(to === undefined ? [] : [`to ${to}`]),
    ...(sends === undefined ? [] : [`adding ${sends}`]),
  ].join(', ');
/** What is new against the revision that the owner signed last (rule 14). */
export function changesOf(before: ErrandRecord, now: ErrandRecord): ErrandChange[] {
  const old = new Map(before.lines.map((l) => [l.field, l]));
  const lines = now.lines.flatMap((l): ErrandChange[] => {
    const was = old.get(l.field);
    old.delete(l.field);
    if (was === undefined) return [{ what: l.label, to: l.shown }];
    return was.digest === l.digest ? [] : [{ what: l.label, from: was.shown, to: l.shown }];
  });
  const gone = [...old.values()].map((l): ErrandChange => ({ what: l.label, from: l.shown, to: '' }));
  const added = (what: string, a: readonly string[], b: readonly string[]): ErrandChange[] =>
    b.filter((x) => !a.includes(x)).map((to) => ({ what, to }));
  const names = (r: ErrandRecord): string[] => r.later.files.map((f) => f.name);
  return [
    ...added('Typed into', before.receives, now.receives),
    ...added('Sent to', before.carries?.to ?? [], now.carries?.to ?? []),
    ...added(
      'Pressed',
      (before.carries?.buttons ?? []).map(pressed),
      (now.carries?.buttons ?? []).map(pressed),
    ),
    ...added('Sent along by the page', before.carries?.names ?? [], now.carries?.names ?? []),
    ...(before.money?.digest === now.money?.digest
      ? []
      : [{ what: 'What the page says of money', to: (now.money?.said ?? []).join('\n') }]),
    ...lines,
    ...gone,
    ...added('File', names(before), names(now)),
  ].slice(0, 300);
}
