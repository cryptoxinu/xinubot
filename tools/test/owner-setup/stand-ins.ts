import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { type IncomingMessage, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Gh } from '../../src/owner-setup/github.ts';
import type { Keep } from '../../src/owner-setup/kept.ts';

export const TEAM = 'TEAM000001';
export const ISSUER = '11111111-2222-3333-4444-555555555555';
/** Of another team that the same person belongs to. */
export const OTHER_ISSUER = '99999999-2222-3333-4444-555555555555';

// -- A certificate, as Apple's would be: the key of the request, and the team in its name

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const long = body.length > 255 ? [0x82, body.length >> 8, body.length & 255] : [0x81, body.length];
  return Buffer.concat([Buffer.from([tag, ...(body.length < 128 ? [body.length] : long)]), body]);
};
const seq = (...parts: Buffer[]): Buffer => der(0x30, ...parts);
const oid = (hex: string): Buffer => der(6, Buffer.from(hex, 'hex'));
const named = (kind: string, value: string): Buffer =>
  der(0x31, seq(oid(kind), der(0x0c, Buffer.from(value))));
const day = (text: string): Buffer => der(0x17, Buffer.from(text));
const maker = generateKeyPairSync('rsa', { modulusLength: 2048 });
const DAY = 24 * 60 * 60_000;
const utc = (at: number): string => `${new Date(at).toISOString().replace(/\D/g, '').slice(2, 14)}Z`;

/** What a person chooses on Apple's page. */
export interface Choice {
  kind: string;
  /** The word that Apple puts beside the name of the maker. */
  authority: string;
  days: number;
}
export const DEVELOPER_ID: Choice = { kind: 'Developer ID Application', authority: 'G2', days: 365 };
const DISTRIBUTION: Choice = { kind: 'Apple Distribution', authority: 'G3', days: 365 };

export function certificateFor(request: string, c: Choice): { content: string; serial: string } {
  const pem = execFileSync('/usr/bin/openssl', ['req', '-pubkey', '-noout'], {
    input: request,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const key = createPublicKey(pem).export({ type: 'spki', format: 'der' });
  const serial = Buffer.concat([Buffer.from([1]), randomBytes(7)]);
  const how = seq(oid('2a864886f70d01010b'), der(5));
  const body = seq(
    ...[der(0xa0, der(2, Buffer.from([2]))), der(2, serial), how],
    seq(named('550403', 'Apple stand-in'), named('55040b', c.authority)),
    seq(day(utc(Date.now() - DAY)), day(utc(Date.now() + c.days * DAY))),
    ...[seq(named('550403', `${c.kind}: Tester (${TEAM})`), named('55040b', TEAM)), key],
  );
  const signature = der(3, Buffer.from([0]), sign('sha256', body, maker.privateKey));
  return { content: seq(body, how, signature).toString('base64'), serial: serial.toString('hex') };
}

// -- Apple

interface Kept {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
  relationships?: Record<string, { data: { id: string } | { id: string }[] }>;
}
type Refusal = [status: number, code: string, detail: string];

export class AppleStandIn {
  readonly requests: string[] = [];
  /** Which of the keys may do what, by the number of the key. */
  readonly keys = new Map<string, { publicKey: string; isAdmin: boolean; issuer: string }>();
  readonly kept: Kept[] = [
    {
      ...{ id: 'usr1', type: 'users' },
      attributes: {
        username: 'holder@example.com',
        firstName: 'A',
        lastName: 'B',
        roles: ['ACCOUNT_HOLDER'],
      },
    },
  ];
  /** What Apple says in place of making something. */
  refuses: (type: string, attributes: Record<string, unknown>) => Refusal | undefined = () => undefined;
  /** So many of the next requests get no real answer. */
  away = 0;
  /** The abilities that a person has ticked on the page. */
  ticked: string[] = [];
  /** The names that a person has put into the app group. */
  readonly grouped = new Set<string>();
  /** Apple does not call the profiles of a name invalid when it gets another ability. */
  isForgetful = false;
  isUnsigned = false;
  /** For so many looks its list does not show a certificate that it has made. */
  isSlow = 0;
  /** Its answer to a new certificate does not hold the certificate. */
  isTerse = false;
  /** Somebody else answers in its place, and calls that a success. */
  proxies: (request: string) => boolean = () => false;
  url = '';

  static async start(t: TestContext): Promise<AppleStandIn> {
    const x = new AppleStandIn();
    const server = createServer((q, a) => {
      if (x.proxies(`${q.method ?? ''} ${q.url ?? ''}`))
        return void a
          .writeHead(200, { 'content-type': 'text/html' })
          .end('<html>Welcome to this network</html>');
      void x.#answer(q).then(([status, body]) => {
        a.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    t.after(() => server.close());
    x.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return x;
  }

  key(id: string, isAdmin: boolean, issuer = ISSUER): string {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.keys.set(id, {
      ...{ isAdmin, issuer },
      publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    });
    return pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  }
  of(type: string): Kept[] {
    return this.kept.filter((k) => k.type === type);
  }
  add(type: string, attributes: Record<string, unknown>, relationships?: Kept['relationships']): Kept {
    const kept: Kept = { id: `${type}-${this.kept.length}`, type, attributes };
    if (relationships !== undefined) kept.relationships = relationships;
    this.kept.push(kept);
    return kept;
  }
  /** What a person does on Apple's page with the file that Finder shows. */
  sign(request: string, choice: Choice): Kept {
    const { content, serial } = certificateFor(request, choice);
    return this.add('certificates', {
      ...{ certificateType: 'whatever Apple calls it', certificateContent: content, serialNumber: serial },
    });
  }

  /** What a person ticks and saves on the page of a name. As Apple's help has it, its profiles end with that. */
  tick(ability: string): void {
    this.ticked.push(ability);
    this.#ended();
  }
  #ended(): void {
    if (!this.isForgetful) for (const p of this.of('profiles')) p.attributes['profileState'] = 'INVALID';
  }

  /** What a person chooses and saves beside "App Groups" on the page of one name. */
  group(id: string): void {
    this.grouped.add(id);
    for (const p of this.of('profiles'))
      if (JSON.stringify(p.relationships?.['bundleId'] ?? '').includes(`"${id}"`))
        p.attributes['profileState'] = 'INVALID';
  }

  #who(q: IncomingMessage): boolean | null {
    const [head = '', body = '', signature = ''] = (q.headers.authorization ?? '').slice(7).split('.');
    const read = (s: string): Record<string, unknown> =>
      JSON.parse(Buffer.from(s, 'base64url').toString()) as Record<string, unknown>;
    const key = this.keys.get(String(read(head)['kid']));
    if (key === undefined || read(body)['iss'] !== key.issuer) return null;
    const signed = Buffer.from(signature, 'base64url');
    const ok = verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key: key.publicKey, dsaEncoding: 'ieee-p1363' },
      signed,
    );
    return ok ? key.isAdmin : null;
  }

  #told(made: Kept): Kept {
    if (!this.isTerse) return made;
    const { certificateType, serialNumber } = made.attributes;
    return { ...made, attributes: { certificateType, serialNumber } };
  }

  async #answer(q: IncomingMessage): Promise<[number, object]> {
    const url = new URL(q.url ?? '', 'http://x');
    const path = url.pathname.replace('/v1/', '');
    this.requests.push(`${q.method ?? ''} ${path}`);
    const no = ([status, code, detail]: Refusal): [number, object] => [
      status,
      { errors: [{ code, detail }] },
    ];
    if (this.away > 0) {
      this.away--;
      return [503, {}];
    }
    const isAdmin = this.#who(q);
    if (isAdmin === null) return no([401, 'NOT_AUTHORIZED', 'unknown key']);
    if (this.isUnsigned)
      return no([403, 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED', 'A required agreement is missing']);
    // As Apple's table of roles has it: a developer sees who is on the team too, and may make nothing.
    if (!isAdmin && q.method === 'POST') return no([403, 'FORBIDDEN_ERROR', 'not for this key']);
    if (q.method === 'GET') {
      const inside = /^(\w+)\/([^/]+)\/(\w+)$/.exec(path);
      const type = inside?.[3] ?? path;
      const isHidden = type === 'certificates' && this.of(type).length > 0 && this.isSlow-- > 0;
      if (isHidden) return [200, { data: [] }];
      const points = (k: Kept, id: string): boolean =>
        Object.values(k.relationships ?? {}).some((r) => [r.data].flat().some((d) => d.id === id));
      const data = this.of(type).filter(
        (k) =>
          (inside?.[2] === undefined || points(k, inside[2])) &&
          [...url.searchParams].every(([name, value]) => {
            const field = /^filter\[(\w+)\]$/.exec(name)?.[1];
            if (field === undefined) return true;
            if (field === 'betaGroups') return points(k, value);
            // As Apple's: a part of the word is enough.
            return JSON.stringify(k.attributes[field === 'roles' ? 'roles' : field] ?? '').includes(value);
          }),
      );
      return [200, { data }];
    }
    let text = '';
    for await (const part of q) text += String(part);
    const { data } = JSON.parse(text) as { data: Kept };
    const refusal = this.refuses(data.type, data.attributes);
    if (refusal !== undefined) return no(refusal);
    if (data.type === 'certificates')
      return [
        201,
        {
          data: this.#told(
            this.sign(
              String(data.attributes['csrContent']),
              data.attributes['certificateType'] === 'DISTRIBUTION' ? DISTRIBUTION : DEVELOPER_ID,
            ),
          ),
        },
      ];
    if (data.type === 'profiles') {
      const asked = [
        ...this.of('bundleIdCapabilities').map((c) => String(c.attributes['capabilityType'])),
        ...this.ticked,
      ];
      const words =
        [
          ...(asked.includes('HEALTHKIT') ? ['com.apple.developer.healthkit'] : []),
          ...(asked.includes('USERNOTIFICATIONS_TIMESENSITIVE')
            ? ['com.apple.developer.usernotifications.time-sensitive']
            : []),
        ].join(' ') || 'none';
      const id = [data.relationships?.['bundleId']?.data ?? []].flat()[0]?.id ?? '';
      const group = this.grouped.has(id) ? '<string>group.io.github.someone.thebot</string> ' : '';
      data.attributes = {
        ...data.attributes,
        ...{ profileState: 'ACTIVE' },
        profileContent: Buffer.from(`${group}${String(data.attributes['name'])} ${words}`).toString('base64'),
      };
    }
    if (data.type === 'bundleIdCapabilities') this.#ended();
    return [201, { data: this.add(data.type, data.attributes, data.relationships) }];
  }
}

// -- GitHub, as `gh` shows it

export class GitHubStandIn {
  readonly repository: string;
  readonly calls: string[][] = [];
  readonly secrets = new Map<string, string>();
  readonly #times = new Map<string, string>();
  readonly rulesets: Record<string, unknown>[] = [];
  readonly #rooms = new Map<string, Record<string, unknown>>();
  readonly #policies = new Map<string, object[]>();
  /** GitHub takes no notice of the wish that administrators must not pass by. */
  isDeaf = false;
  /** GitHub takes no notice of the wish that a job waits. */
  isHasty = false;
  isAdmin = true;
  /** Whose runs wait for the owner. GitHub begins with this one. */
  waits = 'first_time_contributors';
  /** GitHub takes no notice of the wish that all of them wait. */
  isOpen = false;
  /** What an environment says about itself. */
  room(name: string): Record<string, unknown> {
    return { ...this.#rooms.get(name), only: this.#policies.get(name) };
  }
  /** A secret that GitHub takes and does not have afterwards. */
  loses: string | undefined;
  /** What the repository is called now. */
  now: string;
  constructor(repository = 'Someone/thebot') {
    this.repository = repository;
    this.now = repository;
  }

  readonly gh: Gh = (args, input = '') => {
    this.calls.push([...args]);
    if (args[0] === 'secret' && args[1] === 'list')
      return JSON.stringify(
        [...this.secrets.keys()]
          .filter((k) => k.startsWith(`${args[3]}/`))
          .map((k) => ({ name: k.split('/')[1], updatedAt: this.#times.get(k) })),
      );
    if (args[0] === 'secret' && args[1] === 'set') {
      if (!this.#rooms.has(args[4] ?? '')) throw new Error('no such environment');
      if (args[2] === this.loses) return '';
      this.secrets.set(`${args[4]}/${args[2]}`, input);
      this.#times.set(`${args[4]}/${args[2]}`, `after ${this.calls.length} calls`);
      return '';
    }
    const isGet = args.length === 2;
    const path = (isGet ? args[1] : args[3]) ?? '';
    const body = isGet ? {} : (JSON.parse(input) as Record<string, unknown>);
    // As GitHub's: large and small letters are one name.
    if (path.toLowerCase() === `repos/${this.repository}`.toLowerCase())
      return JSON.stringify({ full_name: this.now, permissions: { admin: this.isAdmin } });
    if (path === 'user') return JSON.stringify({ id: 7 });
    if (!path.startsWith(`repos/${this.repository}/`)) throw new Error(`another repository: ${path}`);
    const ruleset = /\/rulesets\/(\d+)$/.exec(path)?.[1];
    if (ruleset !== undefined) return JSON.stringify(this.rulesets[Number(ruleset)]);
    if (path.endsWith('/rulesets')) {
      if (!isGet) this.rulesets.push(body);
      return JSON.stringify(this.rulesets.map((r, id) => ({ id, name: r['name'] })));
    }
    if (path.endsWith('/actions/permissions/fork-pr-contributor-approval')) {
      if (!isGet && !this.isOpen) this.waits = String(body['approval_policy']);
      return isGet ? JSON.stringify({ approval_policy: this.waits }) : '';
    }
    const room = /environments\/(\w+)/.exec(path)?.[1] ?? '';
    if (path.endsWith('/deployment-branch-policies')) {
      const there = this.#policies.get(room) ?? [];
      if (!isGet) there.push(body);
      this.#policies.set(room, there);
      return JSON.stringify({ branch_policies: there });
    }
    if (!isGet) this.#rooms.set(room, body);
    const set = this.#rooms.get(room) ?? {};
    const reviewers = (set['reviewers'] as { id: number }[]).map(({ id }) => ({ reviewer: { id } }));
    return JSON.stringify({
      can_admins_bypass: this.isDeaf ? true : set['can_admins_bypass'],
      deployment_branch_policy: set['deployment_branch_policy'],
      protection_rules: [
        { type: 'required_reviewers', reviewers },
        // As GitHub does it: no wait is no rule.
        ...(set['wait_timer'] === 0 || this.isHasty
          ? []
          : [{ type: 'wait_timer', wait_timer: set['wait_timer'] }]),
      ],
    });
  };
}

// -- The login keychain

export class KeepStandIn implements Keep {
  text: string | undefined;
  /** How often macOS had to ask. */
  asked = 0;
  has(): boolean {
    return this.text !== undefined;
  }
  keep(text: string): void {
    this.text = text;
  }
  read(): string {
    this.asked++;
    return this.text ?? '';
  }
  drop(): void {
    this.text = undefined;
  }
}
