import type { CardRecord, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { idMaker } from '../ids.ts';
import { type People, areTwo, handleFrom, keepApart } from '../memory/people.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { isAmong } from './addresses.ts';
import type { VoiceBook } from './book.ts';
import type { StoredDrafts } from './drafts.ts';
import { type Editor, accountOf } from './editing.ts';
import { byOwnersHand } from './owner-acts.ts';
import { type Placing, chosenFor } from './placing.ts';
import { confirm, withoutHandle } from './people-rows.ts';
import { draftAnswer, settlingAnswer } from './ports.ts';
import { peopleOf } from './relations.ts';
import { audiencesIn } from './resolve.ts';
import type { StyleEvents } from './style-events.ts';
import type { Draft, SamePerson } from './types.ts';
import { without } from './without.ts';

const MOST_TEXT = 20_000;

export interface AnswerParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  drafts: StoredDrafts;
  styles: StyleEvents;
  placing: Placing;
  book: VoiceBook;
  edit: Editor;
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

const byThem = (t: Tx, d: Draft): Draft => ({ ...d, context: byOwnersHand(t, d.context) });

/** What the owner does with a draft. Nothing here is an approval, and nothing goes out by it (SEC-037). */
export function draftAnswers(o: AnswerParts): CardAnswer {
  const { drafts, styles, placing, book } = o;

  function edit(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, a['rev']);
    o.edit(t, d, {
      ...{ rev: a['rev'], text: textIn(a, 'text') },
      ...(a['subject'] === undefined ? {} : { subject: textIn(a, 'subject') }),
      ...(a['target'] === undefined ? {} : { target: a['target'] }),
    });
    return 'stays';
  }

  function signature(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, a['rev']);
    const on = a['on'];
    if (typeof on !== 'boolean') return wrong('on');
    if (on && d.context.signature === undefined)
      throw new XinuError('unsupported', 'this account has no signature block');
    if (on === d.withSignature) return 'stays';
    const now = drafts.changes(t, d, 'edit');
    const context = byOwnersHand(t, without(now.context, 'notSent', 'canSend', 'copies'));
    drafts.save(t, { ...now, context, withSignature: on, rev: d.rev + 1, editedAt: o.clock.now() });
    return 'stays';
  }

  function discard(t: Tx, seen: Draft, a: JsonObject): ReturnType<CardAnswer> {
    drafts.mustBeAt(t, seen, a['rev']);
    const d = drafts.changes(t, seen, 'discard');
    styles.record(t, d, 'discarded');
    const ended = { ...byThem(t, d), state: 'discarded' as const, rev: d.rev + 1 };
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
    drafts.save(t, byThem(t, next));
    o.later(d.id);
    return 'stays';
  }
  /** Who the people of a draft are today. The owner has them before them on the card. */
  function lookedUp(t: Tx, d: Draft): ReturnType<Placing['find']> {
    const people = d.context.recipients.map(({ kind, handle }) => ({ kind, handle }));
    const at = { ...d, account: accountOf(t, d.accountId), tapped: people.map((p) => p.handle) };
    return placing.find(t, at, people, d.runId, chosenFor(d));
  }
  /**
   * The question as it would be asked now, when whoever it was about has changed since the card showed them: joined to
   * somebody else, renamed or with another address. Undefined when they are as the owner saw them.
   */
  function askedAnew(t: Tx, space: string, same: SamePerson): SamePerson | null | undefined {
    const stands = o.people()?.get(t, { space }, same.entity)?.entityId ?? same.entity;
    const now = peopleOf(t, space).find((p) => p.id === stands);
    if (now === undefined) return null;
    if (isAmong(now.handles, same.handle)) return undefined;
    // They have said so since, on another card.
    if (areTwo(t, now.id, same.handle)) return null;
    const { id: entity, name, handles } = now;
    const next = { handle: same.handle, entity, name, known: handles[0] ?? '' };
    return entity === same.entity && name === same.name && next.known === same.known ? undefined : next;
  }
  /** The owner says that a new address belongs to somebody they know. Nobody else can (SEC-102). */
  function join(t: Tx, d: Draft, a: JsonObject): 'stays' {
    drafts.mustBeAt(t, d, d.rev);
    const same = d.context.samePerson;
    if (same === undefined || a['handle'] !== same.handle || a['entity'] !== same.entity)
      return wrong('entity');
    const next = askedAnew(t, d.space, same);
    if (next !== undefined) return change(t, d, placing.again(t, d, d.context.recipients, next));
    joinPeople(t, d.space, same, d.context.recipients.find((r) => r.handle === same.handle)?.entity);
    const found = lookedUp(t, d);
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
    const found = lookedUp(t, d);
    const next = placing.again(t, d, found.recipients, found.same);
    drafts.save(t, {
      ...{
        ...next,
        // Whether it could be sent was asked before it was over, and nobody has told it since of what the owner allowed.
        context: byOwnersHand(t, without(next.context, 'canSend', 'copies')),
        state: 'open',
        actionId: null,
        cardId: o.newId('crd'),
        rev: d.rev + 1,
        editedAt: o.clock.now(),
      },
    });
    o.later(d.id);
    return 'final';
  }

  return (t, card: CardRecord, answer: Json, c) => {
    if (card.kind !== 'draft' || !isObject(answer)) return wrong('action');
    // Beside the card of its draft: whatever became of that one since, it only says what became of a message.
    if (card.body.settles?.handoffId !== undefined) {
      const settle = settlingAnswer();
      if (settle === null) throw new XinuError('unsupported', 'this version cannot do that with a draft yet');
      return settle(t, card, answer, c);
    }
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
      default: {
        const more = draftAnswer(typeof action === 'string' ? action : '');
        if (more !== null) return more(t, d, answer, c);
        throw new XinuError('unsupported', 'this version cannot do that with a draft yet');
      }
    }
  };
}
