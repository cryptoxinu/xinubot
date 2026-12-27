import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { sameHandle } from './addresses.ts';
import type { VoiceBook } from './book.ts';
import { type MetricClaims, claimsOf, figuresFor } from './claims.ts';
import { type StoredDrafts, flagged } from './drafts.ts';
import { givenIn } from './figures.ts';
import { languageOf } from './language.ts';
import { hasList } from './lint.ts';
import { byOwnersHand } from './owner-acts.ts';
import { type Placing, chosenFor } from './placing.ts';
import { targetBuilder } from './ports.ts';
import { peopleIn, retarget } from './retarget.ts';
import type { StyleEvents } from './style-events.ts';
import type { Account, Draft, DraftContext, Recipient } from './types.ts';
import { without } from './without.ts';

export interface EditorParts {
  clock: Clock;
  drafts: StoredDrafts;
  styles: StyleEvents;
  placing: Placing;
  book: VoiceBook;
  metricClaims: () => MetricClaims | null;
}
/** What the owner has in the editor. */
export interface Edited {
  /** That their device saw. */
  rev: unknown;
  text: string;
  subject?: string;
  target?: Json;
}
/** `send`: for the owner's Send, so also what they left as it was is judged again, and no older send stays. */
export type Editor = (t: Tx, d: Draft, e: Edited, why?: 'send') => Draft;

export const accountOf = (r: Reader, id: string): Account => {
  const row = r.prepare('SELECT id, kind, label FROM accounts WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('not_found', 'the account of this draft is gone');
  return { id, kind: String(row['kind']), label: String(row['label']) };
};

/** Takes over what the owner wrote themself, and where it is to go. */
export function draftEditor(o: EditorParts): Editor {
  const { drafts, styles, placing, book } = o;

  function edit(t: Tx, seen: Draft, e: Edited, why?: 'send'): Draft {
    drafts.mustBeAt(t, seen, e.rev);
    const text = e.text.trim();
    const target = retarget(seen.target as JsonObject, e.target, e.subject?.trim());
    const isOther = text !== drafts.textOf(t, seen);
    const isChanged = isOther || target !== seen.target;
    if (!isChanged && why === undefined) return seen;
    const d = drafts.changes(t, seen, 'edit');
    const moved = withTarget(t, d, target);
    const { ask, modelText } = d.context;
    const figures = figuresFor(o.metricClaims(), d.space, [ask.brief, ...ask.points, text]);
    // What the model did not know is for the owner to see to once they write themselves.
    const missing = isOther ? [] : d.context.missing;
    const given = givenIn(t, drafts, d, text);
    const { claims, open } = claimsOf(o.metricClaims(), { space: d.space, text, figures, missing, given });
    const language = (isOther ? languageOf(text) : null) ?? d.language;
    const known = hasList(book.voices(t).antislop, language);
    const context = [
      ['claim_open', open.length > 0, open.join('. ')] as const,
      ['other_language', !known] as const,
    ].reduce<DraftContext>((c, [flag, on, note]) => flagged(c, flag, on, note), {
      ...byOwnersHand(t, without(moved.context, 'notSent', 'canSend', 'copies')),
      ...{ missing, untouched: text === modelText },
      ...(typeof target['subject'] === 'string' ? { subject: target['subject'] } : {}),
    });
    const { d: saved } = drafts.save(
      t,
      {
        ...{ ...moved, target, claims, language, context },
        ...(isChanged ? { rev: d.rev + 1, editedAt: o.clock.now() } : {}),
      },
      { text },
    );
    if (isOther) styles.record(t, saved, 'edited', { text, blob: saved.textBlob });
    return saved;
  }
  /** Those who are new in the target are looked up; the others stay who they were. */
  function withTarget(t: Tx, d: Draft, target: JsonObject): Draft {
    const now = peopleIn(target);
    const before = d.context.recipients;
    if (now === null || samePeople(now, before)) return d;
    const builder = targetBuilder(accountOf(t, d.accountId).kind);
    if (now.some((p) => builder?.fits?.(p.handle) === false))
      throw new XinuError('invalid_argument', 'the answer does not fit the card', { field: 'target' });
    // Whoever stands there, the owner has put or left there themself.
    const at = { ...d, account: accountOf(t, d.accountId), tapped: now.map((p) => p.handle) };
    const found = placing.find(t, at, now, d.runId, chosenFor(d));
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
  return edit;
}
const samePeople = (a: readonly Pick<Recipient, 'kind' | 'handle'>[], b: readonly Recipient[]): boolean =>
  a.length === b.length && a.every((p, i) => p.kind === b[i]?.kind && p.handle === b[i]?.handle);
