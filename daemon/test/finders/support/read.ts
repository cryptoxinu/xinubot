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
  /** Names of files that hang on it. */
  files?: string[];
  /** Names of pictures that stand in its text, as in a signature. */
  pictures?: string[];
  account?: string;
  thread?: string;
  internetId?: string;
}
const named = (line: string): Named => {
  const [, name, address] = /^(.*?) ?<(.+)>$/.exec(line) ?? [null, '', line];
  return {
    handle: { kind: 'email', value: address ?? '' },
    name: name === '' || name === undefined ? null : name,
  };
};

const fileOf = (name: string, n: number): Whole['attachments'][number] => ({
  ...{ id: `f-${n}`, name, mediaType: 'application/pdf', size: 10 },
});

/** One mail as the look has read it: from Dana to the owner, or the other way. */
export function readOf(o: Said): Read {
  const { sent = false, at = NOW } = o;
  const account = o.account ?? 'acc_1';
  const [dana, owner] = ['Dana Reed <dana@firm.example>', `Sam <${OWNER}>`];
  const w: Whole = {
    ...(o.internetId ? { internetId: o.internetId } : {}),
    ...{
      id: `m-${at}`,
      threadId: o.thread ?? 't-1',
      date: at,
      from: named(o.from ?? (sent ? owner : dana)),
      fromText: '',
    },
    ...{
      to: (o.to ?? [sent ? dana : owner]).map(named),
      cc: [],
      replyTo: [],
      subject: o.subject ?? 'The house',
    },
    ...{
      snippet: '',
      hasAttachment: (o.files ?? o.pictures ?? []).length > 0,
      sent,
      draft: false,
      away: false,
      spam: false,
      labels: [],
    },
    ...{
      automatic: o.automatic ?? false,
      authenticated: o.proof ?? 'pass',
      attachments: [
        ...(o.files ?? []).map(fileOf),
        ...(o.pictures ?? []).map((name, n) => ({
          ...{ id: `p-${n}`, name, mediaType: 'image/png', size: 10, isInline: true as const },
        })),
      ],
    },
    body: { html: o.html ?? null, text: o.html === undefined ? (o.text ?? '') : null, cut: false },
  };
  return {
    ...{ w, m: messageOf(w, { account, mask: (text) => ({ text, all: 0 }) as never }) },
    ...{ space: 'personal', accountId: account, own: [OWNER], now: NOW, zone: ZONE },
    ...{ day: new Date(at).toISOString().slice(0, 10), today: '2027-01-18' },
    labels: { spaces: ['personal'], private: true, untrusted: true, privateSources: ['acc_1/t-1'] },
    link: 'https://mail.example/m-1',
    ...{ isKnown: () => o.known ?? false, wasBefore: o.before ?? false },
  };
}
