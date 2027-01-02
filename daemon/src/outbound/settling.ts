import type { DraftCard, Handoff, Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import type { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { momentIn } from '../voices/thread-flags.ts';

/** A separate question about one hand-off. The owner can have reopened and changed the draft since. */
export function askAboutHandoff(
  t: Tx,
  newId: ReturnType<typeof idMaker>,
  draftId: string,
  rev: number,
  handoff: Handoff,
): void {
  const row = t
    .prepare(
      `SELECT d.thread_id, d.space, d.voice, d.voice_version, d.language, d.text_blob, c.body, c.labels
       FROM drafts d LEFT JOIN cards c ON c.id = d.card_id WHERE d.id = ?`,
    )
    .get([draftId]);
  if (row === undefined) return;
  const previous = t
    .prepare(
      `SELECT id, body ->> 'text' AS text FROM cards WHERE kind = 'draft' AND state = 'open'
       AND body ->> '$.settles.handoffId' = ?`,
    )
    .get([handoff.id]);
  const purged = String(row['text_blob']).startsWith('purged:');
  if (previous !== undefined && (!purged || previous['text'] === '')) return;
  const before = JSON.parse(String(row['body'] ?? '{}')) as Partial<DraftCard>;
  const question = { draftId, rev, handoff, settles: { handoffId: handoff.id }, state: 'expired' as const };
  const card = { threadId: String(row['thread_id']), createdBy: 'engine' as const, kind: 'draft' as const };
  if (!purged && before.rev === rev && before.draftId === draftId && before.text !== undefined) {
    const labels = JSON.parse(String(row['labels'])) as Labels;
    const body = { ...(before as DraftCard), ...question, earlier: [] };
    t.putCard({ ...card, id: newId('crd'), labels, body });
    return;
  }
  const body: DraftCard = {
    ...{ ...question, recipients: [], text: '', withSignature: false, flags: [], claims: [], lint: {} },
    target: { channel: 'text', account: '', chat: '', participants: [], membersDigest: '', attachments: [] },
    ...{ voice: String(row['voice']), voiceVersion: Number(row['voice_version']), voiceReason: '' },
    ...{ language: String(row['language']), grantMaySend: false, earlier: [] },
  };
  const when = momentIn(handoff.at, ownerZone(t));
  const fallback = purged
    ? `A message you have since deleted may have gone, ${when}.`
    : `An earlier message may have gone, ${when}.`;
  if (previous !== undefined) {
    t.updateCard(String(previous['id']), { body, fallback });
    return;
  }
  const labels = { spaces: [String(row['space'])], private: false, untrusted: false, privateSources: [] };
  t.putCard({ ...card, id: newId('crd'), labels, body, fallback });
}
