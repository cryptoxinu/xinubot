import { createHash, randomBytes } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import type { Clock } from '../../../src/ports.ts';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';

/** Somebody with an account at the stand-in. */
export interface Person {
  /** What never changes. */
  id: string;
  email: string;
  tenant?: string;
  /** Google: the domain of an organisation. */
  domain?: string;
  /** What the service shows of the newest thing in the account. */
  newest?: string;
}
/** How one provider behaves, as its public documents say (24 December 2026). */
export interface Profile {
  id: string;
  authorize: string;
  token: string;
  revoke?: string;
  /** Named in the answer of the consent, and in the id token. */
  issuer?: string;
  sendsIss: boolean;
  /** Which way back it takes. `any_port`: of the names given, whatever the port. */
  redirect: { hosts: string[]; ports: 'any' | readonly number[] } | { exactly: string };
  /** Seconds for which an access token holds. */
  lasts: number;
  /** A renewal: `same`, a `new` one while the old one goes on, or `rotates`, which ends the old one. */
  refresh: 'same' | 'new' | 'rotates';
  /** Seconds after which a refresh token ends when nobody has used it. */
  refreshEnds?: number;
  needsSecret: boolean;
  /** Which scopes the answer names. */
  tellsScopes: boolean;
  /** Ending one access ends all that this program has to the account. */
  endsAll: boolean;
  /** Errors that its own page shows. From there nothing leads back to the program. */
  keeps?: RegExp;
  scopeParam?: string;
  tokensIn?: string;
  claims?(p: Person, client: string): JsonObject;
}

interface Grant {
  n: number;
  person: Person;
  client: string;
  scopes: string[];
  alive: boolean;
  refresh: Map<string, number>;
  access: Map<string, number>;
}
interface Code {
  person: Person;
  client: string;
  scopes: string[];
  redirect: string;
  challenge: string;
  used: boolean;
}
const json = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});
const part = (o: JsonObject): string => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A provider on loopback: its consent page, its token address, its revocation and one address that reads. */
export class FakeAuth {
  readonly profile: Profile;
  readonly grants: Grant[] = [];
  /** The programs that it knows, with the secret of each that has one. */
  readonly clients = new Map<string, string | null>();
  readonly #codes = new Map<string, Code>();
  readonly #clock: Clock;
  /** Its tokens are plain words, for an installation that is kept: that is public, and a scan for secrets reads it. */
  isPlain = false;
  #given = 0;
  /** How often codes and refresh tokens were exchanged, and which ends were asked for. */
  readonly count = { exchanges: 0, renewals: 0, revocations: 0 };
  /** Nothing answers. */
  down = false;
  /** Signing in goes on, and the account itself cannot be read. */
  silent = false;
  /** Waited for before the account is read. */
  beforeRead: () => Promise<void> = () => Promise.resolve();
  /** Who is signed in there in the browser. It answers for them at once, unless it is told to ask who it is. */
  browser: Person | null = null;
  /** Waited for before a code is answered. */
  beforeExchange: () => Promise<void> = () => Promise.resolve();
  /** Waited for before a renewal is answered, with new access or with a no. */
  beforeRenewal: () => Promise<void> = () => Promise.resolve();
  /** The same for the end of an access. */
  beforeRevocation: () => Promise<void> = () => Promise.resolve();
  /** An error in the place of the answer to a code or a refresh token. */
  refuses: { error: string; description?: string } | null = null;

  constructor(web: FixtureWeb, clock: Clock, profile: Profile) {
    [this.#clock, this.profile] = [clock, profile];
    const at = (url: string): string => url.replace(/^https:\/\//, '');
    web.set(at(profile.token), (_, r) => this.#answer(() => this.#exchanged(r)));
    if (profile.revoke !== undefined)
      web.set(at(profile.revoke), (_, r) => this.#answer(() => this.#revoke(r)));
    web.set(`api.example.com/${profile.id}`, (_, r) =>
      this.#answer(async () => {
        await this.beforeRead();
        return this.silent ? { status: 503 } : this.#read(r);
      }),
    );
  }

  #token(kind: string): string {
    this.#given += 1;
    return `${kind}-${this.isPlain ? 'x'.repeat(this.#given) : randomBytes(12).toString('hex')}`;
  }
  #answer(fn: () => Answer | Promise<Answer>): Answer | Promise<Answer> {
    return this.down ? { status: 503, body: 'try again later' } : fn();
  }

  /** What the owner does on the page of the provider. Gives what the app reads from the way back. */
  consent(
    url: string,
    o: { as: Person; untick?: string[]; refuse?: string },
  ): { state: string; code: string; iss?: string } | { state: string; error: string } {
    const at = new URL(url);
    const p = this.profile;
    if (at.origin + at.pathname !== p.authorize)
      throw new Error(`the consent is not at ${at.origin}${at.pathname}`);
    const q = (name: string): string => at.searchParams.get(name) ?? '';
    const [client, redirect, state] = [q('client_id'), q('redirect_uri'), q('state')];
    // A page of the provider that says so, and no way back to the app.
    if (!this.clients.has(client)) throw new Error('invalid_client');
    if (!this.#takes(redirect)) throw new Error(`redirect_uri_mismatch ${redirect}`);
    if (q('response_type') !== 'code' || q('code_challenge_method') !== 'S256' || state === '')
      throw new Error('invalid_request');
    if (o.refuse !== undefined && p.keeps?.test(o.refuse) === true) throw new Error(o.refuse);
    if (o.refuse !== undefined) return { state, error: o.refuse };
    const code = this.#token('code');
    const isAsked = q('prompt').split(' ').includes('select_account');
    const person = isAsked ? o.as : (this.browser ?? o.as);
    const scopes = q(p.scopeParam ?? 'scope')
      .split(p.scopeParam === 'user_scope' ? ',' : ' ')
      .filter((s) => s !== '' && o.untick?.includes(s) !== true);
    this.#codes.set(code, {
      ...{ person, client, scopes, redirect, challenge: q('code_challenge'), used: false },
    });
    return { state, code, ...(p.sendsIss && p.issuer !== undefined ? { iss: p.issuer } : {}) };
  }
  #takes(given: string): boolean {
    const { redirect } = this.profile;
    if ('exactly' in redirect) return given === redirect.exactly;
    const at = URL.parse(given);
    if (at?.protocol !== 'http:' || !redirect.hosts.includes(at.hostname)) return false;
    return redirect.ports === 'any' || redirect.ports.includes(Number(at.port));
  }

  async #exchanged(r: Asked): Promise<Answer> {
    const q = Object.fromEntries(new URLSearchParams(r.body));
    const { client_id: client = '', client_secret: secret } = q;
    if (!this.clients.has(client)) return this.#no('invalid_client');
    if (this.profile.needsSecret && this.clients.get(client) !== secret) return this.#no('invalid_client');
    if (q['grant_type'] !== 'refresh_token') await this.beforeExchange();
    if (this.refuses !== null) return this.#no(this.refuses.error, this.refuses.description);
    if (q['grant_type'] !== 'refresh_token') return this.#exchange(q, client);
    const answer = this.#renew(q, client);
    await this.beforeRenewal();
    return answer;
  }
  #no(error: string, description?: string): Answer {
    const said = { error, ...(description === undefined ? {} : { error_description: description }) };
    // Slack says it with 200.
    return this.profile.tokensIn === undefined ? json(said, 400) : json({ ok: false, ...said });
  }

  #exchange(q: Record<string, string>, client: string): Answer {
    const code = this.#codes.get(q['code'] ?? '');
    const challenge = createHash('sha256')
      .update(q['code_verifier'] ?? '')
      .digest('base64url');
    const isRight =
      code?.client === client && code.redirect === q['redirect_uri'] && code.challenge === challenge;
    if (code === undefined || !isRight || code.used) return this.#no('invalid_grant');
    code.used = true;
    this.count.exchanges += 1;
    const grant: Grant = {
      ...{ n: this.grants.length + 1, person: code.person, client, scopes: code.scopes, alive: true },
      ...{ refresh: new Map(), access: new Map() },
    };
    this.grants.push(grant);
    return this.#give(grant, this.#newRefresh(grant));
  }
  #renew(q: Record<string, string>, client: string): Answer {
    this.count.renewals += 1;
    const given = q['refresh_token'] ?? '';
    const now = this.#clock.now();
    const grant = this.grants.find((g) => g.client === client && g.refresh.has(given));
    const until = grant?.refresh.get(given) ?? 0;
    if (grant === undefined || !grant.alive || until <= now) return this.#no('invalid_grant');
    const { refresh } = this.profile;
    if (refresh === 'rotates') grant.refresh.delete(given);
    const next = refresh === 'same' ? undefined : this.#newRefresh(grant);
    return this.#give(grant, next);
  }
  #newRefresh(g: Grant): string {
    const refresh = this.#token('refresh');
    const { refreshEnds } = this.profile;
    g.refresh.set(refresh, refreshEnds === undefined ? Infinity : this.#clock.now() + refreshEnds * 1000);
    return refresh;
  }
  #give(g: Grant, refresh: string | undefined): Answer {
    const p = this.profile;
    const access = this.#token('access');
    g.access.set(access, this.#clock.now() + p.lasts * 1000);
    const given: JsonObject = {
      ...{ access_token: access, token_type: 'Bearer', expires_in: p.lasts },
      ...(refresh === undefined ? {} : { refresh_token: refresh }),
      ...(p.tellsScopes ? { scope: g.scopes.join(p.tokensIn === undefined ? ' ' : ',') } : {}),
    };
    if (p.tokensIn !== undefined) return json({ ok: true, [p.tokensIn]: { ...given, id: g.person.id } });
    // Only who asks who it is, is told.
    const claims = g.scopes.includes('openid') ? p.claims?.(g.person, g.client) : undefined;
    const id =
      claims === undefined
        ? {}
        : { id_token: `${part(this.isPlain ? {} : { alg: 'RS256' })}.${part(claims)}.signature` };
    return json({ ...given, ...id });
  }

  async #revoke(r: Asked): Promise<Answer> {
    this.count.revocations += 1;
    await this.beforeRevocation();
    const given = new URLSearchParams(r.body).get('token') ?? bearer(r);
    const now = this.#clock.now();
    // An access token whose time is over is unknown here, though what it came from may go on.
    const grant = this.grants.find((g) => (g.access.get(given) ?? 0) > now || g.refresh.has(given));
    if (grant?.alive !== true) return this.#no('invalid_token');
    for (const g of this.grants)
      if (
        g === grant ||
        (this.profile.endsAll && g.person.id === grant.person.id && g.client === grant.client)
      )
        g.alive = false;
    return json({ ok: true });
  }

  /** The access with which this request came, when it holds now. */
  grantOf(r: Asked): { person: Person; scopes: string[] } | null {
    const grant = this.grants.find((g) => g.access.has(bearer(r)));
    const until = grant?.access.get(bearer(r)) ?? 0;
    return grant === undefined || !grant.alive || until <= this.#clock.now() ? null : grant;
  }
  /** The account itself, as a part reads it: 401 without access, 403 without the scope that it is asked for. */
  #read(r: Asked): Answer {
    const grant = this.grantOf(r);
    if (grant === null) return json({ error: 'expired' }, 401);
    const scope = new URL(`https://api.example.com${r.path}`).searchParams.get('scope');
    if (scope !== null && !grant.scopes.includes(scope)) return json({ error: 'no scope' }, 403);
    const { id, email, newest = 'Nothing yet' } = grant.person;
    return json({ id, email, newest });
  }

  /** The access that this person's account still gives. */
  alive(p: Person): Grant[] {
    return this.grants.filter((g) => g.alive && g.person.id === p.id);
  }
  /** The person, or an administrator, takes it back at the service. */
  end(p: Person): void {
    for (const g of this.alive(p)) g.alive = false;
  }
  /** Access tokens end now, whatever anybody's clock says. */
  expire(): void {
    for (const g of this.grants) for (const k of g.access.keys()) g.access.set(k, 0);
  }
  /** Every secret that it ever gave. */
  secrets(): string[] {
    return [
      ...this.grants.flatMap((g) => [...g.access.keys(), ...g.refresh.keys()]),
      ...this.#codes.keys(),
      ...[...this.clients.values()].filter((s) => s !== null),
    ];
  }
}
const bearer = (r: Asked): string => (r.headers.authorization ?? '').replace(/^Bearer /, '');
