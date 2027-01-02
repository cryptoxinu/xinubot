import type { AddressInfo, Socket } from 'node:net';
import type { TestContext } from 'node:test';
import { createServer } from 'node:tls';
import type { FixtureWeb } from '../fixture-web.ts';
import { arrived, asSent } from './arrived.ts';
import { type Mail, type MailBox, ownId } from './box.ts';

const ADDRESS = '45.20.0.4';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** As Apple names them, and which of them an older server marks. */
const NAMES: Readonly<Record<Mail['folder'], [name: string, mark: string]>> = {
  inbox: ['INBOX', ''],
  sent: ['Sent Messages', '\\Sent'],
  drafts: ['Drafts', '\\Drafts'],
  bin: ['Deleted Messages', '\\Trash'],
  spam: ['Junk', '\\Junk'],
  archive: ['Archive', '\\Archive'],
};
/** What one connection has opened. */
interface Line {
  box: MailBox | null;
  folder: string | null;
  isWritable: boolean;
}
type Word = string | { text: string } | Word[];
const textOf = (w: Word | undefined): string =>
  typeof w === 'string' ? w : w === undefined || Array.isArray(w) ? '' : w.text;

/**
 * A mail server that speaks IMAP over TLS, with the mailboxes of made-up people. It takes any command that such a server
 * knows, also those that change something, and writes down each, so that a test sees what was asked of it.
 */
export class FakeImap {
  /** Every command without its texts, such as `UID FETCH 3 (UID BODY.PEEK[1])`. A password is left out. */
  readonly said: string[] = [];
  /** Who may come in, by the name that they give. */
  readonly users = new Map<string, { password: string; box: MailBox }>();
  /** Says this in the place of the answer to the next command that matches. `null`: ends the connection. */
  readonly instead: { when: RegExp; say: string | null }[] = [];
  /** Whether it marks its mailboxes, as only newer servers do. */
  marks = false;
  /** Whether it can move a mail (RFC 6851), and says which number the mail has then. */
  moves = true;
  tellsPlace = true;
  validity = 1_700_000_000;
  /** Folders that the owner has made. They stand before the others in the list. */
  readonly made: string[] = [];
  /** Folders that it does not open for this program. */
  readonly shut = new Set<string>();
  now: () => number = Date.now;
  /** So many connections are open, and were at the most. */
  open = 0;
  most = 0;

  /** Commands that would have changed something, or set the mark of a read mail. There must never be one. */
  writes(): string[] {
    return this.said.filter(
      (s) =>
        !/^(?:LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH|LOGOUT|NOOP)\b/.test(s) ||
        /\b(?:BODY\[|RFC822(?!\.SIZE))/.test(s),
    );
  }

  answer(line: Word[], me: Line): (string | Buffer)[] {
    const [tag = '', ...rest] = line;
    const isUid = /^uid$/i.test(textOf(rest[0]));
    const [verb = '', ...args] = isUid ? rest.slice(1) : rest;
    const name = `${isUid ? 'UID ' : ''}${textOf(verb).toUpperCase()}`;
    const told = name === 'LOGIN' ? [] : name === 'APPEND' ? args.slice(0, 2) : args;
    this.said.push([name, shown(told)].join(' ').trim());
    const t = textOf(tag);
    const other = this.instead.findIndex((x) => x.when.test(this.said.at(-1) ?? ''));
    if (other >= 0) {
      const { say } = this.instead.splice(other, 1)[0] ?? {};
      return say === null || say === undefined ? [] : [say.replaceAll('{tag}', t)];
    }
    if (name === 'LOGOUT') return ['* BYE see you\r\n', `${t} OK bye\r\n`];
    if (name === 'LOGIN') {
      const user = this.users.get(textOf(args[0]));
      if (user === undefined || user.password !== textOf(args[1]))
        return [`${t} NO [AUTHENTICATIONFAILED] Authentication Failed\r\n`];
      me.box = user.box;
      return [`${t} OK [CAPABILITY IMAP4rev1 UIDPLUS] in\r\n`];
    }
    const { box } = me;
    if (box === null) return [`${t} BAD not yet\r\n`];
    if (name === 'LIST')
      return [
        ...this.made.map((n) => `* LIST (\\HasNoChildren) "/" "${n}"\r\n`),
        ...Object.values(NAMES).map(
          ([n, mark]) =>
            `* LIST (\\HasNoChildren${this.marks && mark !== '' ? ` ${mark}` : ''}) "/" "${n}"\r\n`,
        ),
        '* LIST (\\Noselect \\HasChildren) "/" "Folders"\r\n',
        `${t} OK done\r\n`,
      ];
    if (name === 'APPEND') {
      const found = Object.entries(NAMES).find(([, [n]]) => n === textOf(args[0]));
      if (found === undefined) return [`${t} NO [TRYCREATE] no such mailbox\r\n`];
      const m = box.put({
        ...asSent(arrived(textOf(args[2]))),
        folder: found[0] as Mail['folder'],
        at: this.now(),
      });
      return [`${t} OK [APPENDUID ${this.validity} ${this.uidOf(box, m)}] done\r\n`];
    }
    if (name === 'EXAMINE' || name === 'SELECT') {
      const wanted = textOf(args[0]);
      if (this.shut.has(wanted)) return [`${t} NO [NOPERM] not for you\r\n`];
      const found =
        Object.entries(NAMES).find(([, [n]]) => n === wanted)?.[0] ?? this.made.find((n) => n === wanted);
      if (found === undefined) return [`${t} NO [NONEXISTENT] no such mailbox\r\n`];
      me.folder = found;
      me.isWritable = name === 'SELECT';
      const all = this.#in(box, me.folder);
      return [
        `* ${all.length} EXISTS\r\n* OK [UIDVALIDITY ${this.validity}] UIDs valid\r\n`,
        `* OK [UIDNEXT ${this.#next(box)}] Predicted (next UID\r\n${t} OK [READ-${me.isWritable ? 'WRITE' : 'ONLY'}] done\r\n`,
      ];
    }
    if (me.folder === null) return [`${t} BAD no mailbox\r\n`];
    const all = this.#in(box, me.folder);
    if (name === 'UID SEARCH') {
      const isOther = /^charset$/i.test(textOf(args[0]));
      const found = all.filter((m) => holds(isOther ? args.slice(2) : args, m, this.uidOf(box, m)));
      return [`* SEARCH${found.map((m) => ` ${this.uidOf(box, m)}`).join('')}\r\n${t} OK done\r\n`];
    }
    if (name === 'UID FETCH') {
      const wanted = all.filter((m) =>
        isIn(textOf(args[0]), this.uidOf(box, m), this.uidOf(box, all.at(-1))),
      );
      const items = Array.isArray(args[1]) ? args[1].map(textOf) : [];
      return [
        ...wanted.flatMap((m) => fetched(m, this.uidOf(box, m), all.indexOf(m) + 1, items)),
        `${t} OK done\r\n`,
      ];
    }
    if (name === 'UID MOVE') {
      const to = Object.entries(NAMES).find(([, [n]]) => n === textOf(args[1]))?.[0];
      if (!this.moves) return [`${t} BAD unknown command\r\n`];
      if (!me.isWritable) return [`${t} NO [READ-ONLY] opened to be read\r\n`];
      if (to === undefined) return [`${t} NO [TRYCREATE] no such mailbox\r\n`];
      const before = Number(textOf(args[0]));
      const m = all.find((x) => this.uidOf(box, x) === before);
      // A number that is not there is no mistake (RFC 9051, 6.4.9).
      if (m === undefined) return [`${t} OK done\r\n`];
      box.move(m, to as Mail['folder']);
      const place = `* OK [COPYUID ${this.validity} ${before} ${this.uidOf(box, m)}] moved\r\n`;
      return [...(this.tellsPlace ? [place] : []), `* 1 EXPUNGE\r\n${t} OK done\r\n`];
    }
    return [`${t} OK done\r\n`];
  }
  #in(box: MailBox, folder: string): Mail[] {
    return box.mails
      .filter((m) => (m.inside ?? m.folder) === folder)
      .sort((a, b) => this.uidOf(box, a) - this.uidOf(box, b));
  }
  uidOf(box: MailBox, m: Mail | undefined): number {
    return box.came.findLastIndex((x) => x.id === m?.id) + 1;
  }
  #next(box: MailBox): number {
    return box.came.length + 1;
  }
}

/** Starts it at the place of Apple's server, and ends it with the test. */
export async function startImap(
  t: TestContext,
  web: FixtureWeb,
  host = 'imap.mail.me.com',
): Promise<FakeImap> {
  const fake = new FakeImap();
  const sockets = new Set<Socket>();
  const server = createServer({ key: web.identity.key, cert: web.identity.cert }, (s) => {
    fake.open += 1;
    fake.most = Math.max(fake.most, fake.open);
    sockets.add(s);
    s.on('error', () => undefined);
    s.on('close', () => {
      fake.open -= 1;
      sockets.delete(s);
    });
    const me: Line = { box: null, folder: null, isWritable: false };
    let have = '';
    let line: Word[] = [];
    /** It has said that the bytes of a text may come. */
    let isReady = false;
    s.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n');
    s.on('data', (d: Buffer) => {
      have += d.toString('latin1');
      for (;;) {
        const end = have.indexOf('\r\n');
        if (end < 0) return;
        const text = have.slice(0, end);
        const n = /\{(\d+)\}$/.exec(text);
        if (n === null) {
          have = have.slice(end + 2);
          const answers = fake.answer([...line, ...wordsIn(text)], me);
          line = [];
          if (answers.length === 0) return void s.destroy();
          for (const a of answers) s.write(a);
          continue;
        }
        const size = Number(n[1]);
        if (!isReady) s.write('+ go on\r\n');
        isReady = have.length < end + 2 + size;
        if (isReady) return;
        line.push(...wordsIn(text.slice(0, n.index)), {
          text: Buffer.from(have.slice(end + 2, end + 2 + size), 'latin1').toString('utf8'),
        });
        have = have.slice(end + 2 + size);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  web.net.names.set(host, [ADDRESS]);
  web.net.places.set(`${ADDRESS}:993`, (server.address() as AddressInfo).port);
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return fake;
}
const shown = (args: Word[]): string =>
  args.map((a) => (Array.isArray(a) ? `(${shown(a)})` : textOf(a))).join(' ');

function wordsIn(line: string): Word[] {
  let at = 0;
  const list = (): Word[] => {
    const out: Word[] = [];
    while (at < line.length) {
      const c = line[at];
      if (c === ' ') at += 1;
      else if (c === ')') {
        at += 1;
        return out;
      } else if (c === '(') {
        at += 1;
        out.push(list());
      } else if (c === '"') {
        const m = /^"((?:[^"\\]|\\.)*)"/.exec(line.slice(at));
        if (m === null) throw new Error(`a text without an end: ${line}`);
        out.push({ text: (m[1] ?? '').replaceAll(/\\(.)/g, '$1') });
        at += m[0].length;
      } else {
        const word = /^(?:[^\s()[]+(?:\[[^\]]*\])?)+/.exec(line.slice(at))?.[0] ?? line.slice(at);
        out.push(word);
        at += word.length;
      }
    }
    return out;
  };
  return list();
}
/** `3,5:7,9:*`, where the last one always counts. */
function isIn(set: string, uid: number, last: number): boolean {
  return set.split(',').some((part) => {
    const [a = 0, b = a] = part.split(':').map((x) => (x === '*' ? last : Number(x)));
    return uid >= Math.min(a, b) && uid <= Math.max(a, b);
  });
}
/** Whether a mail is what all of these ask for. A server compares without regard to capitals, and finds a part as well. */
function holds(given: Word[], m: Mail, uid: number): boolean {
  const args = [...given];
  const has = (all: string[], w: Word | undefined): boolean =>
    all.some((x) => x.toLowerCase().includes(textOf(w).toLowerCase()));
  const dayOf = (w: Word | undefined): number => Date.parse(`${textOf(w).replaceAll('-', ' ')} UTC`);
  const one = (): boolean => {
    const what = textOf(args.shift()).toUpperCase();
    switch (what) {
      case 'ALL':
        return true;
      case 'UNDELETED':
        return m.marked !== true;
      case 'OR': {
        const [a, b] = [one(), one()];
        return a || b;
      }
      case 'UID':
        return isIn(textOf(args.shift()), uid, Math.max(uid, 0));
      case 'SINCE':
        return Math.floor(m.at / 86_400_000) >= Math.floor(dayOf(args.shift()) / 86_400_000);
      case 'BEFORE':
        return Math.floor(m.at / 86_400_000) < Math.floor(dayOf(args.shift()) / 86_400_000);
      case 'FROM':
        return has([m.from], args.shift());
      case 'TO':
        return has(m.to, args.shift());
      case 'CC':
        return has(m.cc, args.shift());
      case 'SUBJECT':
        return has([m.subject], args.shift());
      case 'TEXT':
        return has([m.subject, m.text ?? '', m.html ?? '', m.from, ...m.to, ...m.cc], args.shift());
      case 'HEADER': {
        const name = textOf(args.shift());
        const lines = linesOf(m).filter(([n]) => n.toLowerCase() === name.toLowerCase());
        return has(
          lines.map(([, v]) => v),
          args.shift(),
        );
      }
      default:
        throw new Error(`the server knows no ${what}`);
    }
  };
  let all = true;
  while (args.length > 0) all = one() && all;
  return all;
}

const coded = (s: string): string =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`;
/** The lines above a mail. Its own `headers` come first, and stand in the place of those of the same name. */
function linesOf(m: Mail): [name: string, value: string][] {
  const own = new Set(m.headers.map(([n]) => n.toLowerCase()));
  const usual: [string, string][] = [
    ['From', coded(m.from)],
    ['To', m.to.join(', ')],
    ...(m.cc.length === 0 ? [] : [['Cc', m.cc.join(', ')] as [string, string]]),
    ...(m.replyTo === undefined ? [] : [['Reply-To', m.replyTo] as [string, string]]),
    ['Subject', coded(m.subject)],
    ['Message-ID', ownId(m)],
    ...(m.thread === m.id
      ? []
      : ([
          ['In-Reply-To', `<before-${m.id}@mail.example>`],
          ['References', `<${m.thread}@mail.example>\r\n <before-${m.id}@mail.example>`],
        ] as [string, string][])),
  ];
  return [...m.headers, ...usual.filter(([n]) => !own.has(n.toLowerCase()))];
}
interface Piece {
  type: string;
  params: string;
  disposition: string;
  contentId?: string;
  encoding: string;
  bytes: Buffer;
}
const folded = (b: Uint8Array): Buffer =>
  Buffer.from(Buffer.from(b).toString('base64').replaceAll(/.{76}/g, '$&\r\n'));
function piecesOf(m: Mail): Piece[] {
  const text = (type: string, bytes: Uint8Array, charset: string): Piece => ({
    ...{
      type,
      params: `("charset" "${charset}")`,
      disposition: 'NIL',
      encoding: 'BASE64',
      bytes: folded(bytes),
    },
  });
  return [
    ...(m.bytes === undefined ? [] : [text(m.bytes.type ?? 'text/plain', m.bytes.data, m.bytes.charset)]),
    ...(m.text === undefined ? [] : [text('text/plain', Buffer.from(m.text), 'utf-8')]),
    ...(m.html === undefined ? [] : [text('text/html', Buffer.from(m.html), 'utf-8')]),
    ...m.files.map((f): Piece => ({
      ...{ type: f.type, params: `("name" "${coded(f.name)}")`, encoding: 'BASE64', bytes: folded(f.data) },
      ...(f.contentId === undefined
        ? {
            disposition: `("${f.inline === true ? 'inline' : 'attachment'}" ("filename" "${coded(f.name)}"))`,
          }
        : { disposition: 'NIL', contentId: f.contentId }),
    })),
  ];
}
function structureOf(p: Piece): string {
  const [a = '', b = ''] = p.type.split('/');
  const lines = a === 'text' ? ' 10' : '';
  const cid = p.contentId === undefined ? 'NIL' : `"<${p.contentId}>"`;
  return `("${a}" "${b}" ${p.params} ${cid} NIL "${p.encoding}" ${p.bytes.length}${lines} NIL ${p.disposition} NIL NIL)`;
}
const pad = (n: number): string => String(n).padStart(2, '0');
function fetched(m: Mail, uid: number, n: number, items: string[]): (string | Buffer)[] {
  const pieces = piecesOf(m);
  const [only, ...more] = pieces;
  const out: (string | Buffer)[] = [];
  const text = (name: string, b: Buffer): void => void out.push(` ${name} {${b.length}}\r\n`, b);
  for (const item of items) {
    const what = item.toUpperCase();
    if (what === 'UID') out.push(` UID ${uid}`);
    else if (what === 'FLAGS') out.push(` FLAGS (\\Seen $NotJunk${m.marked === true ? ' \\Deleted' : ''})`);
    else if (what === 'RFC822.SIZE')
      out.push(` RFC822.SIZE ${pieces.reduce((s, p) => s + p.bytes.length, 500)}`);
    else if (what === 'INTERNALDATE') {
      const d = new Date(m.at);
      const day = `${pad(d.getUTCDate())}-${MONTHS[d.getUTCMonth()] ?? ''}-${d.getUTCFullYear()}`;
      out.push(
        ` INTERNALDATE "${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000"`,
      );
    } else if (what === 'BODYSTRUCTURE')
      out.push(
        ` BODYSTRUCTURE ${only !== undefined && more.length === 0 ? structureOf(only) : `(${pieces.map(structureOf).join('')} "mixed" ("boundary" "b") NIL NIL)`}`,
      );
    else if (what.startsWith('BODY.PEEK[HEADER.FIELDS')) {
      const wanted = (/\(([^)]*)\)/.exec(what)?.[1] ?? '').split(' ');
      const lines = linesOf(m).filter(([name]) => wanted.includes(name.toUpperCase()));
      text(
        item.replace(/\.PEEK/i, ''),
        Buffer.from(`${lines.map(([name, v]) => `${name}: ${v}\r\n`).join('')}\r\n`),
      );
    } else {
      const [, section = '', most] = /^BODY\.PEEK\[([\d.]+)\](?:<0\.(\d+)>)?$/.exec(what) ?? [];
      const p = pieces[Number(section) - 1];
      const name = `BODY[${section}]${most === undefined ? '' : '<0>'}`;
      if (p === undefined) out.push(` ${name} NIL`);
      else text(name, p.bytes.subarray(0, most === undefined ? undefined : Number(most)));
    }
  }
  const first = out[0];
  return [`* ${n} FETCH (${typeof first === 'string' ? first.trimStart() : ''}`, ...out.slice(1), ')\r\n'];
}
