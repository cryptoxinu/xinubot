import type { CardRecord, Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { idMaker } from '../ids.ts';
import { type People, handleFrom, keepApart } from '../memory/people.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { VoiceBook } from './book.ts';
import { type MetricClaims, claimsOf, figuresFor, givenBy, newFigures } from './claims.ts';
import { type StoredDrafts, flagged } from './drafts.ts';
import { languageOf } from './language.ts';
import { hasList } from './lint.ts';
import { type Placing, chosenFor } from './placing.ts';
import { confirm, withoutHandle } from './people-rows.ts';
import { targetBuilder } from './ports.ts';
import { ownerWords, peopleOf, sameHandle } from './relations.ts';
import { audiencesIn } from './resolve.ts';
import { peopleIn, retarget } from './retarget.ts';
import type { StyleEvents } from './style-events.ts';
import type { Account, Draft, Recipient, SamePerson } from './types.ts';
import { without } from './without.ts';

const MOST_TEXT = 20_000;

export interface AnswerParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  drafts: StoredDrafts;
  styles: StyleEvents;
  placing: Placing;
  book: VoiceBook;
  metricClaims: () => MetricClaims | null;
  people: () => People | null;
  /** After the commit: reads the thread again, and writes a text again whose voice has changed. */
  later: (draftId: string) => void;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const wrong = (field: string): never => {
  throw new XinuError('invalid_argument', 'the answer does not fit the card', { field });
};
const textIn = (a: JsonObject, field: string): string => {
  const v = a[field];
  return typeof v === 'string' && v.trim() !== '' && v.length <= MOST_TEXT ? v : wrong(field);
};

export const accountOf = (r: Reader, id: string): Account => {
  const row = r.prepare('SELECT id, kind, label FROM accounts WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('not_found', 'the account of this draft is gone');
  return { id, kind: String(row['kind']), label: String(row['label']) };
};

/** What the owner does with a draft. Nothing here is an approval, and nothing goes out (SEC-037). */
export function draftAnswers(o: AnswerParts): CardAnswer {
  const { drafts, styles, placing, book } = o;

  function edit(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, a['rev']);
    const text = textIn(a, 'text').trim();
    const subject = a['subject'] === undefined ? undefined : textIn(a, 'subject').trim();
    const target = retarget(d.target as JsonObject, a['target'], subject);
    const isOther = text !== drafts.textOf(t, d);
    if (!isOther && target === d.target) return 'stays';
    drafts.changes(t, d, 'edit');
    const moved = withTarget(t, d, target);
    const { ask, modelText } = d.context;
    const figures = figuresFor(o.metricClaims(), d.space, [ask.brief, ...ask.points, text]);
    // What the model did not know is for the owner to see to once they write themselves.
    const missing = isOther ? [] : d.context.missing;
    const { space, runId } = d;
    // What is in the text and was not in that of the model, the owner has put there.
    const owner = [ownerWords(t, runId), ...newFigures(text, modelText)];
    const given = givenBy({ space, ask, owner, untrusted: drafts.labelsOf(t, d).untrusted });
    const { claims, open } = claimsOf(o.metricClaims(), { space, text, figures, missing, given });
    const language = (isOther ? languageOf(text) : null) ?? d.language;
    const known = hasList(book.voices(t).antislop, language);
    const context = [
      ['claim_open', open.length > 0, open.join(' ')] as const,
      ['other_language', !known] as const,
    ].reduce((c, [flag, on, note]) => flagged(c, flag, on, note), {
      ...moved.context,
      ...{ missing, untouched: text === modelText },
      ...(typeof target['subject'] === 'string' ? { subject: target['subject'] } : {}),
    });
    const { d: saved } = drafts.save(
      t,
      { ...moved, target, claims, language, context, rev: d.rev + 1, editedAt: o.clock.now() },
      { text },
    );
    if (isOther) styles.record(t, saved, 'edited', { text, blob: saved.textBlob });
    return 'stays';
  }
  /** Those who are new in the target are looked up; the others stay who they were. */
  function withTarget(t: Tx, d: Draft, target: JsonObject): Draft {
    const now = peopleIn(target);
    const before = d.context.recipients;
    if (now === null || samePeople(now, before)) return d;
    const builder = targetBuilder(accountOf(t, d.accountId).kind);
    if (now.some((p) => builder?.fits?.(p.handle) === false)) return wrong('target');
    const found = placing.find(t, { ...d, account: accountOf(t, d.accountId) }, now, d.runId, chosenFor(d));
    const recipients = now.map((p, i): Recipient => {
      const known = before.find((b) => sameHandle(b.handle, p.handle));
      const fresh = found.recipients[i];
      return known === undefined ? (fresh ?? p) : { ...known, ...p };
    });
    const { threadAudience, same } = found;
    const next = placing.again(t, { ...d, target, threadAudience }, recipients, same);
    // The owner has the editor open, so nothing is written over what they see there.
    return { ...next, context: without(next.context, 'stale') };
  }

  function signature(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, a['rev']);
    const on = a['on'];
    if (typeof on !== 'boolean') return wrong('on');
    if (on && d.context.signature === undefined)
      throw new XinuError('unsupported', 'this account has no signature block');
    if (on === d.withSignature) return 'stays';
    drafts.changes(t, d, 'edit');
    drafts.save(t, { ...d, withSignature: on, rev: d.rev + 1, editedAt: o.clock.now() });
    return 'stays';
  }

  function discard(t: Tx, d: Draft, a: JsonObject): ReturnType<CardAnswer> {
    drafts.mustBeAt(t, d, a['rev']);
    drafts.changes(t, d, 'discard');
    styles.record(t, d, 'discarded');
    const ended = { ...d, state: 'discarded' as const, rev: d.rev + 1 };
    return { final: drafts.save(t, ended, { card: 'later' }).body };
  }

  function audience(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, d.rev);
    const [slug, scope, who] = [a['audience'], a['scope'], a['entity'] ?? a['handle']];
    if (typeof slug !== 'string' || !audiencesIn(book.voices(t), d.space).includes(slug))
      return wrong('audience');
    if (scope === 'thread') {
      const chosen = { ...d, threadAudience: slug };
      return change(t, d, placing.again(t, chosen, d.context.recipients, d.context.samePerson ?? null));
    }
    if (scope !== 'person') return wrong('scope');
    const person = d.context.recipients.find((r) => r.entity === who || r.handle === who) ?? wrong('entity');
    const entity = confirm(t, o, { ...person, space: d.space, audience: slug });
    const recipients = d.context.recipients.map((r) =>
      r === person ? { ...r, entity, audience: slug, knownBy: 'confirmed' as const } : r,
    );
    return change(t, d, placing.again(t, d, recipients, d.context.samePerson ?? null));
  }
  function change(t: Tx, d: Draft, next: Draft): 'stays' {
    if (JSON.stringify(next) !== JSON.stringify(d)) drafts.save(t, next);
    o.later(d.id);
    return 'stays';
  }
  /** The owner says that a new address belongs to somebody they know. Nobody else can (SEC-102). */
  function join(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, d.rev);
    const same = d.context.samePerson;
    if (same === undefined || a['handle'] !== same.handle || a['entity'] !== same.entity)
      return wrong('entity');
    joinPeople(t, d.space, same, d.context.recipients.find((r) => r.handle === same.handle)?.entity);
    const people = d.context.recipients.map(({ kind, handle }) => ({ kind, handle }));
    const found = placing.find(
      t,
      { ...d, account: accountOf(t, d.accountId) },
      people,
      d.runId,
      chosenFor(d),
    );
    return change(t, d, placing.again(t, d, found.recipients, found.same));
  }
  function joinPeople(t: Tx, space: string, same: SamePerson, from: string | undefined): void {
    const port = o.people();
    if (port !== null) return void port.give(t, same.entity, handleFrom(same.handle));
    const person = peopleOf(t, space).find((p) => p.id === same.entity);
    if (person === undefined) throw new XinuError('not_found', 'there is no such person any more');
    t.prepare("UPDATE entities SET handles = json_insert(handles, '$[#]', ?) WHERE id = ?").run([
      ...[same.handle, same.entity],
    ]);
    // Somebody else of that name had it until now, and an address is of one person.
    if (from !== undefined) withoutHandle(t, from, same.handle);
  }

  /** They are two, and nobody asks it again of this address (rule 30 of L21). */
  function apart(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, d.rev);
    const same = d.context.samePerson;
    if (same === undefined || a['handle'] !== same.handle || a['entity'] !== same.entity)
      return wrong('entity');
    keepApart(t, same.entity, same.handle, o.clock.now());
    return change(t, d, placing.again(t, d, d.context.recipients, null));
  }

  /** On a fresh card: the same text under the same intent, for whoever these people are today. */
  function reopen(t: Tx, d: Draft): 'final' {
    if (d.state !== 'expired')
      throw new XinuError('conflict', 'the draft is not expired', { state: d.state });
    const people = d.context.recipients.map(({ kind, handle }) => ({ kind, handle }));
    const found = placing.find(
      t,
      { ...d, account: accountOf(t, d.accountId) },
      people,
      d.runId,
      chosenFor(d),
    );
    const next = placing.again(t, d, found.recipients, found.same);
    drafts.save(t, {
      ...{ ...next, state: 'open', cardId: o.newId('crd'), rev: d.rev + 1, editedAt: o.clock.now() },
    });
    o.later(d.id);
    return 'final';
  }

  return (t, card: CardRecord, answer: Json) => {
    if (card.kind !== 'draft' || !isObject(answer)) return wrong('action');
    const d = drafts.ofCard(t, card.id);
    const { action } = answer;
    switch (typeof action === 'string' ? action : '') {
      case 'edit':
        return edit(t, d, answer);
      case 'signature':
        return signature(t, d, answer);
      case 'discard':
        return discard(t, d, answer);
      case 'audience':
        return audience(t, d, answer);
      case 'join':
        return join(t, d, answer);
      case 'apart':
        return apart(t, d, answer);
      case 'reopen':
        return reopen(t, d);
      default:
        throw new XinuError('unsupported', 'this version cannot do that with a draft yet');
    }
  };
}
const samePeople = (a: readonly Pick<Recipient, 'kind' | 'handle'>[], b: readonly Recipient[]): boolean =>
  a.length === b.length && a.every((p, i) => p.kind === b[i]?.kind && p.handle === b[i]?.handle);
