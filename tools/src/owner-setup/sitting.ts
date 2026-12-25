import { X509Certificate, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Apple, AppleRefused, type Item, type StoreKey } from './apple.ts';
import { ENVIRONMENTS, type Gh, GitHub } from './github.ts';
import { type Request, belongsTo, packed, requestIn, teamOf } from './signing.ts';

/** All that this program touches, so that a test can put something else in its place. */
export interface Outside {
  gh: Gh;
  say(line: string): void;
  /** What is typed is shown. */
  ask(question: string): Promise<string>;
  /** What is typed is not shown. */
  hidden(question: string): Promise<string>;
  /** Opens a page, or shows a file in Finder. */
  open(what: { page: string } | { file: string }): void;
  sleep(ms: number): Promise<void>;
  downloads: string;
  /** For the keys that wait for their certificates; closed to others, and gone at the end. */
  folder: string;
  at: { apple: string; anthropic: string; openai: string };
}

const HOUR = 60 * 60_000;
const KEY_FILES_MS = 48 * HOUR;
const LOOK_MS = 10_000;
const PATIENCE_MS = HOUR;
const TIME_SENSITIVE = 'com.apple.developer.usernotifications.time-sensitive';
const PORTAL = 'https://developer.apple.com/account/resources';

/** What needs a name at Apple now: how its list calls each, and how the identifier ends. */
const NAMES = {
  phone: { name: 'Xinu Bot Phone', platform: 'IOS', end: 'phone' },
  notices: { name: 'Xinu Bot Notices', platform: 'IOS', end: 'phone.notices' },
  host: { name: 'Xinu Host', platform: 'MAC_OS', end: 'host' },
} as const;
type Name = keyof typeof NAMES;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const allowed = async (asking: Promise<unknown>): Promise<boolean> => {
  try {
    await asking;
    return true;
  } catch (e) {
    if (e instanceof AppleRefused && (e.status === 401 || e.status === 403)) return false;
    throw e;
  }
};

/** The prefix of all names: it belongs to the account of the repository, and nobody else has a claim to it. */
export function prefixOf(repository: string): string {
  const prefix = `io.github.${repository.replace('/', '.')}`.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(prefix)) throw new Error(`"${prefix}" cannot be a name at Apple`);
  return prefix;
}

interface Keys {
  setup: StoreKey;
  upload: StoreKey;
  files: string[];
}
/** Finds the two new keys among the downloads by what each of them may do. */
async function storeKeys(o: Outside): Promise<Keys> {
  const issuer = (await o.ask('Issuer ID (above the list of keys, "Copy"): ')).trim();
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuer)) throw new Error('That is no Issuer ID');
  const found = readdirSync(o.downloads)
    .flatMap((file) => {
      const id = /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(file)?.[1];
      const path = join(o.downloads, file);
      return id === undefined || Date.now() - statSync(path).mtimeMs > KEY_FILES_MS ? [] : [{ id, path }];
    })
    .map(({ id, path }) => ({ path, key: { id, issuer, pem: readFileSync(path, 'utf8') } }));
  const setup: typeof found = [];
  const upload: typeof found = [];
  for (const f of found) {
    const apple = new Apple(f.key, o.at.apple);
    // A key for something else, such as notices, is unknown there.
    if (!(await allowed(apple.list('apps')))) continue;
    // Only an administrator reads who is on the team.
    ((await allowed(apple.list('users'))) ? setup : upload).push(f);
  }
  const [a, b] = [setup[0], upload[0]];
  if (a === undefined || b === undefined || setup.length > 1 || upload.length > 1)
    throw new Error(
      `In Downloads there have to be two new files AuthKey_….p8: one key with the access "Admin", one with "Developer". ` +
        `Found: ${setup.length} and ${upload.length}. Is the Issuer ID right?`,
    );
  return { setup: a.key, upload: b.key, files: [a.path, b.path] };
}

/** Stops before anything is made when a name belongs to somebody or something else. */
async function names(o: Outside, apple: Apple, prefix: string): Promise<Record<Name, Item>> {
  const there = new Map<Name, Item>();
  for (const [key, n] of Object.entries(NAMES) as [Name, (typeof NAMES)[Name]][]) {
    const identifier = `${prefix}.${n.end}`;
    // Apple's filter also finds longer names.
    const same = (await apple.list('bundleIds', { identifier })).find(
      (b) => text(b.attributes['identifier']) === identifier,
    );
    if (same === undefined) continue;
    if (same.attributes['name'] !== n.name)
      throw new Error(
        `The name ${identifier} is taken by "${text(same.attributes['name'])}". Nothing was made`,
      );
    there.set(key, same);
  }
  const out: Partial<Record<Name, Item>> = {};
  for (const [key, n] of Object.entries(NAMES) as [Name, (typeof NAMES)[Name]][]) {
    const old = there.get(key);
    const { name, platform } = n;
    const item =
      old ?? (await apple.create('bundleIds', { identifier: `${prefix}.${n.end}`, name, platform }));
    o.say(`  ${name}: ${old === undefined ? 'registered' : 'was there from an earlier try'}`);
    if (key === 'phone') await abilities(o, apple, item);
    out[key] = item;
  }
  return out as Record<Name, Item>;
}

async function abilities(o: Outside, apple: Apple, phone: Item): Promise<void> {
  const has = (await apple.list(`bundleIds/${phone.id}/bundleIdCapabilities`)).map((c) =>
    text(c.attributes['capabilityType']),
  );
  const add = (capabilityType: string): Promise<Item> =>
    apple.create('bundleIdCapabilities', { capabilityType }, { bundleId: phone });
  if (!has.includes('PUSH_NOTIFICATIONS')) await add('PUSH_NOTIFICATIONS');
  if (has.includes('USERNOTIFICATIONS_TIMESENSITIVE')) return;
  try {
    // Apple's list of names for its API does not have this one, so it may be refused.
    await add('USERNOTIFICATIONS_TIMESENSITIVE');
  } catch (e) {
    if (!(e instanceof AppleRefused) || e.status >= 500) throw e;
    o.open({ page: `${PORTAL}/identifiers/bundleId/edit/${phone.id}` });
    o.say('  By hand, for Apple lets no program do it: on the page that opened tick "Time Sensitive');
    o.say('  Notifications", then press Save.');
    await o.ask('  Press Return when it is saved. ');
  }
}

/** Waits until something is there that only a person may make. */
async function appears<T>(o: Outside, what: string, look: () => Promise<T | undefined>): Promise<T> {
  for (let waited = 0; waited <= PATIENCE_MS; waited += LOOK_MS) {
    const found = await look();
    if (found !== undefined) return found;
    await o.sleep(LOOK_MS);
  }
  throw new Error(`${what} did not appear within an hour. Start again: what is done stays done`);
}

interface Signer {
  item: Item;
  certificate: X509Certificate;
  request: Request;
}
async function signedFor(apple: Apple, request: Request): Promise<Signer | undefined> {
  for (const item of await apple.list('certificates')) {
    const content = text(item.attributes['certificateContent']);
    if (content === '') continue;
    const certificate = new X509Certificate(Buffer.from(content, 'base64'));
    if (belongsTo(certificate, request)) return { item, certificate, request };
  }
  return undefined;
}

/** Asks for a certificate. Undefined: Apple wants a person for it, who has been told what to do. */
async function certificate(
  o: Outside,
  apple: Apple,
  c: { file: string; type: string; kind: string },
): Promise<() => Promise<Signer>> {
  const request = requestIn(o.folder, c.file);
  const look = (): Promise<Signer | undefined> => signedFor(apple, request);
  let there = await look();
  if (there === undefined)
    try {
      const csrContent = readFileSync(request.requestFile, 'utf8');
      await apple.create('certificates', { csrContent, certificateType: c.type });
      there = await look();
    } catch (e) {
      if (!(e instanceof AppleRefused) || e.status >= 500) throw e;
      // That there are too many. For the other kind it may as well mean that no program gets one.
      if (e.status === 409 && c.type === 'DISTRIBUTION')
        throw new Error(
          `Apple makes no further certificate "${c.kind}": ${e.message}. Revoke none: another app may need it. Ask us first`,
          { cause: e },
        );
      o.open({ page: `${PORTAL}/certificates/add` });
      o.open({ file: request.requestFile });
      o.say(
        `  By hand, for Apple wants the holder of the account: choose "${c.kind}" (if asked: G2 Sub-CA),`,
      );
      o.say(
        '  Continue, and drag the file that Finder shows into "Choose File". Continue. No download is needed.',
      );
      return () => appears(o, `The certificate "${c.kind}"`, look);
    }
  o.say(`  ${c.kind}: made`);
  return () =>
    there === undefined ? appears(o, `The certificate "${c.kind}"`, look) : Promise.resolve(there);
}

async function appRecord(o: Outside, apple: Apple, prefix: string): Promise<() => Promise<Item>> {
  const bundleId = `${prefix}.${NAMES.phone.end}`;
  const look = async (): Promise<Item | undefined> =>
    (await apple.list('apps', { bundleId })).find((a) => text(a.attributes['bundleId']) === bundleId);
  if ((await look()) === undefined) {
    o.open({ page: 'https://appstoreconnect.apple.com/apps' });
    o.say(
      '  By hand, for Apple lets no program do it: Apps, +, New App. iOS; name "Xinu Bot" (taken? "Xinu Bot',
    );
    o.say(`  Personal"); English (U.S.); Bundle ID ${bundleId}; SKU xinu-bot-phone; Full Access; Create.`);
  }
  return () => appears(o, 'The app "Xinu Bot"', look);
}

/** The paper that ties a name to a certificate, as base64. */
async function profile(
  apple: Apple,
  p: { name: string; type: string; id: Item; signer: Signer; needs?: string },
): Promise<string> {
  const base = `${p.name} ${text(p.signer.item.attributes['serialNumber']).slice(-8) || p.signer.item.id}`;
  for (let n = 1; n < 10; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    const old = (await apple.list('profiles', { name })).find((x) => x.attributes['name'] === name);
    const made =
      old ??
      (await apple.create(
        'profiles',
        { name, profileType: p.type },
        { bundleId: p.id, certificates: [p.signer.item] },
      ));
    const content = text(made.attributes['profileContent']);
    const holds = p.needs === undefined || Buffer.from(content, 'base64').includes(p.needs);
    if (made.attributes['profileState'] !== 'INVALID' && content !== '' && holds) return content;
    // One from before a change stays as it is, and the next one gets another name.
    if (old === undefined)
      throw new Error(`"${p.name}" lacks "Time Sensitive Notifications": tick it at Apple, then start again`);
  }
  throw new Error(`There are too many profiles called "${base}"`);
}

/** The group that gets each build by itself, with the holder of the account in it. False: do it with the first build. */
async function testers(apple: Apple, app: Item): Promise<boolean> {
  try {
    const group =
      (await apple.list(`apps/${app.id}/betaGroups`)).find((g) => g.attributes['isInternalGroup'] === true) ??
      (await apple.create(
        'betaGroups',
        { name: 'Owner', isInternalGroup: true, hasAccessToAllBuilds: true },
        { app },
      ));
    if ((await apple.list('betaTesters', { betaGroups: group.id })).length > 0) return true;
    const [holder] = await apple.list('users', { roles: 'ACCOUNT_HOLDER' });
    if (holder === undefined) return false;
    const { username, firstName, lastName } = holder.attributes;
    await apple.create('betaTesters', { email: username, firstName, lastName }, { betaGroups: [group] });
    return true;
  } catch (e) {
    if (e instanceof AppleRefused && e.status < 500) return false;
    throw e;
  }
}

const MODELS = [
  { name: 'XINU_LIVE_ANTHROPIC_KEY', company: 'Anthropic', at: 'anthropic' },
  { name: 'XINU_LIVE_OPENAI_KEY', company: 'OpenAI', at: 'openai' },
] as const;
/** The keys for the tests with real models. Each is tried once at its own company, which costs nothing. */
async function modelKeys(o: Outside, github: GitHub): Promise<void> {
  const there = github.secretsOf('live');
  for (const m of MODELS.filter(({ name }) => !there.includes(name)))
    for (;;) {
      const key = (
        await o.hidden(`${m.company}, the key "xinu-live-tests" (paste; it is not shown): `)
      ).trim();
      const headers: Record<string, string> =
        m.at === 'anthropic'
          ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
          : { authorization: `Bearer ${key}` };
      const works =
        /^[\x21-\x7e]{20,}$/.test(key) &&
        (await fetch(`${o.at[m.at]}/v1/models`, { headers, signal: AbortSignal.timeout(30_000) })).ok;
      if (works) {
        github.secret('live', m.name, key);
        o.say(`  ${m.company}: the key works`);
        break;
      }
      o.say(`  ${m.company} does not know this key. Once more:`);
    }
}

/** One sitting: what no program may do is asked for in between, the rest is done here. It can be started again. */
export async function sitting(o: Outside): Promise<void> {
  const github = new GitHub(o.gh);
  const prefix = prefixOf(github.repository);
  mkdirSync(o.folder, { recursive: true, mode: 0o700 });
  o.say(`1 of 5  GitHub: locks for ${github.repository}`);
  for (const [name, rule] of Object.entries(ENVIRONMENTS)) github.protect(name, rule);
  github.rules();

  o.say('2 of 5  Keys');
  const keys = await storeKeys(o);
  await modelKeys(o, github);

  o.say('3 of 5  Apple: names and certificates');
  const apple = new Apple(keys.setup, o.at.apple);
  const ids = await names(o, apple, prefix);
  const phoneSigner = await certificate(o, apple, {
    ...{ file: 'distribution', type: 'DISTRIBUTION', kind: 'Apple Distribution' },
  });
  const hostSigner = await certificate(o, apple, {
    ...{ file: 'developer-id', type: 'DEVELOPER_ID_APPLICATION_G2', kind: 'Developer ID Application' },
  });
  const record = await appRecord(o, apple, prefix);

  o.say('4 of 5  Waiting for what you do by hand; nothing to press here');
  const [phone, host, app] = [await phoneSigner(), await hostSigner(), await record()];
  const isInGroup = await testers(apple, app);

  o.say('5 of 5  Profiles, and everything into the locked rooms of GitHub');
  const store = { type: 'IOS_APP_STORE', signer: phone };
  const papers = {
    phone: await profile(apple, { ...store, name: NAMES.phone.name, id: ids.phone, needs: TIME_SENSITIVE }),
    notices: await profile(apple, { ...store, name: NAMES.notices.name, id: ids.notices }),
    host: await profile(apple, {
      ...{ name: NAMES.host.name, type: 'MAC_APP_DIRECT', id: ids.host, signer: host },
    }),
  };
  const [team, other] = [teamOf(phone.certificate), teamOf(host.certificate)];
  if (team === '' || team !== other) throw new Error('The two certificates do not name one team');
  const [ios, mac] = [phone, host].map((s) => packed(o.folder, s.certificate, s.request));
  if (ios === undefined || mac === undefined) throw new Error('no certificate');
  const { pem, id, issuer } = keys.upload;
  const both = { XINU_TEAM: team, XINU_PREFIX: prefix };
  const secrets: Record<string, Record<string, string>> = {
    live: {},
    testflight: {
      ...both,
      ...{ XINU_DISTRIBUTION: ios.file, XINU_DISTRIBUTION_PASSWORD: ios.password },
      ...{ XINU_PHONE_PROFILE: papers.phone, XINU_NOTICES_PROFILE: papers.notices },
      ...{ XINU_STORE_KEY: pem, XINU_STORE_KEY_ID: id, XINU_STORE_ISSUER: issuer },
    },
    release: {
      ...both,
      ...{ XINU_DEVELOPER_ID: mac.file, XINU_DEVELOPER_ID_PASSWORD: mac.password },
      XINU_HOST_PROFILE: papers.host,
      ...{ XINU_NOTARY_KEY: pem, XINU_NOTARY_KEY_ID: id, XINU_NOTARY_ISSUER: issuer },
    },
  };
  const sentinel = randomBytes(32).toString('hex');
  for (const [room, values] of Object.entries(secrets))
    for (const [name, value] of Object.entries({ ...values, XINU_SENTINEL: sentinel }))
      github.secret(room, name, value);

  // They are where they are used now, and nowhere else. New ones are made in minutes, with this program.
  rmSync(o.folder, { recursive: true, force: true });
  for (const file of keys.files) rmSync(file, { force: true });
  o.say('Done. The two key files in Downloads are deleted, and no copy of a key is left on this Mac.');
  if (!isInGroup)
    o.say(
      'Left for the day of the first phone build: TestFlight, Internal Testing, +, "Owner", add yourself.',
    );
}
