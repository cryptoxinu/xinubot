import { X509Certificate, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Apple, AppleAway, AppleRefused, type Item } from './apple.ts';
import { GitHub, type Rooms } from './github.ts';
import { KEPT_AS } from './kept.ts';
import { KEYS, Keys, PAGE } from './keys.ts';
import { MODELS, ROOM, SENTINEL, dropLeftOver, modelKey, readKept } from './models.ts';
import { type Outside, appears, wait } from './outside.ts';
import { type Request, type Wanted, belongsTo, faultOf, packed, requestIn, teamOf } from './signing.ts';

const TIME_SENSITIVE = 'com.apple.developer.usernotifications.time-sensitive';
/** Four numbers a day go from the phone to its owner's own Mac (R-642). The app only reads. */
const HEALTH = 'com.apple.developer.healthkit';
const PORTAL = 'https://developer.apple.com/account/resources';

/** What needs a name at Apple now: how its list calls each, and how the identifier ends. */
const NAMES = {
  phone: { name: 'Xinu Bot Phone', platform: 'IOS', end: 'phone' },
  notices: { name: 'Xinu Bot Notices', platform: 'IOS', end: 'phone.notices' },
  share: { name: 'Xinu Bot Share', platform: 'IOS', end: 'phone.share' },
  widgets: { name: 'Xinu Bot Widgets', platform: 'IOS', end: 'phone.widgets' },
  host: { name: 'Xinu Host', platform: 'MAC_OS', end: 'host' },
  client: { name: 'Xinu Bot Mac', platform: 'MAC_OS', end: 'client' },
} as const;
type Name = keyof typeof NAMES;
/** The app, its page in the share menu and its widgets read one folder, which Apple calls an app group. */
const GROUPED = ['phone', 'share', 'widgets'] as const;
const groupOf = (prefix: string): string => `group.${prefix}`;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The prefix of all names: it belongs to the account of the repository, and nobody else has a claim to it. */
export function prefixOf(repository: string): string {
  const prefix = `io.github.${repository.replace('/', '.')}`.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(prefix)) throw new Error(`"${prefix}" cannot be a name at Apple`);
  return prefix;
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
  const alone: Item[] = [];
  for (const [key, n] of Object.entries(NAMES) as [Name, (typeof NAMES)[Name]][]) {
    const old = there.get(key);
    const { name, platform } = n;
    const item =
      old ?? (await apple.create('bundleIds', { identifier: `${prefix}.${n.end}`, name, platform }));
    o.say(`  ${name}: ${old === undefined ? 'registered' : 'was there from an earlier try'}`);
    if (key === 'phone') await abilities(o, apple, item);
    if (GROUPED.some((g) => g === key) && !(await abilitiesOf(apple, item)).includes('APP_GROUPS')) {
      try {
        await apple.create('bundleIdCapabilities', { capabilityType: 'APP_GROUPS' }, { bundleId: item });
      } catch (e) {
        // The page that opens for the group has the same tick.
        if (!(e instanceof AppleRefused) || e.status === 403) throw e;
      }
      alone.push(item);
    }
    out[key] = item;
  }
  // Who starts this again after that is asked only for what a profile turns out to lack.
  if (alone.length > 0) {
    o.say('  By hand, for Apple lets no program do it:');
    registerGroup(o, prefix);
    for (const item of alone) await joinGroup(o, item, prefix);
  }
  return out as Record<Name, Item>;
}

const abilitiesOf = async (apple: Apple, id: Item): Promise<string[]> =>
  (await apple.list(`bundleIds/${id.id}/bundleIdCapabilities`)).map((c) =>
    text(c.attributes['capabilityType']),
  );

async function abilities(o: Outside, apple: Apple, phone: Item): Promise<void> {
  const has = await abilitiesOf(apple, phone);
  const add = (capabilityType: string): Promise<Item> =>
    apple.create('bundleIdCapabilities', { capabilityType }, { bundleId: phone });
  if (!has.includes('PUSH_NOTIFICATIONS')) await add('PUSH_NOTIFICATIONS');
  if (has.includes('HEALTHKIT')) o.say('  HealthKit: was on already');
  else {
    // Apple calls the profiles of this name invalid with that, and new ones are made below.
    await add('HEALTHKIT');
    o.say(`  HealthKit: switched on for "${NAMES.phone.name}", so that it may ask to read Apple Health`);
  }
  if (has.includes('USERNOTIFICATIONS_TIMESENSITIVE')) return;
  try {
    // Apple's list of names for its API does not have this one, so it may be refused.
    await add('USERNOTIFICATIONS_TIMESENSITIVE');
  } catch (e) {
    if (!(e instanceof AppleRefused || e instanceof AppleAway)) throw e;
    o.say('  By hand, for Apple lets no program do it:');
    await tick(o, phone);
  }
}

async function tick(o: Outside, phone: Item): Promise<void> {
  o.open({ page: `${PORTAL}/identifiers/bundleId/edit/${phone.id}` });
  o.say(
    '  On the page that opened tick "Time Sensitive Notifications", then press Save, and Confirm if asked.',
  );
  await o.ask('  Press Return when it is saved. ');
}

function registerGroup(o: Outside, prefix: string): void {
  o.open({ page: `${PORTAL}/identifiers/list/applicationGroup` });
  o.say(
    `  On the page that opened look for ${groupOf(prefix)}. Is it not there? Then +, App Groups, Continue;`,
  );
  o.say(`  Description "Xinu Bot", Identifier ${groupOf(prefix)}, Continue, Register.`);
}

async function joinGroup(o: Outside, id: Item, prefix: string): Promise<void> {
  o.open({ page: `${PORTAL}/identifiers/bundleId/edit/${id.id}` });
  o.say(
    `  On the page of "${text(id.attributes['name'])}" tick "App Groups" unless it is, press Configure beside it,`,
  );
  o.say(`  choose ${groupOf(prefix)}, Continue, Save, and Confirm if asked.`);
  await o.ask('  Press Return when it lies in the group. ');
}

/** What a profile has to hold, and how a person gives it to the name at Apple. */
interface Need {
  word: string;
  label: string;
  byHand: (id: Item) => Promise<void>;
}

interface Certificate {
  item: Item;
  certificate: X509Certificate;
}
interface Signer extends Certificate {
  request: Request;
}
const certificateIn = (item: Item): Certificate[] => {
  const content = text(item.attributes['certificateContent']);
  return content === '' ? [] : [{ item, certificate: new X509Certificate(Buffer.from(content, 'base64')) }];
};
const certificatesOf = async (apple: Apple): Promise<Certificate[]> =>
  (await apple.list('certificates')).flatMap(certificateIn);

/** Apple's list shows a new certificate within minutes. One that is not there after this is gone, and no longer late. */
const LATE_MS = 60 * 60_000;
/** What Apple said to a request, beside its key and not in the folder that a person drags from. */
const answerOf = (r: Request): string => r.keyFile.replace(/\.key$/, '.answer.json');
function answered(r: Request): Item | undefined {
  const file = answerOf(r);
  if (!existsSync(file) || Date.now() - statSync(file).mtimeMs > LATE_MS) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as Item;
}

/** Apple gives a team this many of the certificates that only its holder can make. */
const HOLDER_PLACES = 5;
interface Kind extends Wanted {
  file: string;
  type: string;
  /** The person may have to make it, and then chooses the kind from a list. */
  byHolder: boolean;
}
const PHONE_KIND: Kind = {
  ...{ file: 'distribution', type: 'DISTRIBUTION', kind: 'Apple Distribution', byHolder: false },
};
const HOST_KIND: Kind = {
  ...{ file: 'developer-id', type: 'DEVELOPER_ID_APPLICATION_G2', kind: 'Developer ID Application' },
  ...{ authority: 'G2', byHolder: true },
};

/**
 * Asks for a certificate, or has a person ask for it, and gives what waits for the right one. One of a wrong kind takes
 * nothing away: it stays at Apple, and there is a new request for the next try.
 */
async function certificate(o: Outside, apple: Apple, c: Kind): Promise<() => Promise<Signer>> {
  const tooMany = (why: string): Error =>
    new Error(
      `Apple makes no further "${c.kind}": ${why}. Revoke none: another app may need it. Ask us first`,
    );
  let n = 1;
  const request = (): Request => requestIn(o.folder, n === 1 ? c.file : `${c.file}-${n}`);
  const pick = (all: readonly Certificate[]): Signer | undefined => {
    for (; ; n++) {
      const mine = all.filter(({ certificate: x }) => belongsTo(x, request()));
      const good = mine.find(({ certificate: x }) => faultOf(x, c) === undefined);
      if (good !== undefined) return { ...good, request: request() };
      const [wrong] = mine;
      if (wrong === undefined) return undefined;
      o.say(
        `  The certificate that was made ${faultOf(wrong.certificate, c) ?? ''}. Leave it there. Once more:`,
      );
    }
  };
  const look = async (): Promise<Signer | undefined> => pick(await certificatesOf(apple));
  const byHand = async (): Promise<void> => {
    const taken = (await certificatesOf(apple)).filter(
      ({ certificate: x }) => x.subject.includes(`CN=${c.kind}: `) && Date.parse(x.validTo) > Date.now(),
    );
    if (c.byHolder && taken.length >= HOLDER_PLACES) throw tooMany(`all ${HOLDER_PLACES} are in use`);
    o.open({ page: `${PORTAL}/certificates/add` });
    o.open({ file: request().requestFile });
    o.say(`  By hand, for Apple wants the holder of the account: choose "${c.kind}", Continue.`);
    if (c.authority !== undefined)
      o.say(`  Asked for the "Sub-CA", take "${c.authority}" and not "Previous".`);
    o.say('  Drag the file that Finder shows into "Choose File". Continue. No download is needed.');
  };

  let there = await look();
  let shown = 0;
  if (there === undefined)
    try {
      const mine = request();
      let made = answered(mine);
      if (made === undefined) {
        const csrContent = readFileSync(mine.requestFile, 'utf8');
        made = await apple.create('certificates', { csrContent, certificateType: c.type });
        // The next start has to know it too, or it makes a second one while the list is late.
        writeFileSync(answerOf(mine), JSON.stringify(made), { mode: 0o600 });
      }
      // Apple has it now, even where its list does not show it yet. To ask a person for it too would make a second one.
      shown = n;
      there = pick(certificateIn(made));
    } catch (e) {
      if (!(e instanceof AppleRefused)) throw e;
      if (e.status === 409 && !c.byHolder) throw tooMany(e.message);
      // An administrator may have this one, so it is the key that is wrong, and no work for a person.
      if (e.status === 403 && !c.byHolder) throw e;
      await byHand();
      shown = n;
    }
  if (there !== undefined) o.say(`  ${c.kind}: made`);
  return async () =>
    there ??
    (await appears(o, `The certificate "${c.kind}"`, async () => {
      const found = await look();
      if (found === undefined && shown !== n) {
        await byHand();
        shown = n;
      }
      return found;
    }));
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

/** How often a person is asked for the same tick before a new profile has to show whether it is there. */
const TICKS = 3;
/** So many of one name are left at Apple before somebody has to look why. */
const PROFILES = 9;
const content = (p: Item): string => text(p.attributes['profileContent']);
const isWhole = (p: Item): boolean => p.attributes['profileState'] !== 'INVALID' && content(p) !== '';

/**
 * The paper that ties a name to a certificate, as base64. None can be taken away here, so none is made that would be of
 * no use: when a name at Apple gets another ability, Apple calls its profiles invalid. One that is valid and lacks the
 * tick therefore says that the tick is still missing.
 */
async function profile(
  o: Outside,
  apple: Apple,
  p: { name: string; type: string; id: Item; signer: Signer; needs?: readonly Need[] },
): Promise<string> {
  const base = `${p.name} ${text(p.signer.item.attributes['serialNumber']).slice(-8) || p.signer.item.id}`;
  const nameOf = (n: number): string => (n === 1 ? base : `${base} ${n}`);
  const called = async (n: number): Promise<Item | undefined> =>
    (await apple.list('profiles', { name: nameOf(n) })).find((x) => x.attributes['name'] === nameOf(n));
  const lacks = (x: Item): Need[] => {
    const paper = Buffer.from(content(x), 'base64');
    return (p.needs ?? []).filter((need) => !paper.includes(need.word));
  };
  const hasHealth = (x: Item): boolean =>
    p.name !== NAMES.phone.name || Buffer.from(content(x), 'base64').includes(HEALTH);
  const isGood = (x: Item): boolean => isWhole(x) && hasHealth(x) && lacks(x).length === 0;

  let n = 0;
  let last: Item | undefined;
  for (let next = await called(1); next !== undefined; next = await called(n + 1)) {
    if (isGood(next)) return content(next);
    [last, n] = [next, n + 1];
  }
  for (let isSure = true; n < PROFILES;) {
    if (last !== undefined && isWhole(last) && lacks(last).length > 0)
      isSure = await ticked(o, p, lacks(last), async () => called(n));
    n++;
    last = await apple.create(
      'profiles',
      { name: nameOf(n), profileType: p.type },
      { bundleId: p.id, certificates: [p.signer.item] },
    );
    if (!isWhole(last))
      last = await wait(
        o,
        async () => {
          const now = await called(n);
          return now !== undefined && isWhole(now) ? now : undefined;
        },
        { most: 60_000 },
      );
    if (last === undefined)
      throw new Error(`Apple made a profile for "${p.name}" that is not valid. Start again in some minutes`);
    if (isGood(last)) return content(last);
    if (!hasHealth(last))
      throw new Error(`Apple made a profile for "${p.name}" without HealthKit. Start again in some minutes`);
    if (!isSure)
      throw new Error(`"${p.name}" lacks ${labels(lacks(last))}: tick it at Apple, then start again`);
  }
  throw new Error(`There are too many profiles called "${base}". Nothing is broken; tell us`);
}

const labels = (needs: readonly Need[]): string => needs.map((need) => `"${need.label}"`).join(' and ');

/** Asks for the tick until Apple calls the profile from before it invalid. False: Apple never did. */
async function ticked(
  o: Outside,
  p: { name: string; id: Item },
  missing: readonly Need[],
  before: () => Promise<Item | undefined>,
): Promise<boolean> {
  const isPast = async (): Promise<true | undefined> => {
    const now = await before();
    return now === undefined || !isWhole(now) ? true : undefined;
  };
  if ((await isPast()) === true) return true;
  for (let asked = 0; asked < TICKS; asked++) {
    o.say(`  At Apple "${p.name}" still lacks ${labels(missing)}.`);
    for (const need of missing) await need.byHand(p.id);
    if ((await wait(o, isPast, { most: 30_000 })) === true) return true;
  }
  return false;
}

/** The group that gets each build by itself, with the holder of the account in it. Else what is left to do by hand. */
async function testers(apple: Apple, app: Item): Promise<string | undefined> {
  let left = 'TestFlight, Internal Testing, +, "Owner", then add yourself';
  try {
    const group =
      (await apple.list(`apps/${app.id}/betaGroups`)).find((g) => g.attributes['isInternalGroup'] === true) ??
      (await apple.create(
        'betaGroups',
        { name: 'Owner', isInternalGroup: true, hasAccessToAllBuilds: true },
        { app },
      ));
    left = `TestFlight, "${text(group.attributes['name'])}", add yourself. The group is there`;
    if ((await apple.list('betaTesters', { betaGroups: group.id })).length > 0) return undefined;
    const [holder] = await apple.list('users', { roles: 'ACCOUNT_HOLDER' });
    if (holder === undefined) return left;
    const { username, firstName, lastName } = holder.attributes;
    await apple.create('betaTesters', { email: username, firstName, lastName }, { betaGroups: [group] });
    return undefined;
  } catch (e) {
    if (e instanceof AppleRefused) return left;
    throw e;
  }
}

/** The file with what a person has to do on the day of the first phone build. */
const LEFT = 'left-for-later';

/** Everything at Apple, and the keys of the models: what the rooms of GitHub get. */
async function make(o: Outside, keys: Keys, prefix: string): Promise<Rooms> {
  o.say('2 of 6  Two keys of App Store Connect, one after the other');
  const [setup, upload] = [await keys.get('setup'), await keys.get('upload')];

  o.say('3 of 6  Apple: names and certificates');
  const apple = new Apple(setup, o.at.apple, (ms) => o.sleep(ms));
  const ids = await names(o, apple, prefix);
  const phoneSigner = await certificate(o, apple, PHONE_KIND);
  const hostSigner = await certificate(o, apple, HOST_KIND);
  const record = await appRecord(o, apple, prefix);

  o.say('4 of 6  Waiting for what you do by hand; nothing to press here');
  const [phone, host, app] = [await phoneSigner(), await hostSigner(), await record()];
  const left = await testers(apple, app);
  const store = { type: 'IOS_APP_STORE', signer: phone };
  const direct = { type: 'MAC_APP_DIRECT', signer: host };
  const onTime: Need = {
    ...{ word: TIME_SENSITIVE, label: 'Time Sensitive Notifications' },
    byHand: (id) => tick(o, id),
  };
  const group: Need = {
    ...{ word: `<string>${groupOf(prefix)}</string>`, label: 'App Groups' },
    byHand: async (id) => {
      registerGroup(o, prefix);
      await joinGroup(o, id, prefix);
    },
  };
  const papers = {
    phone: await profile(o, apple, {
      ...store,
      name: NAMES.phone.name,
      id: ids.phone,
      needs: [onTime, group],
    }),
    share: await profile(o, apple, { ...store, name: NAMES.share.name, id: ids.share, needs: [group] }),
    widgets: await profile(o, apple, { ...store, name: NAMES.widgets.name, id: ids.widgets, needs: [group] }),
    notices: await profile(o, apple, { ...store, name: NAMES.notices.name, id: ids.notices }),
    host: await profile(o, apple, { ...direct, name: NAMES.host.name, id: ids.host }),
    client: await profile(o, apple, { ...direct, name: NAMES.client.name, id: ids.client }),
  };
  const [team, other] = [teamOf(phone.certificate), teamOf(host.certificate)];
  if (team === '' || team !== other) throw new Error('The two certificates do not name one team');
  const [ios, mac] = [phone, host].map((s) => packed(o.folder, s.certificate, s.request));
  if (ios === undefined || mac === undefined) throw new Error('no certificate');
  // Read at the end, which another start may come to.
  if (left !== undefined) writeFileSync(join(o.folder, LEFT), left);

  o.say('5 of 6  The keys of the two model companies');
  o.say(
    '  Have both pages open. These two belong together: if you stop between them, the first one is asked for',
  );
  o.say('  again, and you have to make a new key there, for a company shows a key only once.');
  const models: Record<string, string> = {};
  for (const m of MODELS) models[m.name] = (await modelKey(o, m, { mayStay: false })) ?? '';
  const { pem, id, issuer } = upload;
  const both = { XINU_TEAM: team, XINU_PREFIX: prefix, XINU_SENTINEL: randomBytes(32).toString('hex') };
  return {
    live: { ...models, XINU_SENTINEL: both.XINU_SENTINEL },
    testflight: {
      ...both,
      ...{ XINU_DISTRIBUTION: ios.file, XINU_DISTRIBUTION_PASSWORD: ios.password },
      ...{ XINU_PHONE_PROFILE: papers.phone, XINU_NOTICES_PROFILE: papers.notices },
      ...{ XINU_SHARE_PROFILE: papers.share, XINU_WIDGETS_PROFILE: papers.widgets },
      ...{ XINU_STORE_KEY: pem, XINU_STORE_KEY_ID: id, XINU_STORE_ISSUER: issuer },
    },
    release: {
      ...both,
      ...{ XINU_DEVELOPER_ID: mac.file, XINU_DEVELOPER_ID_PASSWORD: mac.password },
      ...{ XINU_HOST_PROFILE: papers.host, XINU_CLIENT_PROFILE: papers.client },
      ...{ XINU_NOTARY_KEY: pem, XINU_NOTARY_KEY_ID: id, XINU_NOTARY_ISSUER: issuer },
    },
  };
}

/**
 * One sitting: what no program may do is asked for in between, the rest is done here. It can be started again. What was
 * made stays in the login keychain, because GitHub gives no secret back.
 */
export async function sitting(o: Outside, { isRenewal = false } = {}): Promise<void> {
  const github = new GitHub(o.gh, o.repository);
  const prefix = prefixOf(github.repository);
  if (o.keep.has() && !existsSync(o.folder)) {
    o.say(
      `Everything was made already. It is in the login keychain as "${KEPT_AS}". Nothing else is to be made.`,
    );
    o.say(`If the key "${KEYS.setup.name}" still stands on the page ${PAGE}, revoke it.`);
    return;
  }
  o.say('You can stop with Control-C at any time and start the same line again: what is done stays done.');
  o.say(`1 of 6  GitHub: locks for ${github.repository}`);
  github.lock();
  // After the word "delete" nothing on this Mac knows of it, and another certificate would take a place for years.
  if (!isRenewal && !existsSync(o.folder) && github.has(ROOM, SENTINEL)) {
    o.say('This was done already, and nothing was made now. Tell us if you want to renew it.');
    return;
  }
  dropLeftOver(o);
  mkdirSync(o.folder, { recursive: true, mode: 0o700 });
  o.leaveOut(o.folder);

  const keys = new Keys(o);
  while (!o.keep.has())
    try {
      o.keep.keep(JSON.stringify(await make(o, keys, prefix)));
    } catch (e) {
      // No request of Apple's says which access a key has. So this refusal is the first word about it.
      if (!(e instanceof AppleRefused && e.status === 403)) throw e;
      o.say(`  Apple refuses this to the key "${KEYS.setup.name}": ${e.message}`);
      o.say(
        `  A key with the access "${KEYS.setup.access}" may do it. Leave this one there and make another:`,
      );
      keys.forget('setup');
    }

  o.say('6 of 6  Into the login keychain and the locked rooms of GitHub');
  const count = github.fill(readKept(o));
  o.say(`  ${count} secrets are in place`);
  const open = await keys.end();
  // They are in the keychain and at GitHub now, and both have been looked at.
  keys.deleteFiles();
  const later = join(o.folder, LEFT);
  const left = existsSync(later) ? readFileSync(later, 'utf8') : undefined;
  rmSync(o.folder, { recursive: true, force: true });
  o.say(`The key files are deleted. One copy of everything is in your login keychain as "${KEPT_AS}".`);
  o.say('Copy any word now, so that the last key leaves the clipboard.');
  if (left !== undefined) o.say(`Left for the day of the first phone build: ${left}.`);
  // The last line is what a person reads, so it never says that all is done while something is open.
  o.say(open === undefined ? 'Done.' : `ONE THING IS LEFT: ${open}`);
}

/** The sitting where one has ended before: the profiles last a year. Once begun, the line of the sitting goes on with it. */
export async function renew(o: Outside): Promise<void> {
  // It holds what GitHub has now, and a new one would need its place.
  if (o.keep.has() && !existsSync(o.folder))
    throw new Error(
      `"${KEPT_AS}" of the last time is still in the login keychain. It goes first, with "move"`,
    );
  await sitting(o, { isRenewal: true });
}

/** Puts what is kept into the repository that stays, and then lets the owner delete the copy. */
export async function move(o: Outside): Promise<void> {
  if (!o.keep.has()) throw new Error(`There is no "${KEPT_AS}" in the login keychain`);
  const github = new GitHub(o.gh, o.repository);
  o.say(`1 of 3  GitHub: locks for ${github.repository}`);
  github.lock();
  o.say('2 of 3  From the login keychain into the locked rooms');
  const rooms = readKept(o);
  const count = github.fill(rooms);
  o.say(`  ${count} secrets are in place. GitHub never shows them, so only their first use proves them.`);
  o.say('3 of 3  The copy in the login keychain');
  o.say(
    '  Only three things show that every one of them is good, and we tell you when we have seen all three:',
  );
  o.say(
    '  a phone build is in TestFlight, a signed Mac build opens, and the run "live" with "models" asked both',
  );
  o.say('  model companies.');
  const answer = await o.ask('  All three? Then type delete. Return keeps the copy: ');
  if (answer.trim().toLowerCase() === 'delete') {
    o.keep.drop();
    if (o.newer.has()) o.newer.drop();
    o.say('Done. The copy is deleted.');
  } else o.say('Done. The copy stays. Start the same line again when we have seen all three.');
}
