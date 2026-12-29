import type { DraftCard, DraftState, Labels, SendTarget } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { without } from './without.ts';

/** A draft whose words were deleted while nobody knew whether it had gone. */
export interface Nameless {
  id: string;
  /** Of the card that it gets. */
  cardId: string;
  actionId: string;
  /** When the owner sent it. */
  at: number;
  zone: string;
}

const NOBODY = { account: '', attachments: [] };
const NOWHERE: Readonly<Record<SendTarget['channel'], SendTarget>> = {
  mail: { ...NOBODY, channel: 'mail', to: [], cc: [], bcc: [], subject: '' },
  slack: { ...NOBODY, channel: 'slack', conversation: '', audienceDigest: '' },
  text: { ...NOBODY, channel: 'text', chat: '', participants: [], membersDigest: '' },
  x: { ...NOBODY, channel: 'x' },
};
/** Of a draft that is over, by what became of it. */
const BECAME: Partial<Record<DraftState, string>> = {
  sent: 'A message you have since deleted has gone out.',
  discarded: 'A message you have since deleted did not go out.',
};

/**
 * A card on which the owner can say what became of it, and nothing else (rule 35): no name, no word of it, and no way to
 * look, since what a look needs is deleted too.
 */
export function putNameless(t: Tx, d: Nameless): void {
  const row = t.prepare('SELECT * FROM drafts WHERE id = ?').get([d.id]);
  if (row === undefined) throw new XinuError('not_found', 'there is no such draft any more');
  const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: d.zone }).format(d.at);
  const labels: Labels = {
    spaces: [String(row['space'])],
    private: false,
    untrusted: false,
    privateSources: [],
  };
  const body: DraftCard = {
    ...{ draftId: d.id, rev: Number(row['rev']), state: 'sending', recipients: [] },
    target: NOWHERE[String(row['channel']) as SendTarget['channel']],
    text: `A message you have since deleted may have gone, on ${day}. Look in what was sent, and say here whether it went.`,
    ...{ withSignature: false, language: String(row['language']), flags: [], claims: [], lint: {} },
    ...{ voice: String(row['voice']), voiceVersion: Number(row['voice_version']), voiceReason: '' },
    ...{ grantMaySend: false, settles: { actionId: d.actionId }, earlier: [] },
  };
  t.prepare('UPDATE drafts SET card_id = ? WHERE id = ?').run([d.cardId, d.id]);
  const threadId = String(row['thread_id']);
  t.putCard({ id: d.cardId, threadId, createdBy: 'engine', labels, kind: 'draft', body });
}

/** It is known now: the card has nothing more to ask. */
export function settleNameless(t: Tx, draftId: string, state: DraftState, by: string | null): void {
  const row = t
    .prepare(
      "SELECT c.id, c.body FROM cards c JOIN drafts d ON d.card_id = c.id WHERE d.id = ? AND c.state = 'open'",
    )
    .get([draftId]);
  if (row === undefined) return;
  const old = JSON.parse(String(row['body'])) as DraftCard;
  const body: DraftCard = { ...without(old, 'settles'), state, text: BECAME[state] ?? old.text };
  t.updateCard(String(row['id']), { body, state: 'resolved', resolvedBy: by });
}
