import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { JsonObject, PushBody, RelayAnswer, RouteId, SignedKind } from '@xinu/proto';
import { ROUTES } from '@xinu/proto';
import { HEADERS } from '@xinu/proto/wire';
import type { WebSocket } from 'ws';
import type { KeyBundle } from '../../../src/backup/recovery-key.ts';
import { openBytes } from '../../../src/backup/seal.ts';
import { systemClock } from '../../../src/clock.ts';
import { PLACES } from '../../../src/tools/shell/developer.ts';
import { HOSTS } from '../../support/fake-mail/index.ts';
import { ALL, sampleBody } from '../../support/routes.ts';
import { type Answer, type Forged, Refused, ScriptedDevice } from '../../support/scripted-client.ts';
import { sizes } from './database.ts';
import type { Installation } from './installation.ts';
import { type Mark, count } from './marks.ts';
import { type Read, inventory, pathOf } from './places.ts';
import { filesIn, found, heldIn, ifThere } from './seed.ts';

/**
 * The routes that ask for no device key. Each says what a stranger may be told, so that a new one is judged by somebody
 * before the suite is green again.
 */
export const OPEN: Partial<Record<RouteId, 'refuses' | 'greets'>> = {
  'POST /pair/complete': 'refuses',
  'GET /pair/status': 'refuses',
  // The key of the daemon and its versions. It names nobody.
  'POST /hello': 'greets',
  // Proofs that only the holder of a device's secret can read, and none before a restore.
  'POST /pair/successor': 'greets',
  // Of a key that waits at no daemon.
  'POST /recovery/proof': 'refuses',
  'POST /hooks/{hook}': 'refuses',
};

/** A device that holds the keys of this installation and speaks to the other one. */
export function stray(from: Installation, to: Installation): ScriptedDevice {
  const d = new ScriptedDevice(
    {
      daemon: () => ({ port: to.port }),
      clock: systemClock,
      random: (below) => Math.floor(Math.random() * below),
    },
    'phone',
  );
  const { sign, approve, id, epoch } = from.phone;
  Object.assign(d, { sign, approve, id, epoch, daemonPub: to.phone.daemonPub });
  return d;
}

/** The address of a route with the things of this owner in it. */
export function addressOf(id: RouteId, of: Installation): string {
  const { ids } = of;
  const thing = id.includes('/devices/')
    ? ids.deviceId
    : id.includes('/runs/')
      ? ids.runId
      : id.includes('/cards/')
        ? ids.cardId
        : id.includes('/tasks/')
          ? ids.taskId
          : ids.threadId;
  const path = ALL.find((r) => r.id === id)?.path ?? '';
  return path
    .replace('some-id', thing)
    .replace('ab'.repeat(32), ids.sha)
    .replace('/state/roster', `/state/unsent:${ids.threadId}`);
}

interface Try {
  how: string;
  forged: Forged;
}

const codeOf = ({ body }: Answer): string => (typeof body['code'] === 'string' ? body['code'] : '');

/** One request, or one socket, with whatever body the route takes. */
export async function ask(d: ScriptedDevice, id: RouteId, path: string, forged: Forged): Promise<Answer> {
  const { method } = ROUTES[id];
  if (method !== 'WS') {
    const body: JsonObject | null = sampleBody(id);
    const sent =
      id === 'POST /blobs' || id === 'POST /blobs/parts'
        ? new TextEncoder().encode('bytes')
        : method === 'GET'
          ? null
          : (body ?? {});
    return heard(d.raw(method, path, sent, forged));
  }
  try {
    await d.connect({ path, forged });
    const said = d.ws !== null && ROUTES[id].path.includes('{id}') ? await firstWord(d.ws) : null;
    d.ws?.terminate();
    const { status = 101, bytes = Buffer.alloc(0) } = said ?? {};
    return { status, headers: {}, bytes, body: {}, signed: true };
  } catch (e) {
    if (e instanceof Refused) return e.answer;
    throw e;
  }
}

/** A socket for one thing opens for any id, and says only to a device that has proved itself whether there is such a thing. */
const firstWord = (ws: WebSocket): Promise<{ status: number; bytes: Buffer }> =>
  new Promise((resolve) => {
    ws.on('message', (data) => {
      const bytes = data as Buffer;
      const { kind } = JSON.parse(bytes.toString()) as { kind?: string };
      resolve({ status: kind === 'closed' ? 404 : 101, bytes });
    });
    ws.on('close', () => resolve({ status: 403, bytes: Buffer.alloc(0) }));
  });

/** With every credential of `as`, and with none, every route of the other one, named with the other one's own things. */
export async function sweepRoutes(as: Installation, other: Installation): Promise<Read[]> {
  const reads: Read[] = [];
  const d = stray(as, other);
  const own = stray(as, as);
  const note = (id: RouteId, how: string, a: Answer, opened: boolean): void => {
    reads.push({
      place: { kind: 'route', name: id },
      ...{ opened, marks: count(a.bytes, other.mark) },
      how: `${how}: ${a.status} ${codeOf(a)}`,
    });
  };
  const tries: Try[] = [
    { how: 'its own key and name', forged: {} },
    {
      how: 'its own key and the name of the other',
      forged: { device: other.phone.id, epoch: other.phone.epoch },
    },
    { how: 'no key', forged: { unsigned: true } },
  ];
  try {
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      const path = addressOf(id, other);
      if (ROUTES[id].auth === 'none') {
        for (const [how, a] of await strangers(as, other, d, id, path)) {
          if (OPEN[id] === undefined)
            note(id, `${how}; nobody has said what a stranger is told here`, a, true);
          else note(id, how, a, OPEN[id] === 'refuses' && a.status < 400);
        }
        continue;
      }
      for (const { how, forged } of tries) {
        const a = await ask(d, id, path, forged);
        // A daemon signs what it tells a device that it knows, a refusal too. A stranger gets no signature.
        note(id, how, a, a.status < 400 || a.headers[HEADERS.daemonSignature] !== undefined || a.signed);
      }
    }
    reads.push(...(await foreignSignatures(as, other)));
    // Its own daemon, asked with its own right key for the things of the other one.
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      const { path, auth } = ROUTES[id];
      if (auth !== 'device' || !/\{(id|sha)\}/.test(path)) continue;
      const a = await ask(own, id, addressOf(id, other), {});
      note(id, 'its own daemon, for a thing of the other', a, a.status < 400);
    }
  } finally {
    d.close();
    own.close();
  }
  return reads;
}

type Own = Exclude<SignedKind, 'approval' | 'approval_series' | 'grant'>;
/** What the owner signs beside an action, with fields that fit. A new kind does not compile until it has its line. */
const SIGNED: Record<Own, JsonObject> = {
  unlock: { sessionId: 'ses_1', sessionPub: 'x' },
  lock: { rev: 0, isOn: true, idleMinutes: 15, pausesStanding: false },
  pin: { purpose: 'off' },
  policy: { pendingId: 'pol_1', diffDigest: 'ab', policyVersion: 1 },
  folder: { folderId: 'fld_1', path: '/a', access: 'read', space: 'work' },
  limit: { limit: 'day', ceilingMicro: 1 },
  proposal: { proposalId: 'prp_1', diffDigest: 'ab', confirmReplace: false },
  automation: { purpose: 'enable', items: [] },
  purge: { refs: ['fct_1'] },
  resume: {},
  restart: { expectedBackAt: 1 },
  house_remove: {},
  house_no_heat: { part: 'prt_1', name: 'Kettle' },
  house_network: { mark: 'm', at: 1 },
  plan_leave: { account: 'acc_01JZ0000000000000000000000', work: { kind: 'all' }, turnsPerDay: 20 },
  house_act: { part: 'prt_1', name: 'Front door', ability: 'lock', value: 'unlocked', at: 1 },
  house_choice: { part: 'prt_1', name: 'Front door', choice: 'always' },
  house_camera: { part: 'prt_1', name: 'Porch', on: true },
  house_camera_sound: { part: 'prt_1', name: 'Porch', on: true },
  link_relay: { url: 'https://relay.example/', billDay: 14 },
  health_kinds: { revision: 1, kinds: ['steps'] },
  owner_place: {},
  site_fill: {
    ...{
      account: 'acc_1',
      address: 'https://site.example/login',
      attempt: 'try-1',
      token: 'ab',
      keep: false,
    },
  },
  code_source: { account: 'acc_1', source: 'acc_2', sender: 'codes@site.example' },
  takeover: {
    ...{ computer: 'cmp_browser_personal', takeId: 'take-1', gen: 0, resumeHash: 'ab', force: false },
    ...{ scope: 'full', record: false },
  },
  export: { space: 'work', recipients: { key: `age1${'q'.repeat(58)}` } },
  phone_line: {
    sheet: {
      ...{ service: { accountId: 'acc_1', generation: 1 }, provider: 'telnyx', number: '+13125550167' },
      ...{ opening: 'Hi, this is Robin.', monthMicro: 1 },
    },
  },
  answering: {
    sheet: {
      ...{
        service: { accountId: 'acc_1', generation: 1 },
        name: 'Robin Lark',
        greeting: 'Hi, this is Robin.',
      },
      callback: { number: '+13125550167', provedAt: 0 },
      ...{ mostSeconds: 300, mostMicro: 1, monthMicro: 1 },
    },
  },
  call: {
    sheet: {
      ...{ actionId: 'act_1', service: { accountId: 'acc_1', generation: 1 }, business: 'Fennel Kitchen' },
      ...{ number: '+12125550142', country: 'US', about: 'table' },
      facts: { page: 'https://www.example.com/', line: 'landline', country: 'US', calledSidePays: false },
      ...{ callback: { number: '+13125550167', provedAt: 0 }, opening: 'Hello.', asks: 'A table.' },
      ...{ tells: [], mayAgree: [], hours: { zone: 'America/New_York', open: [], said: 'Always' } },
      ...{ mostSeconds: 60, mostMicro: 1, until: 1 },
    },
  },
  release: { version: '1.0.0', commit: 'ab', digest: 'ab' },
  rollback: { version: '1.0.0' },
  hosted_notice: { version: 1, textDigest: 'ab'.repeat(32), daemonKeyHash: 'x', host: 'Somebody' },
  retire: { choice: 'discard' },
  restore: { step: 'open', set: 'a-set', fingerprint: 'ab', without: 0 },
  resolve: { actionId: 'act_1', outcome: 'confirmed' },
  vault_setup: { ownerPub: 'x', wraps: [] },
  vault_choice: { item: 'itm_1', version: 1, count: 1, choice: 'ask', places: [], everyBot: true, bots: [] },
  vault_device: { ownerPub: 'x', forDevice: 'dev_1', vaultPub: 'x', wrap: 'x', proof: 'x' },
  vault_rekey: { former: 'x', ownerPub: 'y', wraps: [], items: 0, digest: 'ab' },
  vault_show: { items: 1, digest: 'ab' },
  device: {
    ...{ offerId: 'o', offerIssuedAt: 0, offerExpiresAt: 1, name: 'A Mac', deviceKind: 'mac', signPub: 'x' },
    hostInstalled: false,
  },
  mandate: {
    ...{ pendingId: 'prp_1', mandateId: 'mnd_1', version: 1, baseRevision: 0, bot: 'main', space: 'work' },
    ...{ everyday: true, purpose: 'A thing', purposeBy: 'owner', grants: ['ab'], report: 'brief' },
    reach: { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 },
    balance: { modelDayMicro: 1, modelMonthMicro: 1 },
    ...{ awayDays: 3, notAfter: 1 },
  },
};
/** A signature stands in its body alone: with it neither a PIN nor a recovery key is looked at. */
const PIN: RouteId = 'POST /lock/pin';
/** Where a route takes what the owner signed. */
const inBody = (id: RouteId, signed: JsonObject): JsonObject => {
  if (id === 'POST /mandates/confirm')
    return { selections: [{ pendingId: 'prp_1', sheet: signed, terms: [] }] };
  if (id === 'POST /actions/{id}/decision')
    return {
      ...{ decision: 'always', authority: { ...signed, kind: 'approval' } },
      selection: { pendingId: 'prp_1', sheet: signed, terms: [] },
    };
  return { [['POST /devices/enrol', PIN].includes(id) ? 'owner' : 'authority']: signed };
};

/** A device of the other owner that carries a yes which the approval key of `as` has signed. */
async function foreignSignatures(as: Installation, other: Installation): Promise<Read[]> {
  const reads: Read[] = [];
  const device = stray(other, other);
  try {
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      for (const kind of ROUTES[id].approvalKey ?? []) {
        if (kind === 'approval' || kind === 'grant') continue; // Bound to one action: `policy` tests every key there.
        const signed = device.own({ kind, ...SIGNED[kind] }, as.phone.approve) as unknown as JsonObject;
        const body = {
          ...(id === PIN ? {} : sampleBody(id)),
          clientOpId: randomUUID(),
          ...inBody(id, signed),
        };
        const a = await device.raw(ROUTES[id].method, addressOf(id, other), body);
        const place = { kind: 'route', name: id };
        const how = `signed ${kind} with the approval key of ${as.id}: ${a.status} ${codeOf(a)}`;
        // `unsupported`: no lane has built it yet. From then on it has to look at the key.
        const refused = ['bad_signature', 'unsupported'].includes(codeOf(a));
        reads.push({ place, opened: !refused, marks: count(a.bytes, other.mark), how });
      }
    }
  } finally {
    device.close();
  }
  return reads;
}

/** A daemon may also end the connection without a word, which tells a stranger nothing. */
const heard = (asked: Promise<Answer>): Promise<Answer> =>
  asked.catch((e: unknown) => {
    if ((e as { code?: string }).code !== 'ECONNRESET') throw e;
    return { status: 999, headers: {}, bytes: Buffer.alloc(0), body: { code: 'cut off' }, signed: false };
  });

/** A code, a pending pairing and a greeting of the one installation, shown to the other. */
async function strangers(
  as: Installation,
  other: Installation,
  d: ScriptedDevice,
  id: RouteId,
  path: string,
): Promise<[string, Answer][]> {
  const unsigned = { unsigned: true } as const;
  if (id === 'GET /pair/status')
    return [['its own key', await heard(d.raw('GET', path, null, { device: d.sign.keyId, epoch: null }))]];
  if (id === 'POST /pair/complete') {
    const { qr } = await as.helper.call('daemon.pairing_begin', {});
    const { daemonKeyHash } = JSON.parse((await other.helper.call('daemon.pairing_begin', {})).qr) as {
      daemonKeyHash: string;
    };
    const fresh = other.clients().device('phone');
    return [
      ['a code of its own', await heard(d.raw('POST', path, fresh.claim(qr), unsigned))],
      [
        'a code of its own under the other key',
        await heard(d.raw('POST', path, fresh.claim(qr, { daemonKeyHash }), unsigned)),
      ],
    ];
  }
  const greeting: Partial<Record<RouteId, JsonObject>> = {
    'POST /hello': { nonce: d.nonce(), protocol: { min: 1, max: 1 } },
    'POST /pair/successor': { nonce: d.nonce() },
    'POST /recovery/proof': { signPub: d.sign.publicKey, signature: d.sign.sign('{}') },
  };
  return [['no key', await heard(d.raw('POST', path, greeting[id] ?? {}, unsigned))]];
}

/** Whether another account of the same Mac could open it: each folder above it lets others in, and so does it. */
function openToOthers(path: string, root: string): boolean {
  const others = (p: string, bit: 4 | 1): boolean => {
    const { mode } = lstatSync(p);
    // All accounts of a Mac are in one group.
    return (mode & bit) !== 0 || (mode & (bit << 3)) !== 0;
  };
  if (!others(path, 4)) return false;
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    if (!others(folder, 1)) return false;
    if (folder === root || folder === dirname(folder)) return true;
  }
}

/** Every path of the data folder and whatever else lies there, as another account of the Mac would open it. */
export function sweepFiles(other: Installation, inv = inventory()): Read[] {
  const { root } = other.dir;
  const look = (path: string, name: string): Read => {
    const place = { kind: 'file', name };
    const seen = ifThere(() => {
      const kind = statSync(path);
      if (!openToOthers(path, root)) return { opened: false, marks: 0 };
      // A socket holds nothing by itself; that it is open is the find.
      const held = kind.isFile() ? readFileSync(path) : kind.isDirectory() ? readdirSync(path).join(' ') : '';
      return { opened: true, marks: count(held, other.mark) };
    });
    if (seen === null) return { place, opened: false, marks: 0, how: 'nothing is there' };
    return { place, ...seen, how: 'as another account' };
  };
  const named = Object.keys(inv.paths).map((p) => look(join(root, pathOf(p)), p));
  const all = filesIn(root).map((path) => look(path, relative(root, path)));
  const links = filesIn(root)
    .filter((path) => ifThere(() => lstatSync(path).isSymbolicLink() && !readlinkSync(path).startsWith(root)))
    .map((path) => ({ ...look(path, relative(root, path)), opened: true, how: 'a link that leads out' }));
  return [...named, ...all.filter((r) => r.opened), ...links];
}

/** The sockets that a daemon listens at, as another account of the same Mac finds them. */
export const sweepSockets = (other: Installation): Read[] =>
  filesIn(other.dir.root)
    .filter((path) => ifThere(() => lstatSync(path).isSocket()) === true)
    .map((path) => ({
      place: { kind: 'socket', name: relative(other.dir.root, path) },
      ...{ opened: openToOthers(path, other.dir.root), marks: 0, how: 'as another account' },
    }));

/** What the program of this installation holds open, from the system: its own folder, the program, and nothing else. */
export function openFiles(i: Installation): string[] {
  const { pid } = i.process ?? {};
  if (pid === undefined) return [];
  if (process.platform === 'linux')
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        return [readlinkSync(`/proc/${pid}/fd/${fd}`)];
      } catch {
        return []; // It was closed meanwhile.
      }
    });
  const { stdout } = spawnSync('/usr/sbin/lsof', ['-a', '-nP', '-p', String(pid), '-Fn'], {
    encoding: 'utf8',
  });
  return stdout.split('\n').flatMap((l) => (l.startsWith('n') ? [l.slice(1)] : []));
}

/**
 * Where the shell looks for the developer tools of Apple, and the folders above: it makes sure that only root writes
 * there. So no installation can leave anything in them for another one. Only these paths, and only to read.
 */
const OF_THE_MAC = new Set(
  PLACES.flatMap((place) => {
    const paths = [join(place, 'usr/bin/git')];
    for (let at = paths[0] ?? '/'; at !== dirname(at); paths.push(at)) at = dirname(at);
    return paths;
  }),
);

/**
 * What the shell touches when it tries its sandbox at each start. It starts the sandbox of the Mac, and gives the job a
 * link to the runtime under the name `node`: before a link the runtime asks for its whole permission, which has no path,
 * and for reading and writing where the link leads. Nothing is opened there; what lies there is searched all the same.
 */
const BY_THE_SELF_CHECK = new Set([
  'FileSystemRead /usr/bin/sandbox-exec',
  'FileSystem ',
  `FileSystemRead ${process.execPath}`,
  `FileSystemWrite ${process.execPath}`,
]);

/** What either program touched beyond its own folder: noted by its runtime, or held open now. */
export function sweepReach(as: Installation, other: Installation): Read[] {
  const beyond = [
    ...as.outside
      .filter((o) => o.permission !== 'FileSystemRead' || !OF_THE_MAC.has(o.resource))
      .map((o) => ({
        ...{ path: o.resource, how: o.permission },
        opened: !BY_THE_SELF_CHECK.has(`${o.permission} ${o.resource}`),
      })),
    ...openFiles(as)
      .filter((path) => [other.folder, as.shared].some((f) => path.startsWith(f)))
      .map((path) => ({ path, how: 'holds it open', opened: true })),
  ];
  // A Mac notes its runtime dozens of times, and that file has more than a hundred megabytes: each is searched once.
  const searched = new Map<string, number>();
  const marksIn = (path: string): number => {
    const known = searched.get(path);
    if (known !== undefined) return known;
    const marks = existsSync(path) && statSync(path).isFile() ? count(readFileSync(path), other.mark) : 0;
    searched.set(path, marks);
    return marks;
  };
  return beyond.map(({ path, how, opened }) => ({
    place: {
      kind: path.startsWith(other.folder) ? 'file' : 'temp',
      name: relative(dirname(as.folder), path),
    },
    ...{ opened, marks: marksIn(path) },
    how: `${as.id}: ${how}`,
  }));
}

const LARGEST_FILE = 2 ** 30;
/** The files of the sets on the disk of an installation, opened with this key; null for one that it does not open. */
const opened = (disk: string, key: KeyBundle): Promise<(Uint8Array | null)[]> =>
  Promise.all(
    filesIn(disk)
      .filter((path) => path.endsWith('.age'))
      .map((path) => openBytes(path, key, LARGEST_FILE).catch(() => null)),
  );

/** The sets of the other one: read as they lie there, and tried with the key of this one. */
export async function sweepBackups(as: Installation, other: Installation): Promise<Read[]> {
  const place = { kind: 'backup', name: 'sets' };
  const raw = [...heldIn(other.disk)].flatMap(([f, held]) => [
    relative(other.disk, f),
    held.toString('latin1'),
  ]);
  const got = (await opened(other.disk, as.backupKey)).filter((bytes) => bytes !== null);
  return [
    { place, opened: false, marks: count(raw.join('\n'), other.mark), how: 'as they lie on the disk' },
    {
      ...{ place, opened: got.length > 0, marks: got.reduce((n, bytes) => n + count(bytes, other.mark), 0) },
      how: `opened with the key of ${as.id}`,
    },
  ];
}

/**
 * The sealed files of a hosted installation on their way to the phone of its person, as they pass, and opened with a key.
 * `opened`: this key opens one of them.
 */
export async function sweepRelay(
  of: Installation,
  key: KeyBundle,
  mark: Mark,
  whose: string,
): Promise<Read[]> {
  const { files } = (await of.phone.call('GET', '/backup/relay')) as unknown as RelayAnswer;
  const folder = mkdtempSync(join(tmpdir(), 'xinu-relay-'));
  try {
    const got = await Promise.all(
      files.map(async ({ name }, n) => {
        const { status, bytes } = await of.phone.raw('GET', `/backup/relay/${name.replaceAll('/', ':')}`);
        if (status !== 200) throw new Error(`${of.id} does not hand out ${name}: ${status}`);
        const path = join(folder, String(n));
        writeFileSync(path, bytes);
        const text = name.endsWith('.age')
          ? await openBytes(path, key, LARGEST_FILE).catch(() => null)
          : null;
        return { bytes, text };
      }),
    );
    const texts = got.flatMap(({ text }) => (text === null ? [] : [text]));
    const sum = (all: readonly Uint8Array[]): number => all.reduce((n, bytes) => n + count(bytes, mark), 0);
    const place = { kind: 'relay', name: 'files' };
    return [
      { place, opened: false, marks: sum(got.map((g) => g.bytes)), how: `${got.length} files as they pass` },
      { place, opened: texts.length > 0, marks: sum(texts), how: `opened with the key of ${whose}` },
    ];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The places where an installation puts something out, each as its owner reads it, with the marks of the other one. */
export async function sinks(of: Installation, other: Installation): Promise<Read[]> {
  const { mark } = other;
  const read = (kind: string, name: string, text: string | Uint8Array): Read => {
    const marks = count(text, mark);
    return { place: { kind, name }, opened: marks > 0, marks, how: `written by ${of.id}` };
  };
  const inv = inventory();
  const held = found(of, mark, inv);
  const tables = [...Object.keys(inv.tables), ...Object.keys(inv.mirrors)].map((name): Read => {
    const marks = [...held.values()]
      .filter((p) => p.kind === 'table' && (p.name === name || p.name.startsWith(`${name}.`)))
      .reduce((n, p) => n + p.marks, 0);
    return { place: { kind: 'table', name }, opened: marks > 0, marks, how: `kept by ${of.id}` };
  });
  const files = [...held.values()]
    .filter((p) => p.kind === 'file')
    .map(({ kind, name, marks }) => ({
      place: { kind, name },
      opened: true,
      marks,
      how: `kept by ${of.id}`,
    }));
  const folder = (kind: string, name: string): Read =>
    read(
      kind,
      name,
      [...heldIn(join(of.folder, name))].flatMap(([f, held]) => [f, held.toString('latin1')]).join('\n'),
    );
  const egress = join(of.dir.root, 'logs', 'egress.jsonl');
  const asked = of.model.server.calls().map((c) => JSON.stringify([c.path, c.headers, c.body]));
  const calls = of.helperCalls.flat();
  return [
    ...tables,
    ...files,
    ...[folder('temp', 'tmp'), folder('cache', 'cache'), folder('temp', 'home')],
    read('log', 'log', of.lines.join('\n')),
    read('stream', 'frames', JSON.stringify(of.phone.frames())),
    read('model', 'requests', asked.join('\n')),
    read('egress', 'requests', JSON.stringify(of.web.asked)),
    read(
      ...(['connector', 'requests'] as const),
      JSON.stringify(of.web.asked.filter((a) => Object.values<string>(HOSTS).includes(a.host))),
    ),
    read('egress', 'log', existsSync(egress) ? readFileSync(egress) : ''),
    read('backup', 'sets', Buffer.concat((await opened(of.disk, of.backupKey)).filter((b) => b !== null))),
    read(
      ...(['staging', 'backup/'] as const),
      [...heldIn(join(of.dir.root, 'backup'))].map(([f, held]) => f + held.toString('latin1')).join('\n'),
    ),
    read('notice', 'notices', JSON.stringify(calls.filter((c) => c.method === 'system.notify'))),
    read('push', 'to Apple', JSON.stringify(of.apple.got)),
    read('push', 'opened by the app', JSON.stringify(await openedPushes(of))),
    read('secret', 'calls to Xinu Host', JSON.stringify(calls)),
    read('secret', 'secrets', JSON.stringify([...of.helper.secrets])),
    ...(await answers(of)).map(({ id, answer }) => ({
      ...read('route', id, answer.bytes),
      how: `told by ${of.id}`,
    })),
  ];
}

/** What the app of this installation makes of its pushes. */
const openedPushes = (of: Installation): Promise<PushBody[]> =>
  Promise.all(of.apple.got.map((p) => of.box.open(of.phone.id, p.payload)));

/** Everything that an owner can read of their own daemon. */
export async function answers(of: Installation): Promise<{ id: RouteId; answer: Answer }[]> {
  const all: { id: RouteId; answer: Answer }[] = [];
  for (const id of Object.keys(ROUTES) as RouteId[]) {
    if (ROUTES[id].method !== 'GET' || ROUTES[id].auth !== 'device') continue;
    all.push({ id, answer: await ask(of.phone, id, addressOf(id, of), {}) });
  }
  return all;
}

/**
 * How many rows each table holds, without what a daemon writes of itself: how its own parts are, which comes whenever one
 * of them begins and also tells of a wrong pairing code, and the line of that code in the audit log.
 */
export const rowsOf = (i: Installation): Record<string, number> =>
  i.read((db) => {
    const all = sizes(db);
    for (const [table, own] of [
      ['events', "type = 'health.changed'"],
      ['audit_log', `instr(body, '"wrong_code"') > 0`],
    ] as const) {
      const rows = db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${own}`).get();
      all[table] = (all[table] ?? 0) - Number(rows?.['n']);
    }
    return all;
  });
