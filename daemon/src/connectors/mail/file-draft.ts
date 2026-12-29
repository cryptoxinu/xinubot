import type { MailTarget } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Http } from '../../web/http.ts';
import type { Imap } from './imap/index.ts';
import { type Letter, writtenOut } from './letter.ts';
import { askOnce } from './post/once.ts';
import type { MailBackend } from './types.ts';

export interface DraftPlaces {
  http: Pick<Http, 'ask'>;
  imap: Pick<Imap, 'fileDraft'>;
  local: (letter: Letter, signal: AbortSignal) => Promise<void>;
}

/** Only the absence of a destination, before APPEND, can take a draft to Mail on this Mac. */
export async function fileDraft(
  p: DraftPlaces,
  backend: MailBackend['id'],
  c: Credentials,
  letter: Letter,
  reply: MailTarget['replyTo'],
  signal: AbortSignal,
  check: () => void,
): Promise<void> {
  const raw = writtenOut(letter);
  if (reply !== undefined && letter.answers === undefined && backend !== 'graph')
    throw new EffectNotApplied('The original has no Message-ID to attach a reply to.');
  if (backend === 'imap') {
    if (!(await p.imap.fileDraft(c, raw, check))) {
      check();
      await p.local(letter, signal);
    }
    return;
  }
  const google = backend === 'gmail';
  const url = google
    ? 'https://gmail.googleapis.com/gmail/v1/users/me/drafts'
    : 'https://graph.microsoft.com/v1.0/me/messages' +
      (reply === undefined ? '' : '/' + encodeURIComponent(reply.messageId) + '/createReply');
  const body = google
    ? JSON.stringify({
        message: {
          raw: raw.toString('base64url'),
          ...(reply === undefined ? {} : { threadId: reply.threadId }),
        },
      })
    : raw.toString('base64');
  if (body.length > (google ? 35 : 4) * 1024 * 1024)
    throw new EffectNotApplied('The attachments are too large for this draft.');
  const answer = await askOnce(
    p.http,
    c,
    { url, type: google ? 'application/json' : 'text/plain', body, mayGo: check },
    signal,
  );
  if (typeof answer['id'] !== 'string' || !answer['id'] || answer['isDraft'] === false)
    throw new XinuError('outcome_unknown', 'Check Drafts before trying again.');
}
