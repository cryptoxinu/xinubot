import type { Json, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { compare, parse } from '../documents/decimal.ts';
import type { Reader } from '../engine/rows.ts';
import type { BlobStore, Row } from '../store/index.ts';
import { threadOfRun } from '../store/talks.ts';
import { isObject } from '../store/tx.ts';
import { isPictureFile } from '../tools/files/kinds.ts';
import type { StoredCall, StoredResult } from '../tools/stored.ts';
import { FIGURES } from '../voices/claims.ts';
import { apart, readingsOf, whyNotSaid } from './amounts.ts';
import { metricMail, requireMailFigure } from './metric-mail.ts';
import { isReceipts, receiptAccount, receiptSentAt } from './receipts.ts';
import { correctsEarlier } from './same-purchase.ts';
import { type Order, askedBy } from './said.ts';
import { refuse } from './schema.ts';
import { givesDay } from './source-days.ts';
import { partOf } from './source-parts.ts';
import { type Collection, type Evidence, type FieldDef, type Values, isEmpty, textOf } from './types.ts';
import { digitsOf, folded } from './values.ts';

/** Which tool gave it says what kind of place it was. What nobody named is a text. */
const KINDS: readonly [RegExp, Evidence['kind']][] = [
  [/^mail$/, 'mail'],
  [/^calendar$/, 'event'],
  [/^slack$/, 'slack'],
  [/^(?:web_search|web_fetch|browser|feeds)$/, 'web'],
  [/^(?:files|sheet|doc)$/, 'file'],
  [/^look$/, 'picture'],
  [/^(?:mcp:|contacts$|reminders$|notes$)/, 'connection'],
];
/**
 * What a bot wrote itself, or has read out of a tracker, is no place that a value is from. `web_check` repeats the claim
 * that it could not prove, and `schedule` the words of an automation.
 */
const NO_SOURCE = new Set([
  ...['tracker', 'tool_search', 'send_card', 'draft_message', 'files_write', 'skill'],
  ...['web_check', 'schedule'],
]);

interface Source {
  kind: Evidence['kind'];
  account?: string;
  /** Of a mail with a receipt. */
  sentAt?: number;
  /** The file that was read. */
  file?: { key: string; name: string };
  text: string;
  /** Of that text what belongs to the thing that the reference names. */
  part: string;
  at: number;
}
/** The result of this run in which a reference stands, the newest first. */
function resultWith(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  runId: string,
  ref: string,
  figure: boolean,
  receipt?: { digest?: string },
): Source | null {
  for (const { tool, result, at } of resultsOf(r, blobs, runId)) {
    if (figure && tool === 'mail') {
      const mail = metricMail(result, ref);
      if (mail !== null) return { kind: 'mail', ...mail, part: mail.text };
      continue;
    }
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    if (!text.includes(ref)) continue;
    if (receipt?.digest !== undefined && (tool !== 'mail' || sha256Hex(text) !== receipt.digest)) continue;
    let account: string | undefined;
    let sentAt: number | undefined;
    const whole = result.full === undefined ? null : blobs.readNow(result.full);
    const full = whole === null ? null : new TextDecoder().decode(whole);
    if (tool === 'mail' && receipt !== undefined) {
      const first = result.content[0];
      if (first?.type !== 'text') continue;
      // A shortened result joins all blocks. Its saved whole starts with one line of JSON facts.
      const facts = full === null ? first.text : (full.split('\n', 1)[0] ?? '');
      const matched = receiptAccount(facts, ref, receipt.digest !== undefined);
      if (matched === null) continue;
      account = matched;
      sentAt = receiptSentAt(facts, ref);
    }
    const file = figure && FILES.has(tool) ? fileIn(result) : null;
    return {
      ...(file === null ? {} : { file }),
      ...(account === undefined ? {} : { account }),
      ...(sentAt === undefined ? {} : { sentAt }),
      ...{ kind: KINDS.find(([form]) => form.test(tool))?.[1] ?? 'text', text },
      part: partOf(result, full, ref),
      at,
    };
  }
  return null;
}
const FILES: ReadonlySet<string> = new Set(['doc', 'sheet', 'files']);
/** The file whose facts begin a result: online by its id, else by its path. */
function fileIn(result: Pick<StoredResult, 'content'>): { key: string; name: string } | null {
  const [first] = result.content;
  let facts: Json = null;
  try {
    facts = first?.type === 'text' ? (JSON.parse(first.text) as Json) : null;
  } catch {
    return null;
  }
  if (!isObject(facts)) return null;
  const id = textOf(facts['fileId']);
  const place = textOf(facts['path'] ?? facts['name']);
  if (place === '' && id === '') return null;
  return { key: id === '' ? place : id, name: place.split('/').at(-1) || id };
}
/** The page of a figure: the one that its source names, or the only one that was read. */
function pageOf(ref: string, part: string): number | undefined {
  const named = /\bpage\W{0,2}(\d{1,5})\b/i.exec(ref)?.[1];
  const read = new Set([...part.matchAll(/^\[page (\d{1,5})\]/gm)].map((m) => m[1]));
  const page = named ?? (read.size === 1 ? [...read][0] : undefined);
  return page === undefined ? undefined : Number(page);
}

interface Read {
  tool: string;
  result: StoredResult;
  at: number;
}
/** So many of the newest results of a talk are looked through. */
const MOST_READ = 100;
/** What this run was told that can be the place of a value, the newest first. */
const resultsOf = (r: Reader, blobs: Pick<BlobStore, 'readNow'>, runId: string): Generator<Read> =>
  readsIn(
    blobs,
    r
      .prepare(
        `SELECT tool, result_blob, ended_at FROM steps
         WHERE run_id = ? AND kind = 'tool' AND result_blob IS NOT NULL ORDER BY n DESC`,
      )
      .all([runId]),
  );
/** The same of every run of a talk. */
const resultsIn = (r: Reader, blobs: Pick<BlobStore, 'readNow'>, threadId: string): Generator<Read> =>
  readsIn(
    blobs,
    r
      .prepare(
        `SELECT s.tool, s.result_blob, s.ended_at FROM steps s JOIN runs x ON x.id = s.run_id
         WHERE x.thread_id = ? AND s.kind = 'tool' AND s.result_blob IS NOT NULL ORDER BY s.id DESC LIMIT ?`,
      )
      .all([threadId, MOST_READ]),
  );
function* readsIn(blobs: Pick<BlobStore, 'readNow'>, steps: readonly Row[]): Generator<Read> {
  for (const s of steps) {
    const bytes = blobs.readNow(String(s['result_blob']));
    if (bytes === null) continue;
    const { call, result } = JSON.parse(new TextDecoder().decode(bytes)) as StoredCall;
    // `tool_call` calls others by their names, and those stand in what was stored.
    const tool = call.name === '' ? String(s['tool']) : call.name;
    if (result === undefined || result.isError || NO_SOURCE.has(tool)) continue;
    yield { tool, result, at: Number(s['ended_at'] ?? 0) };
  }
}
/** Whether this run has read something from outside, out of which a value can be. */
function hasReadOutside(r: Reader, blobs: Pick<BlobStore, 'readNow'>, runId: string): boolean {
  for (const { result } of resultsOf(r, blobs, runId)) if (isOutside(result)) return true;
  return false;
}
const isOutside = (result: StoredResult): boolean => result.origin === 'untrusted' || result.labels.untrusted;

// A legacy row can only be attributed by the exact result that its first revision cited.
export function originalAccount(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  runId: string,
  ref: string,
  digest: string,
): string | undefined {
  return resultWith(r, blobs, runId, ref, false, { digest })?.account;
}

/** The message in which the owner gave this picture to the run, or null. */
export const givenIn = (r: Reader, runId: string, blob: string): string | null =>
  askedBy(r, runId).findLast(
    (m) =>
      m.isTheirs &&
      m.blocks.some((b) => b.type === 'attachment' && b.blob === blob && isPictureFile(b.name, b.mediaType)),
  )?.id ?? null;

const NOT_HELD = 'is a value that the source does not hold';
/** A list of what comes back, such as deposits and claims: there a refund is what it counts. */
const OF_RETURNS = /refund|credit|return|back|claim|reimburs|deposit/i;
const isWholeSum = (f: FieldDef): boolean =>
  !/sub|net|tax|vat|tip|fee|shipping/i.test(f.name) &&
  [f.name, ...(f.also ?? [])].some((n) => /total|amount|paid|sum/i.test(n));
/** Why a text does not say this value, or null. Only what can be compared is: a day that it does not give is marked. */
function whyNot(text: string, c: Collection, f: FieldDef, v: Json): string | null {
  switch (f.type) {
    case 'number':
      return numbersIn(text).some((n) => sameNumber(n, textOf(v))) ? null : NOT_HELD;
    case 'money': {
      const amount = v as { minor: number; currency: string };
      return whyNotSaid(text, amount, digitsOf(amount.currency), {
        isTotal: isWholeSum(f),
        countsReturns: !isReceipts(c) && OF_RETURNS.test(`${c.slug} ${f.name}`),
      });
    }
    case 'url':
      return text.includes(textOf(v).replace(/\/$/, '')) ? null : NOT_HELD;
    case 'text':
    case 'select':
    case 'date':
    case 'datetime':
    case 'person':
      return null;
  }
}
/** Whether the owner's words hold this value. */
export const standsIn = (words: string, c: Collection, f: FieldDef, v: Json): boolean =>
  whyNot(words, c, f, v) === null;
/** Whether a text gives this value of whatever kind, as far as code can tell. */
function gives(text: string, c: Collection, f: FieldDef, v: Json): boolean {
  if (['number', 'money', 'url'].includes(f.type)) return standsIn(text, c, f, v);
  const day = dayIn(f, v);
  return day === null ? folded(text).includes(folded(textOf(v))) : givesDay(text, day);
}
/**
 * The fields whose values do not stand in the words of the owner. `outside`: those of them that something from outside gives
 * which this talk has read. The owner may never have seen them, whatever they told the bot to do.
 */
export function unsaidIn(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  w: { threadId: string; words: string; collection: Collection; values: Values },
): { unsaid: string[]; outside: string[] } {
  const unsaid = w.collection.schema.fields.flatMap((f) => {
    const v = w.values[f.name];
    return isEmpty(v) || f.type === 'person' || gives(w.words, w.collection, f, v) ? [] : [{ f, v }];
  });
  const outside = new Set<string>();
  if (unsaid.length > 0)
    for (const { result } of resultsIn(r, blobs, w.threadId)) {
      if (!isOutside(result)) continue;
      const whole = result.full === undefined ? null : blobs.readNow(result.full);
      const text =
        whole === null
          ? result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
          : new TextDecoder().decode(whole);
      // An option is chosen by the bot, whatever word a text has.
      for (const { f, v } of unsaid)
        if (f.type !== 'select' && gives(text, w.collection, f, v)) outside.add(f.name);
    }
  return { unsaid: unsaid.map(({ f }) => f.name), outside: [...outside] };
}
const dayIn = (f: FieldDef, v: Json): string | null =>
  f.type === 'date'
    ? textOf(v)
    : f.type === 'datetime'
      ? textOf((v as { local?: Json }).local).slice(0, 10)
      : null;
const sameNumber = (a: string, b: string): boolean => {
  const [x, y] = [parse(a), parse(b)];
  return x !== null && y !== null && compare(x, y) === 0;
};
/** Every number in a text, in each way that it can be read. */
export const numbersIn = (text: string): string[] =>
  [...text.matchAll(/[-−]?\d[\d.,'’\u00a0\u202f ]*\d|\d/gu)].flatMap(([m]) =>
    [...new Set([m, ...apart(m).map((x) => x.text)])].flatMap((x) => readingsOf(x)),
  );

/** A path of a workspace says which file it is only within its talk. */
function placeOf(
  r: Reader,
  runId: string,
  { key, name }: { key: string; name: string },
  page: number | undefined,
): NonNullable<Evidence['document']> {
  const isKnown = key.startsWith('/') || !(key === name || key.includes('/'));
  const own = isKnown ? key : `${threadOfRun(r, runId) ?? runId}:${key}`;
  return { key: own, name, ...(page === undefined ? {} : { page }) };
}

const ALL_SAID = { unsaid: [], why: {}, guessed: [] };
/** Where the values of one write are from, and whose word they are. */
export interface Found {
  origin: Origin;
  evidence: Evidence[];
  /** Values that the named place does not hold. They are not written. */
  unsaid: string[];
  /** Of each of those why, where a place was named. */
  why: Record<string, string>;
  /** Days that the named place does not give. They are written and marked. */
  guessed: string[];
}

/**
 * The evidence of what a bot writes (rule 10). With `source` it is the result of this run in which that reference stands,
 * or a picture that the owner gave with what the run answers. `photo`: all that was read in that one, else null.
 * Without one it is the message of the owner that the run answers. In a talk that has read something from outside nobody
 * can tell whose value it is, so a protected one then needs a source, or to stand in the words of the owner. A number of
 * a run that has read something from outside needs one of the two in every field: else nobody could look it up.
 */
export function evidenceFor(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  w: {
    collection: Collection;
    values: Values;
    source: string | undefined;
    photo?: string | null;
    /** The owner told the bot to write this. */
    order?: Order | null;
    runId: string;
    labels: Labels;
    now: number;
  },
): Found {
  const { collection, values, source, photo = null, order = null, runId, labels, now } = w;
  const origin: Origin = labels.untrusted ? 'untrusted' : 'agent';
  const fields = Object.entries(values).flatMap(([name, v]) => {
    const f = collection.schema.fields.find((x) => x.name === name);
    return f === undefined || isEmpty(v) ? [] : [{ f, v }];
  });
  const protectedOnes = (of: Evidence, holds: (f: FieldDef, v: Json) => boolean): Evidence[] =>
    Object.entries(values).flatMap(([name, v]) => {
      const f = collection.schema.fields.find((x) => x.name === name);
      if (f === undefined || !collection.schema.protected.includes(name)) return [];
      return isEmpty(v) || holds(f, v) ? [{ ...of, field: name }] : [];
    });
  if (source !== undefined) {
    const message = photo === null ? null : givenIn(r, runId, source);
    const found: Source | null =
      message !== null && photo !== null
        ? { kind: 'picture', text: photo, part: photo, at: now }
        : resultWith(
            r,
            blobs,
            runId,
            source,
            collection.slug === FIGURES,
            isReceipts(collection) ? {} : undefined,
          );
    if (found === null)
      return refuse('source', 'is a reference that a result of this run gave, such as the id of a mail');
    if (collection.slug === FIGURES && found.kind === 'mail') {
      requireMailFigure(found.text, source, values);
      const of: Evidence = {
        kind: 'mail',
        ref: source,
        digest: sha256Hex(found.text),
        observedAt: Math.min(now, found.at),
      };
      return { origin: 'untrusted', evidence: [of, ...protectedOnes(of, () => true)], ...ALL_SAID };
    }
    const of: Evidence = {
      ...{ kind: found.kind, ref: source, digest: sha256Hex(found.text) },
      ...(found.account === undefined ? {} : { account: found.account }),
      ...(found.sentAt === undefined ? {} : { sentAt: found.sentAt }),
      ...(isReceipts(collection) && correctsEarlier(found.part) ? { corrects: true as const } : {}),
      ...(found.file === undefined
        ? {}
        : { document: placeOf(r, runId, found.file, pageOf(source, found.part)) }),
      observedAt: found.at === 0 ? now : found.at,
    };
    const why = Object.fromEntries(
      fields.flatMap(({ f, v }) => {
        const reason = whyNot(found.part, collection, f, v);
        return reason === null ? [] : [[f.name, reason]];
      }),
    );
    const guessed = fields.flatMap(({ f, v }) => {
      const day = dayIn(f, v);
      return day === null || givesDay(found.part, day) ? [] : [f.name];
    });
    const guesses: Evidence[] = guessed.map((field) => ({
      ...{ kind: 'text', ref: runId, digest: '', observedAt: now, field, isGuess: true },
    }));
    // What was read in a picture goes with the message that brought it.
    const brought: Evidence[] =
      message === null ? [] : [{ kind: 'owner', ref: message, digest: '', observedAt: now }];
    return {
      // What a model or this Mac has read in a picture is nobody's word, so a protected value waits for the owner.
      origin: message === null ? origin : 'untrusted',
      evidence: [
        ...[of, ...brought, ...protectedOnes(of, () => true).filter((e) => !guessed.includes(e.field ?? ''))],
        ...guesses,
      ],
      ...{ unsaid: Object.keys(why), why, guessed },
    };
  }
  const asked = askedBy(r, runId).filter((m) => m.isTheirs);
  const last = asked.at(-1);
  const words = asked.map((m) => m.words).join('\n');
  const says = (f: FieldDef, v: Json): boolean => whyNot(words, collection, f, v) === null;
  const strange = labels.untrusted
    ? fields.filter(({ f, v }) => (f.type === 'number' || f.type === 'money') && !says(f, v))
    : [];
  const unsaid = strange.length > 0 && hasReadOutside(r, blobs, runId) ? strange.map(({ f }) => f.name) : [];
  const ofRun: Evidence = { kind: 'text', ref: runId, digest: '', observedAt: now };
  if (last === undefined) return { origin, evidence: [ofRun], ...ALL_SAID, unsaid };
  const of: Evidence = { kind: 'owner', ref: last.id, digest: sha256Hex(last.words), observedAt: now };
  const isTheirWord = (f: FieldDef, v: Json): boolean =>
    // What a field is to hold they say in their own way. A number has to stand there.
    order !== null && !['number', 'money', 'url'].includes(f.type)
      ? true
      : f.type === 'text' || f.type === 'select'
        ? folded(words).includes(folded(textOf(v)))
        : f.type === 'number' || f.type === 'money' || f.type === 'url'
          ? says(f, v)
          : false;
  // It came up earlier in the talk, so it is not said to be the word of the owner.
  const notTheirs = strange.flatMap(({ f }) =>
    collection.schema.protected.includes(f.name) ? [] : [{ ...ofRun, field: f.name }],
  );
  return {
    origin,
    evidence: [of, ...protectedOnes(of, labels.untrusted ? isTheirWord : () => true), ...notTheirs],
    ...ALL_SAID,
    unsaid,
  };
}
