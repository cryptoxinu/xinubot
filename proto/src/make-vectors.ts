import { type KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Json, JsonObject, PairingOffer } from '../gen/ts/index.ts';
import {
  canonicalJson,
  hostTag,
  namesItsTerms,
  offerProofText,
  resumeProof,
  sha256Hex,
  successorProof,
} from './signing.ts';

/** One case of `proto/vectors/signing-v1.json`. */
export interface Vector {
  name: string;
  type: string;
  /** The value, or a string with the text exactly as it was received. */
  input: Json;
  /** What is signed or hashed. For an offer that is every field but `proof`. */
  canonical: string;
  sha256: string;
  publicKey?: string;
  /** For a `HostTag`, the tag. For a `SuccessorProof`, the proof. */
  signature?: string;
  valid: boolean;
  why?: string;
}

const FILE = join(import.meta.dirname, '..', 'vectors', 'signing-v1.json');

// Both keys live in this process only.
const signer = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });

function pointOf(key: KeyObject): string {
  const { x = '', y = '' } = key.export({ format: 'jwk' });
  const parts = [Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
  return Buffer.concat(parts).toString('base64url');
}

const publicKey = pointOf(signer.publicKey);
const otherKey = pointOf(other.publicKey);
const signed = (text: string): string =>
  sign('sha256', Buffer.from(text), { key: signer.privateKey, dsaEncoding: 'ieee-p1363' }).toString(
    'base64url',
  );

const id = (prefix: string, n = 0): string => `${prefix}_01JZ000000000000000000000${n}`;
const digest = (text: string): string => sha256Hex(text);
const NOW = 1_800_000_000;
const NONCE = 'nonce-for-tests-only';

const cases: Vector[] = [];

function hashed(name: string, type: string, input: JsonObject): void {
  const canonical = canonicalJson(input);
  cases.push({ name, type, input, canonical, sha256: sha256Hex(canonical), valid: true });
}

function good(name: string, type: string, input: JsonObject): void {
  const canonical = canonicalJson(input);
  const signature = signed(canonical);
  cases.push({
    name,
    type,
    input,
    canonical,
    sha256: sha256Hex(canonical),
    publicKey,
    signature,
    valid: true,
  });
}

/** The signature fits the received text, so only the check of its form can refuse it, unless `over` is another text. */
function bad(name: string, type: string, input: Json, why: string, over?: string, key = publicKey): void {
  const text = typeof input === 'string' ? input : canonicalJson(input);
  const canonical = canonicalJson(JSON.parse(text) as Json);
  const signature = signed(over ?? text);
  const sha256 = sha256Hex(canonical);
  cases.push({ name, type, input, canonical, sha256, publicKey: key, signature, valid: false, why });
}

const action = (tool: string, operation: string, target: JsonObject, extra: JsonObject = {}): JsonObject => ({
  v: 1,
  tool,
  operation,
  bot: 'helper',
  space: 'personal',
  machine: 'host',
  binding: 3,
  target,
  payloadSha256: digest('The text of the message.'),
  ...extra,
});
const attachment = { name: 'notes.pdf', sha256: digest('notes') };
const mail: JsonObject = {
  channel: 'mail',
  account: id('acc'),
  to: ['ana@example.com'],
  cc: [],
  bcc: [],
  subject: 'Dinner on Friday',
  replyTo: { threadId: 'thread-1', messageId: 'message-1' },
  attachments: [attachment],
};
hashed('action, mail', 'ActionContent', action('mail', 'send', mail));
hashed(
  'action, slack',
  'ActionContent',
  action('slack', 'send', {
    channel: 'slack',
    account: id('acc', 1),
    conversation: 'conversation-1',
    threadTs: '1800000000.000100',
    audienceDigest: digest('audience'),
    attachments: [],
  }),
);
hashed(
  'action, text',
  'ActionContent',
  action('messages', 'send', {
    channel: 'text',
    account: id('acc', 2),
    chat: 'chat-1',
    participants: ['sam@example.com', 'kim@example.com'],
    membersDigest: digest('members'),
    attachments: [],
  }),
);
hashed(
  'action, form on a site',
  'ActionContent',
  action(
    'errand',
    'submit',
    { kind: 'site', origin: 'https://forms.example.com', formKey: 'form-1' },
    { binding: 0 },
  ),
);
hashed(
  'action, shell command',
  'ActionContent',
  action('shell', 'run', { command: ['git', 'status', '--short'], cwd: '/work/notes' }, { binding: 0 }),
);
hashed(
  'action, file write',
  'ActionContent',
  action('files', 'write', { path: '/work/notes/today.md', baseSha256: digest('before') }, { binding: 0 }),
);
hashed(
  'action, text of many scripts',
  'ActionContent',
  action('mail', 'send', {
    ...mail,
    subject: 'שלום \u200fעולם\u200e, 日本語, Привет, e\u0301 and \u00e9, 👩‍🚀',
    attachments: [],
  }),
);
hashed(
  'action, keys in the order of their UTF-16 units',
  'ActionContent',
  action('files', 'write', { '\ufb33': 1, '\u{1f600}': 2, '\u00f6': 3, 'e\u0301': 5, '1': 6, '': 7 }),
);
hashed(
  'action, every escape',
  'ActionContent',
  action('shell', 'run', {
    command: ['"\\/\b\t\n\f\r\u0000\u001f\u007f\u2028\u2029'],
    list: [],
    object: {},
    values: [null, true, false, 0, -1],
  }),
);
hashed(
  'action, largest safe integers',
  'ActionContent',
  action('files', 'write', { least: Number.MIN_SAFE_INTEGER }, { binding: Number.MAX_SAFE_INTEGER }),
);

const approval = (extra: JsonObject = {}): JsonObject => ({
  v: 1,
  kind: 'approval',
  actionId: id('act'),
  digest: digest('action'),
  decision: 'once',
  expiresAt: NOW + 600,
  epoch: NOW,
  policyVersion: 7,
  deviceId: id('dev'),
  nonce: NONCE,
  ...extra,
});
for (const decision of ['once', 'task', 'always', 'never']) {
  good(`approval, ${decision}`, 'ApprovalBody', approval({ decision }));
}
good(
  'approval, despite an earlier send',
  'ApprovalBody',
  approval({ despite: [id('act', 1), id('act', 2)] }),
);
good('approval, empty list', 'ApprovalBody', approval({ despite: [] }));
good('approval, largest safe integer', 'ApprovalBody', approval({ expiresAt: Number.MAX_SAFE_INTEGER }));

const series = (extra: JsonObject = {}): JsonObject => ({
  v: 1,
  kind: 'approval_series',
  seriesId: 'series-1',
  members: [1, 2, 3].map((n) => ({ actionId: id('act', n), digest: digest(`action ${n}`) })),
  decision: 'once',
  expiresAt: NOW + 600,
  epoch: NOW,
  policyVersion: 7,
  deviceId: id('dev'),
  nonce: NONCE,
  ...extra,
});
good('series, three in their order', 'SeriesApprovalBody', series());
good('series, despite an earlier send', 'SeriesApprovalBody', series({ despite: [id('act', 9)] }));

const grant = (extra: JsonObject = {}): JsonObject => ({
  v: 1,
  kind: 'grant',
  grantId: id('grt'),
  tool: 'mail',
  operation: 'send',
  subject: { kind: 'contact', account: id('acc'), handle: 'ana@example.com' },
  binding: 3,
  bot: 'helper',
  space: 'personal',
  coversTainted: false,
  coversDisclosure: false,
  scope: 'standing',
  issuedAt: NOW,
  notAfter: NOW + 86_400,
  epoch: NOW,
  deviceId: id('dev'),
  nonce: NONCE,
  ...extra,
});
good('grant, standing', 'GrantBody', grant());
good(
  'grant, task',
  'GrantBody',
  grant({
    scope: 'task',
    runId: id('run'),
    maxUses: 5,
    tool: 'shell',
    operation: 'run',
    subject: { kind: 'command', prefix: ['git', 'status'] },
  }),
);
good(
  'grant, with a code source',
  'GrantBody',
  grant({
    tool: 'browser',
    operation: 'sign_in',
    subject: { kind: 'site', origin: 'https://example.com' },
    codeSource: id('acc', 1),
  }),
);
good(
  'grant, for a tool of a server as it is now',
  'GrantBody',
  grant({
    tool: 'mcp:tasks:make_task',
    operation: 'call',
    subject: { kind: 'account', account: id('acc') },
    toolDigest: 'ab'.repeat(32),
  }),
);

const owner = (kind: string, fields: JsonObject = {}): JsonObject => ({
  v: 1,
  kind,
  expiresAt: NOW + 600,
  epoch: NOW,
  deviceId: id('dev'),
  nonce: NONCE,
  ...fields,
});
const automation = (slug: string): JsonObject => ({ bot: 'helper', slug, version: 2, digest: digest(slug) });
const device = (extra: JsonObject = {}): JsonObject =>
  owner('device', {
    offerId: 'offer-1',
    offerIssuedAt: NOW,
    offerExpiresAt: NOW + 300,
    name: 'Kitchen Mac',
    deviceKind: 'mac',
    signPub: publicKey,
    hostInstalled: false,
    ...extra,
  });
good(
  'owner, policy',
  'OwnerBody',
  owner('policy', {
    pendingId: 'pending-1',
    diffDigest: digest('diff'),
    policyVersion: 8,
    automations: [automation('morning')],
  }),
);
good(
  'owner, limit',
  'OwnerBody',
  owner('limit', { limit: 'day', runId: id('run'), ceilingMicro: 5_000_000 }),
);
good(
  'owner, proposal',
  'OwnerBody',
  owner('proposal', { proposalId: id('prp'), diffDigest: digest('diff'), confirmReplace: true }),
);
good(
  'owner, automation with two items',
  'OwnerBody',
  owner('automation', { purpose: 'enable', items: [automation('morning'), automation('evening')] }),
);
good('owner, purge', 'OwnerBody', owner('purge', { refs: [id('msg'), id('fct')] }));
good('owner, resume', 'OwnerBody', owner('resume'));
good('owner, restart of the Mac', 'OwnerBody', owner('restart', { expectedBackAt: 1_767_000_600_000 }));
good(
  'owner, the app is opened',
  'OwnerBody',
  owner('unlock', { sessionId: 'session-1', sessionPub: pointOf(other.publicKey) }),
);
good(
  'owner, how the app locks',
  'OwnerBody',
  owner('lock', { isOn: true, idleMinutes: 15, pausesStanding: false }),
);
good(
  'owner, how the app locks at a revision',
  'OwnerBody',
  owner('lock', { rev: 2, isOn: true, idleMinutes: 15, pausesStanding: false }),
);
good('owner, a new PIN', 'OwnerBody', owner('pin', { purpose: 'set' }));
good('owner, remove the house', 'OwnerBody', owner('house_remove'));
good(
  'owner, what the one who runs the computer could do',
  'OwnerBody',
  owner('hosted_notice', {
    version: 1,
    textDigest: '3b'.repeat(32),
    daemonKeyHash: '5c'.repeat(32),
    host: '7d'.repeat(32),
  }),
);
good(
  'owner, leaves with a copy',
  'OwnerBody',
  owner('retire', { choice: 'copy', set: '20270115T030000Z-e1-s12' }),
);
good('owner, leaves and gives the data up', 'OwnerBody', owner('retire', { choice: 'discard' }));
good(
  'owner, a copy comes back',
  'OwnerBody',
  owner('restore', {
    ...{ step: 'place', set: '20270115T030000Z-e1-s12', fingerprint: '0123456789abcdef', without: 2 },
  }),
);
good(
  'owner, the exact manifest and missing files of a copy',
  'OwnerBody',
  owner('restore', {
    ...{ step: 'place', set: '20270115T030000Z-e1-s12', fingerprint: '0123456789abcdef', without: 2 },
    manifestSha256: sha256Hex('sealed'),
    missingSha256: sha256Hex(['a'.repeat(64), 'b'.repeat(64)].join('\n')),
  }),
);
good(
  'owner, a relay of its own',
  'OwnerBody',
  owner('link_relay', { url: 'https://relay.example/', billDay: 14 }),
);
good('owner, no relay of its own', 'OwnerBody', owner('link_relay'));
good(
  'owner, two numbers of Health',
  'OwnerBody',
  owner('health_kinds', { revision: 1, kinds: ['steps', 'sleep'] }),
);
good(
  'owner, numbers of Health from an older day',
  'OwnerBody',
  owner('health_kinds', { revision: 4, kinds: ['pulse'], from: '2027-01-19' }),
);
good('owner, where the phone is, for one question', 'OwnerBody', owner('owner_place'));
good(
  'owner, a plan for all work in the background',
  'OwnerBody',
  owner('plan_leave', { account: id('acc'), work: { kind: 'all' }, turnsPerDay: 20 }),
);
good(
  'owner, a plan for one routine',
  'OwnerBody',
  owner('plan_leave', {
    ...{ account: id('acc'), turnsPerDay: 5 },
    work: { kind: 'automation', bot: 'xinu', slug: 'morning' },
  }),
);
const takeover = {
  computer: 'cmp_browser_personal',
  takeId: 'take-1',
  gen: 4,
  resumeHash: digest('a secret of the device'),
  force: false,
  scope: 'full',
  record: false,
};
good('owner, control of a computer', 'OwnerBody', owner('takeover', takeover));
good(
  'owner, control of one check alone',
  'OwnerBody',
  owner('takeover', { ...takeover, takeId: 'take-2', scope: 'challenge' }),
);
good(
  'owner, control with the steps recorded',
  'OwnerBody',
  owner('takeover', { ...takeover, takeId: 'take-3', force: true, record: true }),
);
good(
  'owner, a login for one page',
  'OwnerBody',
  owner('site_fill', {
    ...{ account: id('acc'), address: 'https://accounts.example/sign-in?next=/größe', attempt: 'try-1' },
    ...{ token: Buffer.alloc(32, 7).toString('base64url'), keep: true },
  }),
);
good(
  'owner, codes of one sender',
  'OwnerBody',
  owner('code_source', { account: id('acc'), source: id('acc'), sender: 'größe@shop.example' }),
);
const [KEY_LOCK, RECOVERY_LOCK] = [`age1${'q'.repeat(58)}`, `age1${'p'.repeat(58)}`];
good(
  'owner, an export',
  'OwnerBody',
  owner('export', { space: 'work', recipients: { key: KEY_LOCK, recovery: RECOVERY_LOCK } }),
);
good(
  'owner, an export with one lock',
  'OwnerBody',
  owner('export', { space: 'work', recipients: { key: KEY_LOCK } }),
);
good(
  'owner, one call to a business',
  'OwnerBody',
  owner('call', {
    sheet: {
      ...{ actionId: id('act'), service: { accountId: id('acc'), generation: 1 } },
      ...{ business: 'Trattoria Größe', number: '+12125550123', country: 'US', about: 'table' },
      facts: {
        page: 'https://www.example.com/contact',
        line: 'landline',
        country: 'US',
        calledSidePays: false,
      },
      callback: { number: '+12125550188', provedAt: NOW },
      opening: 'Hello, I am an automated assistant calling for Robin Lark. This call is not recorded.',
      ...{ asks: 'A table for two at eight', tells: ['The name Lark'], mayAgree: ['Any time from 19:30'] },
      hours: {
        zone: 'America/New_York',
        open: [{ days: [1, 2, 3, 4, 5], from: '11:00', to: '22:00' }],
        said: 'Monday to Friday 11 am – 10 pm',
      },
      ...{ mostSeconds: 300, mostMicro: 250_000, until: NOW + 300 },
    },
  }),
);
good(
  'owner, answering calls',
  'OwnerBody',
  owner('answering', {
    sheet: {
      ...{ service: { accountId: 'acc_phone', generation: 2 }, name: 'Zoë Größe' },
      greeting: 'Hi, Zoë Größe’s phone, how can I help?',
      callback: { number: '+13125550199', provedAt: NOW },
      appointments: {
        ...{ accountId: 'acc_1', zone: 'America/New_York', minutes: 30, mayMove: false },
        open: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '12:00' }],
      },
      ...{ mostSeconds: 300, mostMicro: 250_000, monthMicro: 5_000_000 },
    },
  }),
);
good(
  'owner, the phone service',
  'OwnerBody',
  owner('phone_line', {
    sheet: {
      ...{ service: { accountId: 'acc_phone', generation: 2 }, provider: 'telnyx', number: '+13125550188' },
      opening: 'Hi, … The name is Zoë Größe.',
      rules: 'Telnyx wants people to be told that a machine speaks.',
      monthMicro: 5_000_000,
    },
  }),
);
good(
  'owner, a plug that does not heat',
  'OwnerBody',
  owner('house_no_heat', { part: id('prt'), name: 'Größe 5, desk' }),
);
good(
  'owner, a door that is unlocked once',
  'OwnerBody',
  owner('house_act', {
    ...{ part: id('prt'), name: 'Haustür, “front”', ability: 'lock', value: 'unlocked' },
    ...{ at: NOW, expiresAt: NOW + 30_000 },
  }),
);
good(
  'owner, a garage door that is opened once',
  'OwnerBody',
  owner('house_act', { part: id('prt'), name: 'Garage', ability: 'cover', value: 100, at: NOW }),
);
good(
  'owner, a lock that a routine may open',
  'OwnerBody',
  owner('house_choice', { part: id('prt'), name: 'Haustür', choice: 'always' }),
);
good(
  'owner, wider limits of the heating',
  'OwnerBody',
  owner('house_choice', { part: id('prt'), name: 'Heizung', min: 150, max: 260 }),
);
good(
  'owner, the picture of a camera',
  'OwnerBody',
  owner('house_camera', { part: id('prt'), name: 'Tür, porch', on: true }),
);
good(
  'owner, the sound of a camera taken back',
  'OwnerBody',
  owner('house_camera_sound', { part: id('prt'), name: 'Tür, porch', on: false }),
);
good(
  'owner, the network at home',
  'OwnerBody',
  owner('house_network', { mark: 'FPsUAaDEnCx1lig1XNXH4TTH7fqXz4_Ie2BSSD13Niw', at: NOW }),
);
good(
  'owner, a network that counts as home until the connection breaks',
  'OwnerBody',
  owner('house_network', { mark: 'b'.repeat(43), at: NOW, passing: true }),
);
good(
  'owner, folder',
  'OwnerBody',
  owner('folder', { folderId: 'folder-1', path: '/work/Größe/日本語', access: 'read', space: 'work' }),
);
good(
  'owner, folder that a service copies and nobody searches',
  'OwnerBody',
  owner('folder', {
    ...{ folderId: 'folder-2', path: '/work/plans', access: 'write', space: 'work' },
    ...{ copiedBy: 'iCloud', editsCopied: true, index: false },
  }),
);
good('owner, resolve', 'OwnerBody', owner('resolve', { actionId: id('act'), outcome: 'confirmed' }));
good(
  'owner, release',
  'OwnerBody',
  owner('release', { version: '1.4.0', commit: 'c'.repeat(40), digest: digest('release') }),
);
good('owner, rollback', 'OwnerBody', owner('rollback', { version: '1.3.0' }));
good(
  'owner, rollback that loses data',
  'OwnerBody',
  owner('rollback', { version: '1.3.0', dataFrom: 1_766_000_000_000 }),
);
good(
  'owner, device with an approval key',
  'OwnerBody',
  device({ approvePub: otherKey, hostInstalled: true }),
);
good('owner, device without an approval key', 'OwnerBody', device());

const WRAP = `${Buffer.alloc(65, 7).toString('base64url')}.${Buffer.alloc(48, 9).toString('base64url')}`;
const PROOF = Buffer.alloc(32, 5).toString('base64url');
const vaultWraps = (n: number): JsonObject[] =>
  Array.from({ length: n }, (_, i) => ({
    ...{ deviceId: id('dev', i), vaultPub: publicKey, wrap: WRAP, proof: PROOF },
  }));
const choice = (extra: JsonObject): JsonObject =>
  owner('vault_choice', {
    ...{
      item: id('itm'),
      version: 3,
      count: 4,
      choice: 'ask',
      places: [],
      everyBot: true,
      bots: [],
      ...extra,
    },
  });
good('owner, vault set up', 'OwnerBody', owner('vault_setup', { ownerPub: publicKey, wraps: vaultWraps(1) }));
good(
  'owner, a login always',
  'OwnerBody',
  choice({
    choice: 'always',
    places: [
      { kind: 'site', origin: 'https://shop.example', loginUrl: 'https://shop.example/anmelden?von=über' },
      { kind: 'service', origin: 'https://api.example', field: 'Authorization' },
    ],
    everyBot: false,
    bots: ['helper', 'mara'],
    hostWrap: WRAP,
  }),
);
good(
  'owner, a card always, up to a limit',
  'OwnerBody',
  choice({
    choice: 'always',
    limit: { perPurchase: 10_000, perMonth: 50_000, currency: 'EUR', shops: ['https://shop.example'] },
    hostWrap: WRAP,
  }),
);
good(
  'owner, a secret for a person and a command, asked each time',
  'OwnerBody',
  choice({
    places: [
      { kind: 'person', account: id('acc'), handle: '+12125550142' },
      { kind: 'command', prefix: ['rsync', '--rsh', 'ssh -p 22'] },
    ],
  }),
);
good('owner, never', 'OwnerBody', choice({ choice: 'never' }));
good(
  'owner, a further device for the vault',
  'OwnerBody',
  owner('vault_device', {
    ...{ ownerPub: publicKey, forDevice: id('dev', 1), vaultPub: publicKey, wrap: WRAP, proof: PROOF },
  }),
);
good(
  'owner, the paper key for the vault',
  'OwnerBody',
  owner('vault_device', {
    ...{ ownerPub: publicKey, forDevice: 'recovery', vaultPub: publicKey, wrap: WRAP, proof: PROOF },
  }),
);
good(
  'owner, the key of the vault changed',
  'OwnerBody',
  owner('vault_rekey', {
    ...{ former: otherKey, ownerPub: publicKey, wraps: vaultWraps(2), items: 41, digest: digest('locks') },
  }),
);
good(
  'owner, what no device sees is shown',
  'OwnerBody',
  owner('vault_show', { items: 3, digest: digest('unseen') }),
);
// A sheet, and the terms that are signed under the same gesture (R-153).
const term = (n: number, handle: string, extra: JsonObject = {}): JsonObject =>
  grant({
    grantId: id('grt', n),
    tool: 'messages',
    subject: { kind: 'contact', account: id('acc', 2), handle },
    mandateId: id('mnd'),
    covers: ['text'],
    perDay: 20,
    notAfter: NOW + 30 * 86_400,
    nonce: `${NONCE}-${n}`,
    ...extra,
  });
const digestOf = (body: JsonObject): string => digest(canonicalJson(body));
const sheet = (version: number, terms: JsonObject[], extra: JsonObject = {}): JsonObject =>
  owner('mandate', {
    pendingId: id('prp', version),
    mandateId: id('mnd'),
    version,
    baseRevision: version - 1,
    bot: 'helper',
    space: 'personal',
    everyday: true,
    purpose: 'Everyday',
    purposeBy: 'owner',
    grants: terms.map(digestOf),
    reach: { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 },
    balance: { modelDayMicro: 2_000_000, modelMonthMicro: 20_000_000 },
    report: 'brief',
    awayDays: 3,
    notAfter: NOW + 90 * 86_400,
    ...extra,
  });
/** `signed`: the bodies of the terms that go with the sheet. The others stay as they were signed before. */
function selection(name: string, body: JsonObject, signedTerms: JsonObject[], why?: string): void {
  const input = { sheet: body, terms: signedTerms };
  const canonical = canonicalJson(input);
  const fits = namesItsTerms(body['grants'] as string[], signedTerms.map(canonicalJson));
  if (fits !== (why === undefined)) throw new Error(`the vector is wrong: ${name}`);
  cases.push({
    ...{ name, type: 'MandateSelection', input, canonical, sha256: sha256Hex(canonical), valid: fits },
    ...(why === undefined ? {} : { why }),
  });
}
const [ana, sam, kim, lee] = [
  term(1, 'ana@example.com'),
  term(2, 'sam@example.com'),
  term(3, 'kim@example.com'),
  term(4, 'lee@example.com'),
];
good('grant, a term for one person', 'GrantBody', ana);
good(
  'grant, a term with every new field',
  'GrantBody',
  term(5, 'x', {
    subject: { kind: 'people', account: id('acc'), handles: ['ana@example.com', 'sam@example.com'] },
    covers: ['first_contact', 'same_text'],
    sameText: 5,
    errand: { digest: digest('errand'), notAfter: NOW + 3_600, submits: 1 },
    coversTainted: true,
  }),
);
good('owner, mandate of the set-up', 'OwnerBody', sheet(1, [ana, sam, kim, lee]));
good(
  'owner, mandate with a full reach',
  'OwnerBody',
  sheet(1, [ana], {
    everyday: false,
    purpose: 'Follow three stocks in the evening',
    purposeBy: 'bot',
    source: 'a page that the bot had read',
    reach: {
      uses: [
        {
          name: 'prices',
          origin: 'https://prices.example.com',
          operation: { method: 'GET', pathPrefix: '/v1/' },
          credential: { secret: 'prices.key', place: 'header:x-api-key' },
        },
      ],
      packages: digest('packages'),
      reads: ['folder:folder-1'],
      writes: ['folder:folder-1'],
      tools: ['files', 'web_fetch'],
      forms: ['https://forms.example.com'],
      diskMb: 500,
    },
  }),
);
selection('selection, the set-up with four people for texts', sheet(1, [ana, sam, kim, lee]), [
  ana,
  sam,
  kim,
  lee,
]);
selection('selection, a first "From now on"', sheet(1, [ana]), [ana]);
selection('selection, a second "From now on"', sheet(2, [ana, sam]), [sam]);
const again = term(6, 'ana@example.com', { issuedAt: NOW + 25 * 86_400, notAfter: NOW + 55 * 86_400 });
selection('selection, a term of 30 days signed again', sheet(3, [again, sam]), [again]);
selection(
  'refused, a term that the sheet does not name',
  sheet(2, [ana, sam]),
  [kim],
  'the digests do not match',
);
selection('refused, a term twice on the sheet', sheet(2, [ana, ana]), [ana], 'a digest is there twice');

for (const kind of ['purge', 'device', 'key']) {
  good(`proof, ${kind}`, 'ProofBody', {
    v: 1,
    kind,
    id: `${kind}-1`,
    refs: kind === 'device' ? [] : ['ref-1'],
  });
}

const unsigned: PairingOffer = {
  v: 1,
  offerId: 'offer-1',
  name: 'Kitchen Mac 👩‍🚀',
  kind: 'mac',
  signPub: publicKey,
  approvePub: otherKey,
  hostInstalled: true,
  issuedAt: NOW,
  expiresAt: NOW + 300,
  proof: '',
};
const proof = signed(offerProofText(unsigned));
const offers: [string, Partial<PairingOffer>, string?][] = [
  ['offer', {}],
  // The kind is under the proof: a phone cannot be added as a Mac.
  ['offer, another kind', { kind: 'phone' }, 'kind was changed after the proof'],
  ['offer, a later end', { expiresAt: NOW + 301 }, 'expiresAt was changed after the proof'],
];
for (const [name, change, why] of offers) {
  const offer = { ...unsigned, proof, ...change };
  const canonical = offerProofText(offer);
  cases.push({
    name,
    type: 'PairingOffer',
    input: offer as unknown as Json,
    canonical,
    sha256: sha256Hex(canonical),
    publicKey,
    signature: proof,
    valid: why === undefined,
    ...(why === undefined ? {} : { why }),
  });
}

const pairing = (extra: JsonObject = {}): JsonObject => ({
  v: 1,
  kind: 'pairing',
  code: Buffer.alloc(16, 5).toString('base64url'),
  daemonKeyHash: '0a'.repeat(32),
  name: 'Kitchen phone 👩‍🚀',
  deviceKind: 'phone',
  signPub: publicKey,
  ...extra,
});
const linkPub = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const matched: JsonObject = {
  v: 1,
  kind: 'pairing_answer',
  deviceId: id('dev'),
  daemonKeyHash: '0a'.repeat(32),
  match: true,
};
good('pairing, a phone', 'PairingBody', pairing({ approvePub: otherKey, approveKeyKind: 'enclave' }));
good('pairing, a command line', 'PairingBody', pairing({ deviceKind: 'cli' }));
good(
  'pairing, again after a restore',
  'PairingBody',
  pairing({ approvePub: otherKey, rePair: { deviceId: id('dev', 1), epoch: NOW } }),
);
good('pairing, with a link key', 'PairingBody', pairing({ approvePub: otherKey, linkPub }));
bad(
  'refused, a pairing with another link key',
  'PairingBody',
  pairing({ linkPub: '0b'.repeat(32) }),
  'not what was signed',
  canonicalJson(pairing({ linkPub })),
);
good('pairing answer, yes', 'PairingAnswer', matched);
good('pairing answer, no', 'PairingAnswer', { ...matched, match: false });

const secret = Buffer.alloc(32, 7);
const tagged = { daemonKeyHash: '0a'.repeat(32), offerId: 'offer-1' };
const tag = hostTag(secret, tagged.daemonKeyHash, tagged.offerId);
for (const [name, offerId, why] of [
  ['host tag', 'offer-1'],
  ['host tag, another offer', 'offer-2', 'the tag is of another offer'],
] as const) {
  const canonical = canonicalJson({ ...tagged, offerId });
  cases.push({
    name,
    type: 'HostTag',
    input: { ...tagged, offerId, secret: secret.toString('base64url') },
    canonical,
    sha256: sha256Hex(canonical),
    signature: tag,
    valid: why === undefined,
    ...(why === undefined ? {} : { why }),
  });
}

const asked = { daemonKeyHash: '0a'.repeat(32), nonce: 'BgYGBgYGBgYGBgYGBgYGBg' };
const proven = successorProof(secret, asked);
for (const [name, input, why] of [
  ['successor proof', asked],
  [
    'successor proof, another question',
    { ...asked, nonce: 'BwcHBwcHBwcHBwcHBwcHBw' },
    'made for another nonce',
  ],
  ['successor proof, another daemon', { ...asked, daemonKeyHash: '0b'.repeat(32) }, 'made by another daemon'],
] as const) {
  const canonical = canonicalJson(input);
  cases.push({
    name,
    type: 'SuccessorProof',
    input: { ...input, secret: secret.toString('base64url') },
    canonical,
    sha256: sha256Hex(canonical),
    signature: proven,
    valid: why === undefined,
    ...(why === undefined ? {} : { why }),
  });
}

const lost = {
  ...{ computer: 'cmp_browser_personal', takeId: 'take-1', gen: 8, fresh: 'CQkJCQkJCQkJCQkJCQkJCQ' },
};
const resumed = resumeProof(secret, lost);
for (const [name, input, why] of [
  ['resume proof', lost],
  ['resume proof, another line', { ...lost, fresh: 'CAgICAgICAgICAgICAgICA' }, 'made for another line'],
  ['resume proof, another take', { ...lost, takeId: 'take-2' }, 'made for another take'],
  ['resume proof, after a change', { ...lost, gen: 9 }, 'control has changed since'],
] as const) {
  const canonical = canonicalJson(input);
  cases.push({
    name,
    type: 'ResumeProof',
    input: { ...input, secret: secret.toString('base64url') },
    canonical,
    sha256: sha256Hex(canonical),
    signature: resumed,
    valid: why === undefined,
    ...(why === undefined ? {} : { why }),
  });
}

const plain = canonicalJson(approval());
const without = (o: JsonObject, name: string): JsonObject =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== name));
bad('refused, keys in another order', 'ApprovalBody', JSON.stringify(approval()), 'not in canonical order');
bad('refused, an extra field', 'ApprovalBody', approval({ note: 'x' }), 'a field that is not known');
bad(
  'refused, an extra field inside the subject',
  'GrantBody',
  grant({ subject: { kind: 'account', account: id('acc'), note: 'x' } }),
  'a field that is not known',
);
bad('refused, a missing field', 'ApprovalBody', without(approval(), 'nonce'), 'nonce is missing');
bad('refused, null for an absent field', 'ApprovalBody', approval({ despite: null }), 'null is not a list');
bad('refused, a grant for an approval', 'ApprovalBody', grant(), 'another kind of body');
bad('refused, an owner body for a grant', 'GrantBody', owner('resume'), 'another kind of body');
bad('refused, an approval for an owner body', 'OwnerBody', approval(), 'another kind of body');
bad('refused, a series for an approval', 'ApprovalBody', series(), 'another kind of body');
bad('refused, an approval for a series', 'SeriesApprovalBody', approval(), 'another kind of body');
bad('refused, a series from now on', 'SeriesApprovalBody', series({ decision: 'always' }), 'not a decision');
bad(
  'refused, a series in another order',
  'SeriesApprovalBody',
  series({ members: [2, 1].map((n) => ({ actionId: id('act', n), digest: digest(`action ${n}`) })) }),
  'not what was signed',
  canonicalJson(
    series({ members: [1, 2].map((n) => ({ actionId: id('act', n), digest: digest(`action ${n}`) })) }),
  ),
);
bad(
  'refused, a folder whose choice about the search is no yes or no',
  'OwnerBody',
  owner('folder', { folderId: 'folder-1', path: '/work', access: 'read', space: 'work', index: 'no' }),
  'index is not true or false',
);
bad('refused, an unknown kind', 'OwnerBody', owner('rename'), 'a kind that is not known');
bad('refused, an unknown decision', 'ApprovalBody', approval({ decision: 'maybe' }), 'not a decision');
bad('refused, another version', 'ApprovalBody', approval({ v: 2 }), 'only version 1 is known');
bad('refused, a negative number', 'ApprovalBody', approval({ epoch: -1 }), 'below the least value');
bad('refused, a long nonce', 'ApprovalBody', approval({ nonce: 'n'.repeat(129) }), 'longer than allowed');
bad('refused, a changed byte', 'ApprovalBody', approval({ policyVersion: 8 }), 'not what was signed', plain);
bad('refused, another key', 'ApprovalBody', approval(), 'signed by another key', undefined, otherKey);
bad('refused, a space at the end', 'ApprovalBody', `${plain} `, 'not the canonical text');
bad(
  'refused, a key given twice',
  'ApprovalBody',
  plain.replace('"epoch":', `"epoch":${NOW},"epoch":`),
  'a key given twice',
);
bad(
  'refused, an escape that is not needed',
  'ApprovalBody',
  plain.replace('"once"', '"\\u006fnce"'),
  'not the canonical text',
);
bad(
  'refused, a number with an exponent',
  'ApprovalBody',
  plain.replace('"policyVersion":7', '"policyVersion":7e0'),
  'not the canonical text',
);

bad(
  'refused, a pairing of an unknown device kind',
  'PairingBody',
  pairing({ deviceKind: 'watch' }),
  'a kind that is not known',
);
bad('refused, a pairing answer for a pairing', 'PairingBody', matched, 'another kind of body');
bad('refused, a pairing for a pairing answer', 'PairingAnswer', pairing(), 'another kind of body');
bad(
  'refused, a pairing with another approval key',
  'PairingBody',
  pairing({ approvePub: publicKey }),
  'not what was signed',
  canonicalJson(pairing({ approvePub: otherKey })),
);
bad(
  'refused, a pairing answer turned round',
  'PairingAnswer',
  matched,
  'not what was signed',
  canonicalJson({ ...matched, match: false }),
);

const lacking = (field: 'scope' | 'record') =>
  Object.fromEntries(Object.entries(takeover).filter(([name]) => name !== field));
const [noScope, noRecord] = [lacking('scope'), lacking('record')];
bad('refused, control without its scope', 'OwnerBody', owner('takeover', noScope), 'a field is missing');
bad(
  'refused, control that does not say whether it is recorded',
  'OwnerBody',
  owner('takeover', noRecord),
  'a field is missing',
);
bad(
  'refused, control of public pages with a signature',
  'OwnerBody',
  owner('takeover', { ...takeover, scope: 'public' }),
  'a value that is not known',
);

const offeredLink = { id: linkPub, relays: [{ kind: 'free' as const, url: 'https://relay.example/' }] };
const linked: PairingOffer = { ...unsigned, link: offeredLink };
const linkedProof = signed(offerProofText(linked));
for (const [name, link, why] of [
  ['offer, with its link', offeredLink],
  [
    'offer, another key in its link',
    { ...offeredLink, id: '0b'.repeat(32) },
    'link was changed after the proof',
  ],
  ['offer, no relay in its link', { ...offeredLink, relays: [] }, 'link was changed after the proof'],
] as const) {
  const offer = { ...linked, link, proof: linkedProof } as PairingOffer;
  const canonical = offerProofText(offer);
  cases.push({
    ...{
      name,
      type: 'PairingOffer',
      input: JSON.parse(JSON.stringify(offer)) as Json,
      canonical,
      sha256: sha256Hex(canonical),
    },
    ...{ publicKey, signature: linkedProof, valid: why === undefined },
    ...(why === undefined ? {} : { why }),
  });
}

// Marks that change the direction of text are written as escapes, so that the file reads as it is.
const line = (v: Vector): string =>
  `  ${JSON.stringify(v).replace(
    /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}`;

// A case is only ever added: one that is in the file stays as it is.
const stored = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Vector[]) : [];
const names = new Set(stored.map((v) => v.name));
const added = cases.filter((v) => !names.has(v.name));
mkdirSync(dirname(FILE), { recursive: true });
writeFileSync(FILE, `[\n${[...stored, ...added].map(line).join(',\n')}\n]\n`);
console.log(`vectors: ${added.length} added, ${stored.length} kept`);
