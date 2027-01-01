import type { Json, JsonObject, NoticeCard, VaultChip } from '@xinu/proto';
import {
  type OffersToKeep,
  type SentChannel,
  type SentFound,
  type SentPlace,
} from '../connectors/shared/sent.ts';
import { sourceRef } from '../connections/registry.ts';
import { withoutLinks } from '../connectors/shared/mask.ts';
import { putNotice } from '../engine/health.ts';
import type { RedactKind } from '../ports.ts';
import { PLACEHOLDERS } from '../redact/patterns.ts';
import { secretsIn } from '../redact/pattern-redactor.ts';
import { secretsOf } from '../pictures/note.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Gathered, gather } from './gather.ts';
import { KINDS } from './kinds.ts';
import { recognise, signInCodes } from './recognise.ts';
import { VAULT_SENT } from './sent-switch.ts';

/*
 * A secret that somebody else sent the owner (L84b, rules 18 to 21; R-705). It stays masked for every model and is kept by
 * nobody until the owner says so. Code puts one line below the talk in which a bot read the message, and with one tap code
 * reads that message once more and seals what the mask had taken out of it.
 */

export const SENT_SECRET = 'sent_secret';
/** In one run. A sender can fill a mailbox with such messages, and the talk belongs to the owner. */
const MOST_OF_RUN = 3;
const MOST_ITEMS = 5;
const MOST_NAME = 80;

const WHERE: Readonly<Record<SentChannel, string>> = {
  mail: 'A mail',
  slack: 'A Slack message',
};
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the mask took out that lasts. A code of a sign-in is worth nothing a minute later (R-310). */
function hiddenIn(text: string): RedactKind[] {
  const all = [...text.matchAll(PLACEHOLDERS)].map(([p]) => p.slice('[removed: '.length, -1) as RedactKind);
  return [...new Set(all)].filter((k) => k !== 'one_time_code');
}
/** The name of a sender in one line of ours. They chose it, so it can be anything. */
export const nameOf = (sender: string): string => {
  const line = sender
    .replaceAll(/[\p{C}\p{Z}]+/gu, ' ')
    .replaceAll(/["“”„«»]/gu, '')
    .trim();
  return line.length <= MOST_NAME ? line : `${line.slice(0, MOST_NAME - 1)}…`;
};

interface Offer {
  id: string;
  threadId: string;
  body: NoticeCard;
}
const offersFor = (
  t: Pick<Tx, 'prepare'>,
  at: Pick<SentPlace, 'account' | 'message'>,
): (Offer & { state: string })[] =>
  t
    .prepare(
      `SELECT id, thread_id, state, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?
         AND json_extract(body, '$.opens.values.account') = ?
         AND json_extract(body, '$.opens.values.message') = ? ORDER BY rowid`,
    )
    .all([SENT_SECRET, at.account, at.message])
    .map((r) => ({
      ...{ id: String(r['id']), threadId: String(r['thread_id']), state: String(r['state']) },
      body: JSON.parse(String(r['body'])) as NoticeCard,
    }));
/** The line that still offers this message, and the place that it names. */
export function openOffer(
  t: Pick<Tx, 'prepare'>,
  at: Pick<SentPlace, 'account' | 'message'>,
): (Offer & { place: SentPlace }) | null {
  const offer = offersFor(t, at).find((o) => o.state === 'open');
  const values = offer?.body.opens?.values;
  if (offer === undefined || !isObject(values)) return null;
  const { channel, account, thread, message } = values as unknown as SentPlace;
  return { ...offer, place: { channel, account, thread, message } };
}

/** One line for each message, once and for all. */
export const offerToKeep =
  (store: () => Store): OffersToKeep =>
  (ctx, found) => {
    if (!VAULT_SENT.open) return;
    const worth = found.map((f) => ({ ...f, hides: hiddenIn(f.text) })).filter((f) => f.hides.length > 0);
    if (worth.length === 0) return;
    store().tx((t) => {
      let n = Number(
        t
          .prepare(
            `SELECT count(*) AS n FROM cards WHERE run_id = ? AND kind = 'notice'
               AND json_extract(body, '$.code') = ?`,
          )
          .get([ctx.runId, SENT_SECRET])?.['n'],
      );
      for (const f of worth) {
        if (n >= MOST_OF_RUN) return;
        if (offersFor(t, f).length > 0) continue;
        put(t, ctx, f, sourceRef(f.account, f.thread));
        n += 1;
      }
    });
  };
function put(
  t: Tx,
  ctx: Parameters<OffersToKeep>[0],
  { channel, account, thread, message, sender, hides }: SentFound & { hides: RedactKind[] },
  source: string,
): void {
  const from = nameOf(sender);
  const by = from === '' ? '' : ` from “${from}”`;
  putNotice(t, {
    code: SENT_SECRET,
    text: `${WHERE[channel]}${by} has ${secretsOf({ hides })} in it. No model gets to see it. You can keep it in your vault.`,
    ...{ threadId: ctx.threadId, runId: ctx.runId, actions: ['open', 'ack'] },
    labels: { spaces: [ctx.space], private: true, untrusted: true, privateSources: [source] },
    opens: { place: 'vault_sent', values: { channel, account, thread, message, from } },
  });
}

/** The line is done, and names what is in the vault now. */
export function endOffer(t: Tx, offer: Offer, chips: VaultChip[], deviceId: string): void {
  t.updateCard(offer.id, { body: { ...offer.body, chips }, state: 'resolved', resolvedBy: deviceId });
}

/**
 * The things that the mask had taken out of a message, each with what belongs to it, such as the user name beside its
 * password. A link that signs somebody in and a code of a sign-in are never kept, and the rest of the message stays where
 * it is. Its words give no place and no name: those would be the sender's choice (rule 20).
 */
export function sentThings(text: string, sender: string): { text: string; things: Gathered[] } {
  const clean = withoutLinks(text).text;
  const codes = signInCodes(clean);
  const lies = (a: { start: number; end: number }, b: { start: number; end: number }): boolean =>
    a.start < b.end && b.start < a.end;
  const hidden = secretsIn(clean)
    .filter((s) => s.kind !== 'one_time_code')
    .filter((s) => !codes.some((c) => lies(c, s)));
  const found = recognise(clean).filter((f) => !codes.some((c) => lies(c, f)));
  const by = nameOf(sender);
  const things = gather([clean], [found])
    .filter((g) => g.isHeld !== true && g.places.some((p) => hidden.some((s) => lies(s, p))))
    .slice(0, MOST_ITEMS)
    .map(({ kind, fields, places }): Gathered => {
      const { title } = KINDS[kind];
      return { kind, fields, places, by: 'owner', title: by === '' ? title : `${title} from ${by}` };
    });
  return { text: clean, things };
}
