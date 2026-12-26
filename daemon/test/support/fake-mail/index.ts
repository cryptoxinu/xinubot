import type { JsonObject } from '@xinu/proto';
import type { Clock } from '../../../src/ports.ts';
import type { FakeAuth, Person } from '../fake-auth/server.ts';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';
import { type Arrived, arrived, asSent, lineIn } from './arrived.ts';
import { MailBox, json, ownId } from './box.ts';
import { FakeGmail } from './gmail.ts';
import { FakeGraph, no } from './graph.ts';

export { type Mail, MailBox, type MailFile } from './box.ts';

export const HOSTS = { google: 'gmail.googleapis.com', microsoft: 'graph.microsoft.com' } as const;
export type MailProvider = keyof typeof HOSTS;
const BELOW = { google: '/gmail/v1/users/me', microsoft: '/v1.0/me' } as const;
/** How many questions about one mailbox may be open at the same time. */
const AT_ONCE = { google: 10, microsoft: 4 } as const;

/** The lines that each service puts above a mail that it has found to be of this domain, the uppermost first. */
export const proofLines = (provider: MailProvider, domain: string): [name: string, value: string][] =>
  provider === 'google'
    ? [
        [
          'Authentication-Results',
          `mx.google.com; dkim=pass header.i=@${domain}; dmarc=pass header.from=${domain}`,
        ],
      ]
    : [
        [
          'Received',
          'from AB1.eop-EUR03.prod.protection.outlook.com (2001:db8::1) by AB2.outlook.office365.com (2001:db8::2) with Microsoft SMTP Server',
        ],
        [
          'Authentication-Results',
          `spf=pass (sender IP is 192.0.2.7) smtp.mailfrom=${domain}; dkim=pass (signature was verified) header.d=${domain};dmarc=pass action=none header.from=${domain};compauth=pass reason=100`,
        ],
        [
          'Received',
          `from mail.${domain} (192.0.2.7) by AB1.mail.protection.outlook.com (192.0.2.8) with Microsoft SMTP Server`,
        ],
      ];

/** Where each of them takes a mail in. */
const SENDS = {
  google: '/upload/gmail/v1/users/me/messages/send',
  microsoft: '/v1.0/me/sendMail',
} as const;
/** What sets a label or moves one mail. */
const CHANGES = {
  google: /^POST \/(?:labels|messages\/[^/]+\/modify)$/,
  microsoft: /^(?:PATCH \/messages\/[^/]+|POST \/messages\/[^/]+\/move)$/,
} as const;
/** A mail that was handed in, and that is with its readers now. */
export interface Taken extends Arrived {
  provider: MailProvider;
  who: string;
}
/** One question that came, and what was said to it. */
export interface MailAsked {
  provider: MailProvider;
  method: string;
  path: string;
  query: URLSearchParams;
  who: string | null;
  status: number;
}

/**
 * The mailboxes of made-up people at Google and Microsoft, on the internet of a test. It takes the tokens of the stand-in
 * for sign-ins, keeps the limits of both services, and writes down everything that it is asked.
 */
export class FakeMail {
  readonly gmail = new FakeGmail();
  readonly graph = new FakeGraph();
  readonly asked: MailAsked[] = [];
  /** Said in the place of an answer, each once, to the questions whose path it names. */
  readonly refusals: { answer: Answer; when?: RegExp }[] = [];
  readonly taken: Taken[] = [];
  /** Said after a mail was taken or changed, in the place of the good answer, each once: it is done all the same. */
  readonly thenSays: Answer[] = [];
  /** Google writes a `Message-ID` of its own over that of the sender. */
  keepsIds = false;
  /** Waited for before each answer. */
  before: (one: MailAsked) => Promise<void> = () => Promise.resolve();
  readonly #boxes = new Map<string, MailBox>();
  readonly #open = new Map<string, number>();
  readonly #clock: Pick<Clock, 'now'>;
  readonly #auth: Record<MailProvider, FakeAuth>;

  constructor(web: FixtureWeb, clock: Pick<Clock, 'now'>, auth: Record<MailProvider, FakeAuth>) {
    [this.#clock, this.#auth] = [clock, auth];
    for (const p of ['google', 'microsoft'] as const) web.set(HOSTS[p], (_, r) => this.#answer(p, r));
  }

  /** The mailbox of this person, which is empty at first. */
  box(p: Person): MailBox {
    const there = this.#boxes.get(p.id);
    if (there !== undefined) return there;
    const box = new MailBox(p);
    this.#boxes.set(p.id, box);
    return box;
  }
  /** The next question whose path matches gets this answer, so many times. */
  refuse(answer: Answer, o: { times?: number; when?: RegExp } = {}): void {
    for (let n = 0; n < (o.times ?? 1); n += 1)
      this.refusals.push({ answer, ...(o.when === undefined ? {} : { when: o.when }) });
  }
  /** Everything that was not a plain question. There must never be one. */
  writes(): MailAsked[] {
    return this.asked.filter((a) => a.method !== 'GET');
  }

  async #answer(provider: MailProvider, r: Asked): Promise<Answer> {
    const url = new URL(r.path, 'https://mail.example');
    const { person, scopes } = this.#whose(provider, r);
    const one: MailAsked = {
      ...{ provider, method: r.method },
      path: url.pathname === SENDS[provider] ? '/send' : url.pathname.slice(BELOW[provider].length),
      ...{ query: url.searchParams, who: person?.id ?? null, status: 0 },
    };
    this.asked.push(one);
    const key = `${provider} ${person?.id ?? ''}`;
    const open = (this.#open.get(key) ?? 0) + 1;
    this.#open.set(key, open);
    try {
      await this.before(one);
      const answer = this.#said(provider, r, one, person, scopes, open);
      one.status = answer.status ?? 200;
      // Long enough for others that were asked at the same time to be here, too.
      await new Promise((resolve) => setTimeout(resolve, 3));
      return answer;
    } finally {
      this.#open.set(key, (this.#open.get(key) ?? 1) - 1);
    }
  }
  #whose(p: MailProvider, r: Asked): { person: Person | null; scopes: string[] } {
    const token = (r.headers.authorization ?? '').replace(/^Bearer /, '');
    const grant = this.#auth[p].grants.find((g) => g.access.has(token));
    const works = grant?.alive === true && (grant.access.get(token) ?? 0) > this.#clock.now();
    return works ? { person: grant.person, scopes: grant.scopes } : { person: null, scopes: [] };
  }
  #said(
    provider: MailProvider,
    r: Asked,
    one: MailAsked,
    person: Person | null,
    scopes: string[],
    open: number,
  ): Answer {
    const isGoogle = provider === 'google';
    const at = this.refusals.findIndex((x) => x.when?.test(one.path) ?? true);
    if (at >= 0) return this.refusals.splice(at, 1)[0]?.answer ?? {};
    if (person === null)
      return isGoogle
        ? json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, 401)
        : no(401, 'InvalidAuthenticationToken');
    const has = (of: RegExp): boolean => scopes.some((s) => of.test(s));
    const isSend = r.method === 'POST' && one.path === '/send';
    const isChange = CHANGES[provider].test(`${r.method} ${one.path}`);
    const isAllowed = isGoogle
      ? has(isSend || isChange ? /\/auth\/gmail\.modify$/ : /\/auth\/gmail\.(?:readonly|modify)$/)
      : has(
          one.path === ''
            ? /user\.read$/i
            : isSend
              ? /mail\.send$/i
              : isChange
                ? /mail\.readwrite$/i
                : /mail\.read(?:write)?$/i,
        );
    // Whatever else writes, such as to delete, is refused as well.
    if (!isAllowed || !(isSend || isChange || r.method === 'GET'))
      return isGoogle
        ? json(
            {
              error: {
                code: 403,
                status: 'PERMISSION_DENIED',
                errors: [{ reason: 'insufficientPermissions' }],
              },
            },
            403,
          )
        : no(403, 'ErrorAccessDenied');
    if (open > AT_ONCE[provider]) return isGoogle ? tooMany() : no(429, 'ApplicationThrottled');
    const box = this.box(person);
    if (isSend) return this.#take(provider, box, r);
    const prefer = String(r.headers['prefer'] ?? '');
    const immutable = prefer.includes('IdType="ImmutableId"');
    if (isChange) {
      const body = JSON.parse(r.body) as JsonObject;
      const tag = r.headers['if-match'];
      const done = isGoogle
        ? this.gmail.change(box, one.path, body)
        : this.graph.change(box, one.path, body, { immutable, ...(tag === undefined ? {} : { tag }) });
      return (done.status ?? 200) < 300 ? (this.thenSays.shift() ?? done) : done;
    }
    if (isGoogle) return this.gmail.answer(box, one.path, one.query);
    return this.graph.answer(box, one.path, one.query, immutable);
  }
  /** The mail is with its readers, and stands among what was sent. */
  #take(provider: MailProvider, box: MailBox, r: Asked): Answer {
    const isGoogle = provider === 'google';
    const parts = isGoogle
      ? /^--(\S+)\r\nContent-Type: application\/json[^\r]*\r\n\r\n(.*?)\r\n--\1\r\nContent-Type: message\/rfc822\r\n\r\n([\s\S]*)\r\n--\1--\r\n$/.exec(
          r.body,
        )
      : null;
    if (isGoogle && parts === null) return json({ error: { code: 400 } }, 400);
    const raw = isGoogle ? (parts?.[3] ?? '') : Buffer.from(r.body, 'base64').toString('latin1');
    const mail = arrived(raw);
    this.taken.push({ ...mail, provider, who: box.person.id });
    const id = `sent-${this.taken.length}`;
    const asked = isGoogle ? (JSON.parse(parts?.[2] ?? '{}') as { threadId?: string }).threadId : undefined;
    // Microsoft finds the thread by the lines, and Google wants to be told.
    const before = lineIn(mail.lines, 'in-reply-to');
    const answered = box.mails.find((m) => ownId(m) === before);
    const thread = asked ?? answered?.thread ?? id;
    const sent = asSent(mail);
    const headers = (sent.headers ?? []).map(([n, v]): [string, string] =>
      isGoogle && !this.keepsIds && /^message-id$/i.test(n) ? [n, `<CA${id}@mail.gmail.example>`] : [n, v],
    );
    box.put({ ...sent, id, thread, at: this.#clock.now(), headers });
    return this.thenSays.shift() ?? (isGoogle ? json({ id, threadId: thread }) : { status: 202, body: '' });
  }
}
const tooMany = (): Answer =>
  json(
    { error: { code: 429, status: 'RESOURCE_EXHAUSTED', errors: [{ reason: 'rateLimitExceeded' }] } },
    429,
  );
