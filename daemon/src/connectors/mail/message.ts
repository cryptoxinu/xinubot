import { type Handle, shownHandle } from '../shared/handles.ts';
import type { MaskSecrets, Masked } from '../shared/mask.ts';
import { readBody } from './extract.ts';
import type { Head, MailAttachment, MailMessage, MailSummary, Named, Whole } from './types.ts';

// What leaves the connector of a mail: without secrets, without what nobody sees, and no longer than a model can use.

export const MOST_TEXT = 20_000;
export const MOST_QUOTED = 5_000;
export const MOST_THREAD = 60_000;
/** Added behind a text that is too long. */
const cutMark = (n: number): string => `\n[cut here: ${n} characters more]`;
const NOTHING = '[nothing in this mail can be read as text]';
const TOO_LARGE = '[a part of this mail is too large to be read]';
const CUT = /^\[cut here: \d+ characters more\]$/;
/** What was written in it, without what the daemon says about it. */
export const withoutMarks = (text: string): string =>
  text
    .split('\n')
    .filter((line) => line !== NOTHING && line !== TOO_LARGE && !CUT.test(line))
    .join('\n');

/** A text after its secrets went, at most so long, with a mark for what was cut. */
export function cutText(s: string, most: number): string {
  if (s.length <= most) return s;
  // Never between the two halves of a sign.
  const at = /[\ud800-\udbff]/.test(s[most - 1] ?? '') ? most - 1 : most;
  return s.slice(0, at) + cutMark(s.length - at);
}

export interface Shown {
  account: string;
  mask: MaskSecrets;
}

export function personOf({ handle, name }: Named, mask: MaskSecrets): string {
  const address = shownHandle(handle);
  return name === null ? address : `${mask(name).text} <${address}>`;
}
/** Masks a text together with the subject above it: the one can name the code that stands in the other. */
function maskedBelow(subject: string, text: string, mask: MaskSecrets): Masked & { subject: string } {
  const whole = mask(`${subject}\n${text}`);
  const at = whole.text.indexOf('\n');
  return { ...whole, subject: whole.text.slice(0, at), text: whole.text.slice(at + 1) };
}
export function summaryOf(h: Head, { account, mask }: Shown): MailSummary {
  const { subject, text: snippet } = maskedBelow(h.subject, h.snippet, mask);
  return {
    ref: { channel: 'mail', account, threadId: h.threadId, messageId: h.id },
    from: h.from === null ? `[no address] ${mask(h.fromText).text}`.trim() : personOf(h.from, mask),
    to: h.to.map((p) => personOf(p, mask)),
    ...{ date: h.date, subject, snippet },
    ...{ hasAttachment: h.hasAttachment, sent: h.sent },
  };
}

export function messageOf(w: Whole, o: Shown): MailMessage {
  const { mask } = o;
  const body = readBody(w.body);
  const [text, quoted] = [maskedBelow(w.subject, body.text, mask), mask(body.quoted ?? '')];
  const others = w.replyTo.filter((p) => p.handle.value !== w.from?.handle.value);
  const shown = [text.text, ...(w.body.cut ? [TOO_LARGE] : [])].filter(Boolean).join('\n');
  const files = w.attachments.map(({ id, name, mediaType, size }) => ({
    id,
    name: mask(name).text,
    mediaType,
    size,
  }));
  const names = [w.from?.name ?? '', ...w.attachments.map((a) => a.name)].map((s) => mask(s).all);
  return {
    ...summaryOf(w, o),
    subject: text.subject,
    cc: w.cc.map((p) => personOf(p, mask)),
    ...(others.length === 0
      ? {}
      : {
          replyTo: others.map((p) => personOf(p, mask)).join(', '),
          answersTo: others.map((p) => p.handle.value),
        }),
    text: shown === '' && quoted.text === '' ? NOTHING : cutText(shown, MOST_TEXT),
    quoted: quoted.text === '' ? null : cutText(quoted.text, MOST_QUOTED),
    attachments: files,
    ...(w.list === undefined
      ? {}
      : { list: { name: mask(w.list.name).text, canLeave: w.list.leave !== null } }),
    notes: {
      ...{ hiddenTextRemoved: body.hidden, remoteImages: body.images },
      masked: [text.all, quoted.all, ...names].reduce((a, b) => a + b, 0),
      authenticated: w.authenticated,
    },
  };
}

/** The mails of a thread, oldest first, within one limit. The newest are kept: they are what is asked about. */
export function withinThread(all: readonly MailMessage[]): MailMessage[] {
  let left = MOST_THREAD;
  const out: MailMessage[] = [];
  for (const m of all.toReversed()) {
    const text = left <= 0 ? cutText(m.text, 0) : cutText(m.text, left);
    left -= Math.min(m.text.length, Math.max(0, left));
    // What an older mail said stands in that mail; it is quoted only while there is room for it twice.
    const quoted = m.quoted === null ? null : left <= 0 ? null : cutText(m.quoted, left);
    left -= Math.min(m.quoted?.length ?? 0, Math.max(0, left));
    out.unshift({ ...m, text, quoted });
  }
  return out;
}

/** Of a mail that the owner wrote only what they wrote for it, without secrets (rules 18 and 19). */
export const ownTextOf = (w: Whole, mask: MaskSecrets, withoutBlock: (text: string) => string): string =>
  mask(withoutBlock(readBody(w.body).text)).text.trim();
/** Everybody whom a mail names as a reader, each once, as code compares them. */
export const readersOf = (h: Pick<Head, 'to' | 'cc'>): Handle[] => {
  const seen = new Map([...h.to, ...h.cc].map((p) => [p.handle.value, p.handle]));
  return [...seen.values()];
};
/** The words that stand beside a file which nobody has opened (rule 17). */
export const notRead = (a: MailAttachment): string => `${a.name} (${a.mediaType}, ${a.size} bytes): not read`;
