import type { Named, Proof, Whole } from '../../../src/connectors/mail/types.ts';
import { messageOf } from '../../../src/connectors/mail/message.ts';
import type { Read } from '../../../src/finders/kinds/mail.ts';

/** A Monday morning in Vienna. */
export const NOW = Date.UTC(2027, 0, 18, 9);
export const ZONE = 'Europe/Vienna';
const OWNER = 'sam@home.example';

export interface Said {
  text?: string;
  html?: string;
  subject?: string;
  from?: string;
  to?: string[];
  sent?: boolean;
  automatic?: boolean;
  /** The owner writes to them. */
  known?: boolean;
  /** They have written before. */
  before?: boolean;
  proof?: Proof;
  at?: number;
}
const named = (line: string): Named => {
  const [, name, address] = /^(.*?) ?<(.+)>$/.exec(line) ?? [null, '', line];
  return {
    handle: { kind: 'email', value: address ?? '' },
    name: name === '' || name === undefined ? null : name,
  };
};

/** One mail as the look has read it: from Dana to the owner, or the other way. */
export function readOf(o: Said): Read {
  const { sent = false, at = NOW } = o;
  const [dana, owner] = ['Dana Reed <dana@firm.example>', `Sam <${OWNER}>`];
  const w: Whole = {
    ...{ id: 'm-1', threadId: 't-1', date: at, from: named(o.from ?? (sent ? owner : dana)), fromText: '' },
    ...{
      to: (o.to ?? [sent ? dana : owner]).map(named),
      cc: [],
      replyTo: [],
      subject: o.subject ?? 'The house',
    },
    ...{ snippet: '', hasAttachment: false, sent, draft: false, away: false, spam: false, labels: [] },
    ...{ automatic: o.automatic ?? false, authenticated: o.proof ?? 'pass', attachments: [] },
    body: { html: o.html ?? null, text: o.html === undefined ? (o.text ?? '') : null, cut: false },
  };
  return {
    ...{ w, m: messageOf(w, { account: 'acc_1', mask: (text) => ({ text, all: 0 }) as never }) },
    ...{ space: 'personal', accountId: 'acc_1', own: [OWNER], now: NOW, zone: ZONE },
    ...{ day: new Date(at).toISOString().slice(0, 10), today: '2027-01-18' },
    labels: { spaces: ['personal'], private: true, untrusted: true, privateSources: ['acc_1/t-1'] },
    ...{ isKnown: () => o.known ?? false, wasBefore: o.before ?? false },
  };
}
