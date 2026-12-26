import { XinuError } from '../errors.ts';

/** One message of the owner's, as somebody hands it over. */
export interface Sample {
  text: string;
  at: number;
  conversation: string;
  reply: boolean;
}
const MOST = 5_000;
const bad = (why: string): never => {
  throw new XinuError('invalid_argument', why, { field: 'text' });
};

/** A few pasted messages, a mailbox, or lines of JSON. `from`: the owner's address in a mailbox with several senders. */
export function samplesIn(text: string, o: { channel: string; now: number; from?: string }): Sample[] {
  const given = text.replace(/\r\n?/g, '\n').trim();
  const found = /^From \S+.*\n/.test(given)
    ? mailbox(given, o)
    : /^\{.*"text"/.test(given.split('\n', 1)[0] ?? '')
      ? lines(given, o.now)
      : pasted(given, o);
  if (found.length === 0) bad('there is no message in it');
  return found.slice(-MOST);
}

/** Between two of them stands a line of dashes, or more than one empty line. A chat needs only one. */
function pasted(text: string, o: { channel: string; now: number }): Sample[] {
  const marks = /\n[^\S\n]*(?:-{3,}|\*{3,}|={3,})[^\S\n]*\n/;
  const by = marks.test(text)
    ? marks
    : /\n(?:[^\S\n]*\n){2,}/.test(text) || o.channel === 'mail'
      ? /\n(?:[^\S\n]*\n){2,}/
      : /\n[^\S\n]*\n/;
  return text
    .split(by)
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .map((t, i) => ({ text: t, at: o.now, conversation: `pasted:${i}`, reply: o.channel !== 'mail' }));
}

function lines(text: string, now: number): Sample[] {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((line, i) => {
      let v: unknown;
      try {
        v = JSON.parse(line);
      } catch {
        return bad(`line ${i + 1} is no JSON`);
      }
      const { text: t, at, conversation, reply } = (v ?? {}) as Partial<Record<keyof Sample, unknown>>;
      if (typeof t !== 'string') return bad(`line ${i + 1} has no "text"`);
      const when = typeof at === 'string' ? Date.parse(at) : Number(at ?? now);
      return {
        ...{ text: t, at: Number.isFinite(when) ? when : now, reply: reply === true },
        conversation: typeof conversation === 'string' ? conversation : `line:${i}`,
      };
    });
}

// -- A mailbox (mbox), as mail programs export the folder "Sent"

type Headers = ReadonlyMap<string, string>;
function parts(raw: string): { headers: Headers; body: string } {
  const [head = ''] = raw.split(/\n\n/, 1);
  const headers = new Map(
    head
      .replace(/\n[ \t]+/g, ' ')
      .split('\n')
      .flatMap((l): [string, string][] => {
        const at = l.indexOf(':');
        return at < 1 ? [] : [[l.slice(0, at).toLowerCase(), l.slice(at + 1).trim()]];
      }),
  );
  return { headers, body: raw.slice(head.length).replace(/^\n+/, '') };
}
const quotedPrintable = (s: string): Buffer =>
  Buffer.from(
    s
      .replace(/=\n/g, '')
      .replace(/[\u0100-\uffff]/g, '')
      .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
    'latin1',
  );
/** The first plain text of a message, however it is wrapped. */
function plainText(headers: Headers, body: string, depth = 0): string | null {
  const type = headers.get('content-type') ?? 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary !== undefined && depth < 5) {
    for (const piece of body.split(`--${boundary}`).slice(1)) {
      if (piece.startsWith('--')) break;
      const part = parts(piece.replace(/^\n/, ''));
      const text = plainText(part.headers, part.body, depth + 1);
      if (text !== null) return text;
    }
    return null;
  }
  if (!/^text\/plain/i.test(type)) return null;
  const how = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  if (how !== 'base64' && how !== 'quoted-printable') return body;
  const bytes = how === 'base64' ? Buffer.from(body, 'base64') : quotedPrintable(body);
  return bytes.toString(/iso-8859|windows-1252|latin/i.test(type) ? 'latin1' : 'utf8');
}
const addressIn = (from: string | undefined): string =>
  (/<([^<>]+)>/.exec(from ?? '')?.[1] ?? from ?? '').trim().toLowerCase();

function mailbox(text: string, o: { now: number; from?: string }): Sample[] {
  const mails = text
    .split(/^From \S+.*\n/m)
    .filter((m) => m.trim() !== '')
    .map(parts);
  const senders = new Set(mails.map((m) => addressIn(m.headers.get('from'))));
  // A voice learns from what the owner wrote and from nobody else's words.
  if (senders.size > 1 && o.from === undefined)
    throw new XinuError(
      'invalid_argument',
      'more than one person wrote these; say in `from` which address is yours',
      {
        field: 'from',
      },
    );
  const own = o.from?.trim().toLowerCase() ?? [...senders][0];
  return mails
    .filter((m) => addressIn(m.headers.get('from')) === own)
    .flatMap(({ headers, body }) => {
      const words = plainText(headers, body);
      if (words === null) return [];
      const at = Date.parse(headers.get('date') ?? '');
      const above = headers.get('references')?.split(/\s+/)[0] ?? headers.get('in-reply-to');
      return {
        ...{ text: words.replace(/^>(>*From )/gm, '$1'), at: Number.isFinite(at) ? at : o.now },
        ...{
          conversation: above ?? headers.get('message-id') ?? words.slice(0, 80),
          reply: above !== undefined,
        },
      };
    });
}
