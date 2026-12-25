import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { type IncomingMessage, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Gh } from '../../src/owner-setup/github.ts';

export const TEAM = 'TEAM000001';
export const ISSUER = '11111111-2222-3333-4444-555555555555';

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

export function certificateFor(request: string, kind: string): { content: string; serial: string } {
  const pem = execFileSync('/usr/bin/openssl', ['req', '-pubkey', '-noout'], {
    input: request,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const key = createPublicKey(pem).export({ type: 'spki', format: 'der' });
  const serial = Buffer.concat([Buffer.from([1]), randomBytes(7)]);
  const how = seq(oid('2a864886f70d01010b'), der(5));
  const body = seq(
    ...[der(0xa0, der(2, Buffer.from([2]))), der(2, serial), how, seq(named('550403', 'Apple stand-in'))],
    seq(day('260101000000Z'), day('360101000000Z')),
    ...[seq(named('550403', `${kind}: Tester (${TEAM})`), named('55040b', TEAM)), key],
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
  readonly keys = new Map<string, { publicKey: string; isAdmin: boolean }>();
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
  /** The abilities that a person has ticked on the page. */
  ticked: string[] = [];
  url = '';

  static async start(t: TestContext): Promise<AppleStandIn> {
    const x = new AppleStandIn();
    const server = createServer((q, a) => {
      void x.#answer(q).then(([status, body]) => {
        a.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    t.after(() => server.close());
    x.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return x;
  }

  key(id: string, isAdmin: boolean): string {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.keys.set(id, {
      isAdmin,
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
  sign(request: string, type: string): Kept {
    const { content, serial } = certificateFor(request, type);
    return this.add('certificates', {
      ...{ certificateType: type, certificateContent: content, serialNumber: serial },
    });
  }

  #who(q: IncomingMessage): boolean | null {
    const [head = '', body = '', signature = ''] = (q.headers.authorization ?? '').slice(7).split('.');
    const read = (s: string): Record<string, unknown> =>
      JSON.parse(Buffer.from(s, 'base64url').toString()) as Record<string, unknown>;
    const key = this.keys.get(String(read(head)['kid']));
    if (key === undefined || read(body)['iss'] !== ISSUER) return null;
    const signed = Buffer.from(signature, 'base64url');
    const ok = verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key: key.publicKey, dsaEncoding: 'ieee-p1363' },
      signed,
    );
    return ok ? key.isAdmin : null;
  }

  async #answer(q: IncomingMessage): Promise<[number, object]> {
    const url = new URL(q.url ?? '', 'http://x');
    const path = url.pathname.replace('/v1/', '');
    this.requests.push(`${q.method ?? ''} ${path}`);
    const no = ([status, code, detail]: Refusal): [number, object] => [
      status,
      { errors: [{ code, detail }] },
    ];
    const isAdmin = this.#who(q);
    if (isAdmin === null) return no([401, 'NOT_AUTHORIZED', 'unknown key']);
    if (!isAdmin && path !== 'apps') return no([403, 'FORBIDDEN_ERROR', 'not for this key']);
    if (q.method === 'GET') {
      const inside = /^(\w+)\/([^/]+)\/(\w+)$/.exec(path);
      const type = inside?.[3] ?? path;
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
          data: this.sign(String(data.attributes['csrContent']), String(data.attributes['certificateType'])),
        },
      ];
    if (data.type === 'profiles') {
      const asked = [
        ...this.of('bundleIdCapabilities').map((c) => String(c.attributes['capabilityType'])),
        ...this.ticked,
      ];
      const words = asked.includes('USERNOTIFICATIONS_TIMESENSITIVE')
        ? 'com.apple.developer.usernotifications.time-sensitive'
        : 'none';
      data.attributes = {
        ...data.attributes,
        ...{ profileState: 'ACTIVE' },
        profileContent: Buffer.from(`${String(data.attributes['name'])} ${words}`).toString('base64'),
      };
    }
    return [201, { data: this.add(data.type, data.attributes, data.relationships) }];
  }
}

// -- GitHub, as `gh` shows it

export class GitHubStandIn {
  readonly calls: string[][] = [];
  readonly secrets = new Map<string, string>();
  readonly rulesets: { name: string }[] = [];
  readonly #rooms = new Map<string, Record<string, unknown>>();
  readonly #policies = new Map<string, object[]>();
  /** GitHub takes no notice of the wish that administrators must not pass by. */
  isDeaf = false;
  isAdmin = true;

  readonly gh: Gh = (args, input = '') => {
    this.calls.push([...args]);
    if (args[0] === 'secret' && args[1] === 'list')
      return JSON.stringify(
        [...this.secrets.keys()]
          .filter((k) => k.startsWith(`${args[3]}/`))
          .map((k) => ({ name: k.split('/')[1] })),
      );
    if (args[0] === 'secret' && args[1] === 'set') {
      if (!this.#rooms.has(args[4] ?? '')) throw new Error('no such environment');
      this.secrets.set(`${args[4]}/${args[2]}`, input);
      return '';
    }
    const isGet = args.length === 2;
    const path = (isGet ? args[1] : args[3]) ?? '';
    const body = isGet ? {} : (JSON.parse(input) as Record<string, unknown>);
    if (path === 'repos/{owner}/{repo}')
      return JSON.stringify({ full_name: 'Someone/thebot', permissions: { admin: this.isAdmin } });
    if (path === 'user') return JSON.stringify({ id: 7 });
    if (path.endsWith('/rulesets')) {
      if (!isGet) this.rulesets.push(body as { name: string });
      return JSON.stringify(this.rulesets);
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
      protection_rules: [{ type: 'required_reviewers', reviewers }],
    });
  };
}
