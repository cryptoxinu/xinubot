import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Budget } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Store } from '../store/index.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { ResolveModels } from '../runtime/resolve-models.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import type { VoiceBook } from './book.ts';
import { type Claim, type MetricClaims, figuresFor } from './claims.ts';
import { lengthOf, pickExemplars } from './exemplars.ts';
import { habitWords } from './habits.ts';
import { languageOf, wantedLanguage } from './language.ts';
import { type Lessons, lessonsFrom } from './lessons.ts';
import { type LintInput, hasList, lint } from './lint.ts';
import { addressedAs, mirrorOf } from './mirror.ts';
import { wordsOf } from './normalise.ts';
import { MOST_OWN_LAST, type Request, firstName, prefixOf, requestOf } from './prompt.ts';
import { type Ends, repair, tidySubject } from './repair.ts';
import type { StoredStyleEvents } from './style-events.ts';
import { shapeOf } from './tasks.ts';
import type {
  DraftContext,
  Exemplar,
  Excerpt,
  Features,
  LintReport,
  Recipient,
  Resolved,
  Voice,
} from './types.ts';
import { ownerName } from './who.ts';
import { type WriterParts, type Written, write } from './writer.ts';

export interface ComposeParts extends Omit<WriterParts, 'budget'> {
  log: () => Logger;
  store: () => Store;
  budget: () => Budget;
  home: () => HomeRepo;
  book: VoiceBook;
  styles: StoredStyleEvents;
  chain: ResolveModels;
  metricClaims: () => MetricClaims | null;
}
export interface Wish {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  /** Names what it costs. */
  key: string;
  channel: string;
  recipients: readonly Recipient[];
  resolved: Resolved;
  ask: DraftContext['ask'];
  /** Null for a first message. */
  excerpt: Excerpt | null;
  /** The owner's own last messages to these people, the newest first. */
  ownLast: readonly string[];
  /** Of all that goes into the request. */
  labels: Labels;
  /** Nobody waits for it: it counts as work behind an answer. */
  quiet?: true;
}
export interface Composed {
  text: string;
  subject?: string;
  missing: string[];
  figures: Claim[];
  language: string;
  hasList: boolean;
  lint: LintReport;
  voice: Voice;
  exemplars: string[];
  model: string;
  /** What the owner has changed before showed here. */
  learnt: 'these' | 'others' | null;
}
/** No model wrote it, and this is why. */
export class NotWritten extends XinuError {}

const LEAST_WORDS = 6;
const WORDS_A_POINT = 12;
const mean = (n: readonly number[]): number => n.reduce((a, b) => a + b, 0) / Math.max(1, n.length);

/** Writes one message in the owner's voice: what the model says, put right and checked by code, and at most one revision. */
export async function compose(p: ComposeParts, q: Wish, signal: AbortSignal): Promise<Composed> {
  const { ask, excerpt, recipients } = q;
  const { set, zone, owner } = p.store().readTx((r) => ({
    ...{ set: p.book.voices(r), zone: ownerZone(r) },
    owner: ownerName(r, p.home().view(r)?.read('owner/PROFILE.md') ?? null),
  }));
  const voice = set.voices.get(q.resolved.voice);
  if (voice === undefined) throw new XinuError('not_found', `there is no voice "${q.resolved.voice}"`);
  const lessons = lessonsFrom(
    await p.styles.corrections(q.space, voice.slug),
    recipients.map((r) => r.handle),
  );

  const shape = shapeOf(q.channel);
  const task = excerpt === null ? shape.first : shape.reply;
  const theirs = excerpt === null ? null : excerpt.newest.own ? excerpt.text : excerpt.newest.text;
  const language =
    wantedLanguage(ask.brief) ??
    [theirs, ...q.ownLast].reduce<string | null>((l, t) => l ?? (t === null ? null : languageOf(t)), null) ??
    'en';
  const isKnown = hasList(set.antislop, language);
  const ownLast = q.ownLast.filter((t) => (languageOf(t) ?? language) === language);
  const isFirst = shape.opens ? excerpt === null : q.ownLast.length === 0 && excerpt?.newest.own !== true;
  // No form of a card fits a language that nobody has written it for.
  const opensThread = isFirst && isKnown;
  const audience = q.resolved.each.find((e) => e.voice === voice.slug)?.audience ?? null;
  const exemplars = pickExemplars(voice, task, audience, language);
  const mirror = isFirst ? null : lessons.mirror(mirrorOf(ownLast));
  const taught: Voice = { ...voice, features: lessons.features(voice.features) };

  const usual =
    !isFirst && ownLast.length > 0
      ? mean(ownLast.map((t) => Math.min(MOST_OWN_LAST, wordsOf(t).length)))
      : (lengthOf(exemplars, task) ?? shape.words);
  const length = Math.max(WORDS_A_POINT * ask.points.length, LEAST_WORDS, Math.round(usual * lessons.length));
  const [one, ...more] = recipients.filter((r) => r.kind === 'to');
  const first = more.length > 0 ? null : (addressedAs(ownLast) ?? firstName(one?.name));
  const ends: Ends | null = opensThread
    ? { features: taught.features, first, owner, apart: shape.apart }
    : null;
  const figures = figuresFor(p.metricClaims(), q.space, [ask.brief, ...ask.points, excerpt?.text ?? '']);
  const withSubject = shape.subject && excerpt === null && ask.subject === undefined;
  const subject = excerpt === null ? ask.subject : excerpt.subject;

  const request = requestOf({
    ...{ now: nowIn(p.clock.now(), zone), channel: q.channel, task, to: recipients, language, length },
    subject: withSubject ? { kind: 'write' } : subject === undefined ? null : { kind: 'kept', text: subject },
    ends: opensThread ? 'body_only' : ownLast.length > 0 && !isFirst ? 'as_own_last' : 'as_examples',
    ...{ brief: ask.brief, points: ask.points, approved: figures, verbatim: ask.verbatim, ownLast },
    ...{ corrected: corrected(lessons, voice.features, taught.features), thread: excerpt?.text ?? null },
  } satisfies Request);
  const prefix = prefixOf(voice, exemplars);
  const chain = await p.chain('write_out', { id: q.runId, bot: q.bot, threadId: q.threadId, space: q.space });
  const parts: WriterParts = { ...p, budget: q.quiet === true ? () => p.budget().quiet() : p.budget };
  const base = { runId: q.runId, key: q.key, chain, policy: contextPolicy(q.labels, q.space) };
  const clean = (t: string): string => p.redactor().redact(t, 'store').text;

  const input: Omit<LintInput, 'text'> = {
    ...{ voice: taught, exemplars, ownLast, mirror, language, opensThread, task, length },
    ...{ antislop: set.antislop, taken: lessons.taken, earlier: lessons.texts },
    sources: {
      brief: [ask.brief, ...figures.map((c) => `${c.metric} ${c.value} ${c.unit} ${c.asOf}`)].join('\n'),
      ...{ points: ask.points, verbatim: ask.verbatim },
      ...(subject === undefined ? {} : { subject }),
      ...(excerpt === null ? {} : { thread: excerpt.text }),
      ...(excerpt === null || excerpt.newest.own ? {} : { answers: excerpt.newest.text }),
      names: [...recipients.map((r) => r.name ?? ''), first ?? '', owner ?? ''],
    },
  };
  const finish = (w: Written) => {
    const text = repair(clean(w.text), ends);
    const line = w.subject === undefined ? undefined : tidySubject(clean(w.subject));
    return {
      ...{ text, missing: w.missing.map(clean), model: w.model.model },
      ...(line === undefined ? {} : { subject: line }),
      checked: lint({ ...input, text, ...(line === undefined ? {} : { subject: line }) }),
    };
  };

  const answer = await write(parts, { ...base, prefix, request, withSubject, length }, signal);
  if (!answer.ok) throw new NotWritten(answer.code, answer.why);
  const drafted = finish(answer);
  let last = drafted;
  let revised = false;
  const isClean = drafted.checked.passed;
  if (!isClean) {
    const revise = {
      draft: drafted.subject === undefined ? drafted.text : `Subject: ${drafted.subject}\n${drafted.text}`,
      failures: drafted.checked.failures,
    };
    const again = await write(parts, { ...base, prefix, request, withSubject, length, revise }, signal).catch(
      (e: unknown) => {
        p.log().error('voices.revise', e, { run: q.runId });
        return { ok: false, code: 'tool_failed' } as const;
      },
    );
    signal.throwIfAborted();
    // With no second text the first one goes to the owner with what is wrong in it. There is no third call.
    if (!again.ok) p.log().info('voices.not_revised', { run: q.runId, code: again.code });
    else {
      revised = true;
      const next = finish(again);
      last = { ...next, missing: [...new Set([...drafted.missing, ...next.missing])] };
    }
  }
  const { checked, text, missing, model } = last;
  return {
    ...{ text, missing, figures, language, hasList: isKnown, voice, model },
    ...(last.subject === undefined ? {} : { subject: last.subject }),
    lint: { ...checked, firstPass: isClean, revised, modelTextBlob: sha256Hex(text) },
    exemplars: exemplars.map((e: Exemplar) => e.id),
    learnt: lessons.samePeople ? 'these' : lessons.shown.length > 0 ? 'others' : null,
  };
}

/** The corrections in their own words, and each habit that they have changed since the card was written. */
function corrected(l: Lessons, card: Features, now: Features): string[] {
  const before = new Set(habitWords(card).match(/[^.]+\./g));
  const changed = (habitWords(now).match(/[^.]+\./g) ?? []).filter((s) => !before.has(s));
  return l.shown.length === 0 || changed.length === 0
    ? l.shown
    : [...l.shown, `So for this one, before what the habits say:${changed.join('')}`];
}

const nowIn = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    ...{ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
    ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone },
  }).format(at);
