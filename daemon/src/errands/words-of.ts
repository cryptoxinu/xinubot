import type { JsonObject } from '@xinu/proto';
import type { MoneyLines } from '../browser/classify.ts';
import { costOf } from '../browser/cost-words.ts';
import type { Reader } from '../engine/rows.ts';
import { sourcesIn } from './flow.ts';
import type { ErrandParts } from './parts.ts';
import { fieldsOf, sheetOf } from './sheet.ts';
import { questionOf } from './sources.ts';
import { earlierOf } from './earlier.ts';
import { releasesOf, shownRelease } from './store.ts';
import { TALK_READ } from './talk.ts';
import type { Errand, PageMap } from './types.ts';
import { type FieldNow, undecided } from './verify.ts';

/** The page for the model: what it asks for and what its controls do, and no value of the owner's. */
export function shownMap(map: PageMap, now: readonly FieldNow[] = []): JsonObject {
  const states = new Map(now.map((x) => [x.field, x.now]));
  const { page, pagesKnown, snapshotId, receives, puzzle, obligation, wants, skippedHidden } = map;
  return {
    ...{ page, snapshotId, receives, puzzle, obligation, skippedHidden },
    ...(pagesKnown === undefined ? {} : { pagesKnown }),
    ...(wants === undefined ? {} : { wants }),
    // `pressed`: the one that stands on the sheet, or will. No other one of the page is ever pressed.
    controls: map.controls.map(({ ref, label, class: is, why, id }) => ({
      ...{ ref, label, class: is, why },
      ...(id === map.button?.id ? { pressed: true } : {}),
    })),
    errors: map.errors,
    fields: map.fields.map((f) => ({
      ...{ id: f.id, ref: f.ref, label: f.label, kind: f.kind, required: f.required },
      ...(f.help === undefined ? {} : { help: f.help }),
      ...(f.options === undefined ? {} : { options: f.options.slice(0, 60) }),
      ...(f.maxChars === undefined ? {} : { maxChars: f.maxChars }),
      ...(f.maxBytes === undefined ? {} : { maxBytes: f.maxBytes }),
      ...(f.consent === undefined ? {} : { consent: f.consent }),
      ...(f.refused === undefined ? {} : { closed: f.refused }),
      ...(states.has(f.id) ? { now: states.get(f.id) ?? '' } : {}),
    })),
  };
}

/** What is open on the sheet, and which approved answers may fit. Of those only their names, never what they say. */
export function shownPlan(p: ErrandParts, r: Reader, e: Errand): JsonObject {
  const parts = sourcesIn(p, r, e);
  const answers = p.answers();
  const { record, gaps, isReady } = sheetOf(parts, e, e.rev);
  const fields = new Map(fieldsOf(e.plan).map((x) => [x.field.id, x.field]));
  const open = undecided(e.plan).map(({ page, buttons }) => ({
    page,
    buttons: buttons.map(({ id, label, class: is, to = '' }) => ({ id, label, class: is, to })),
  }));
  return {
    ...{ rev: e.rev, state: e.state, isReady },
    // For these pages one button is to be named before `ask`.
    ...(open.length === 0 ? {} : { undecided: open }),
    planned: record.lines.map((l) => ({ field: l.field, label: l.label, from: l.source.kind })),
    held: record.lines.filter((l) => l.held).map((l) => l.field),
    gaps: gaps.map((g) => {
      const f = fields.get(g.field);
      const hits = f === undefined ? [] : answers.find(r, e.space, questionOf(f)).slice(0, 4);
      return {
        ...{ field: g.field, page: g.page, label: g.label, kind: g.kind, required: g.required },
        ...(g.why === undefined ? {} : { why: g.why }),
        ...(g.draft === undefined ? {} : { hasDraft: true }),
        answers: hits.map((h) => ({ record: h.ref.recordId, topic: h.topic, variant: h.variant })),
      };
    }),
  };
}

/** What was said in a chat, the last of it. */
export const shownTalk = (e: Errand): JsonObject[] =>
  (e.plan.chat?.log ?? []).slice(-TALK_READ).map(({ by, text }) => ({ by, text }));

export function shownErrand(p: ErrandParts, r: Reader, e: Errand): JsonObject {
  return {
    ...{ errandId: e.id, state: e.state, step: e.step, site: e.origin, purpose: e.purpose },
    releases: releasesOf(r, e.id).map((x) => ({ ...shownRelease(x) })),
    ...(e.outcome === undefined ? {} : { said: e.outcome.said }),
    ...(e.reference === undefined ? {} : { reference: e.reference }),
    ...(e.resolved === undefined ? {} : { ownerSays: e.resolved }),
    ...(e.plan.chat === undefined ? {} : { talk: shownTalk(e) }),
    earlier: earlierOf(r, e, p.clock.now()).map((x) => ({ ...x })),
  };
}

const quoted = (s: string): string => `“${s.replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, '\n    ')}”`;
/** What the owner allows of one release: where it goes, and each line in it. */
export function payloadOf(
  e: Errand,
  o: {
    does: string;
    lines: readonly { label: string; value: string; source: { kind: string; name?: string } }[];
    /** Of a press that orders: what the page says of money at this moment. */
    costs?: MoneyLines;
  },
): Uint8Array {
  const { record } = e;
  const elsewhere = (record?.receives ?? []).filter((x) => x !== e.origin);
  const more = [
    ...(elsewhere.length === 0 ? [] : [`It also reaches: ${elsewhere.join(', ')}`]),
    ...(o.costs === undefined
      ? (record?.money?.said ?? []).map((l) => `The page says of money: ${quoted(l)}`)
      : costOf(o.costs)),
    ...(record?.consents ?? []).map((c) => `You agree to: ${quoted(c.label)}`),
  ];
  const lines = o.lines.map((l) => {
    const shown = l.source.kind === 'file' ? `the file ${quoted(l.source.name ?? '')}` : quoted(l.value);
    return `${quoted(l.label)}: ${shown}`;
  });
  return new TextEncoder().encode(
    [`${o.does} on ${e.origin}`, `For: ${quoted(e.purpose)}`, `Page: ${e.address}`, ...more, ...lines].join(
      '\n',
    ),
  );
}
