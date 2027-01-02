import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { RULESETS } from '../../src/owner-setup/github.ts';
import { type Keep, Replaceable } from '../../src/owner-setup/kept.ts';
import { models } from '../../src/owner-setup/models.ts';
import { move, prefixOf, renew, sitting } from '../../src/owner-setup/sitting.ts';
import { scratchDir } from '../helpers.ts';
import { MODEL_KEYS, PREFIX, REQUEST, lab, strict } from './lab.ts';
import { DEVELOPER_ID, GitHubStandIn, ISSUER, KeepStandIn, OTHER_ISSUER, TEAM } from './stand-ins.ts';

test('owner-setup: one sitting makes all that the workflows ask for, and leaves no file behind', async (t) => {
  const x = await lab(t);
  x.apple.refuses = strict;
  x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
  await sitting(x.outside);

  const { secrets } = x.github;
  // Every secret that a workflow with an environment reads, but the two model keys that are not used now, the wishes
  // that the desk keeps, and the orders that nobody has seen: without them that eval takes its open list. The approval of
  // a paid sitting is written anew for each round.
  // The Watch profile is optional and set up separately by owners who wear one.
  const read = ['live', 'testflight', 'release-mac'].flatMap((file) => {
    const text = readFileSync(join(ROOT, '.github', 'workflows', `${file}.yml`), 'utf8');
    return [...text.matchAll(/secrets\.(XINU_\w+)/g)].map((m) => `${file.replace('-mac', '')}/${m[1]}`);
  });
  const missing = [...new Set(read)].filter((name) => !secrets.has(name));
  assert.deepEqual(missing, [
    'live/XINU_LIVE_GOOGLE_KEY',
    'live/XINU_LIVE_AMBIENT_KEY',
    'live/XINU_SKILLS_SET',
    'live/XINU_TASK_APPROVAL',
    'live/XINU_TOLD_ORDERS',
    'testflight/XINU_WATCH_PROFILE',
  ]);
  assert.equal(secrets.size, 3 + 12 + 10);
  assert.deepEqual(
    x.apple.of('bundleIds').map((b) => String(b.attributes['identifier']).slice(PREFIX.length + 1)),
    ['phone', 'phone.notices', 'phone.share', 'phone.widgets', 'host', 'client'],
  );
  const ofPhone = ['PHONE', 'NOTICES', 'SHARE', 'WIDGETS'].map((n) =>
    secrets.get(`testflight/XINU_${n}_PROFILE`),
  );
  assert.equal(new Set(ofPhone).size, 4);
  assert.match(secrets.get('live/XINU_SENTINEL') ?? '', /^[0-9a-f]{64}$/);
  assert.equal(secrets.get('live/XINU_SENTINEL'), secrets.get('release/XINU_SENTINEL'));
  assert.deepEqual([secrets.get('release/XINU_TEAM'), secrets.get('testflight/XINU_PREFIX')], [TEAM, PREFIX]);
  // Both apps for the Mac have a profile of their own, by the one certificate, and neither asks the owner for a tick.
  const direct = x.apple.of('profiles').filter((p) => p.attributes['profileType'] === 'MAC_APP_DIRECT');
  assert.deepEqual(
    direct.map((p) => String(p.attributes['name']).replace(/ \w+$/, '')),
    ['Xinu Host', 'Xinu Bot Mac'],
  );
  assert.deepEqual(direct[0]?.relationships?.['certificates'], direct[1]?.relationships?.['certificates']);
  assert.notEqual(secrets.get('release/XINU_HOST_PROFILE'), secrets.get('release/XINU_CLIENT_PROFILE'));
  assert.equal(secrets.get('testflight/XINU_STORE_KEY_ID'), 'UPLOAD0002', 'never the key that may do all');

  // The certificate and its key come out of the file with the password that lies beside it.
  const dir = scratchDir(t);
  writeFileSync(join(dir, 'in'), Buffer.from(secrets.get('release/XINU_DEVELOPER_ID') ?? '', 'base64'));
  const out = execFileSync(
    '/usr/bin/openssl',
    ['pkcs12', '-in', join(dir, 'in'), '-nodes', '-passin', 'stdin'],
    { input: secrets.get('release/XINU_DEVELOPER_ID_PASSWORD'), encoding: 'utf8', stdio: 'pipe' },
  );
  assert.match(out, /BEGIN CERTIFICATE[^]*BEGIN (RSA )?PRIVATE KEY|PRIVATE KEY[^]*BEGIN CERTIFICATE/);

  assert.ok(x.apple.requests.every((r) => /^(GET|POST) /.test(r)));
  assert.equal(x.apple.of('certificates').length, 2);
  assert.equal(x.apple.of('betaTesters')[0]?.attributes['email'], 'holder@example.com');
  const words = [...x.said, ...x.github.calls.flat()].join('\n');
  const values = [...secrets].filter(([name]) => !/PREFIX|TEAM|KEY_ID/.test(name)).map(([, v]) => v);
  assert.ok(
    values.every((v) => !words.includes(v)),
    'no value is shown or stands in an argument',
  );
  assert.ok(!Object.values(MODEL_KEYS).some((v) => words.includes(v)));

  // Of files there is none left, and those for something else were never touched.
  assert.equal(existsSync(x.outside.folder), false);
  assert.deepEqual(
    ['SETUP00001', 'UPLOAD0002', 'ANOTHER001', 'NOTICES001'].map((id) => existsSync(x.fileOf(id))),
    [false, false, true, true],
  );
  assert.deepEqual(x.leftOut, [x.outside.folder, x.fileOf('SETUP00001'), x.fileOf('UPLOAD0002')]);
  // The one copy is where macOS asks, and it was opened once before anything was deleted.
  const kept = JSON.parse(x.keep.text ?? '') as Record<string, Record<string, string>>;
  const flat = Object.entries(kept).flatMap(([room, all]) =>
    Object.entries(all).map(([name, value]) => [`${room}/${name}`, value] as const),
  );
  assert.deepEqual(new Map(flat), secrets);
  assert.equal(x.keep.asked, 1);
  assert.match(x.said.join('\n'), /"xinu-setup" does not work any more/);
  assert.equal(x.said.at(-1), 'Done.');

  // Another start makes nothing, for a second certificate would take a place.
  const before = x.apple.requests.length;
  await sitting(x.outside);
  assert.equal(x.apple.requests.length, before);
  assert.match(x.said.at(-2) ?? '', /made already/);
  assert.match(x.said.at(-1) ?? '', /"xinu-setup" still stands on the page .*revoke it/);
});

test('owner-setup: where Apple allows more, there is less to do by hand', async (t) => {
  const x = await lab(t);
  await sitting(x.outside);
  assert.deepEqual(
    // Only the group of the app and its two extensions is left, which no program can give to a name.
    x.opened
      .filter((p) => !p.includes('/integrations/'))
      .map((p) => p.replace(/^.*\/(list|edit|apps)\b.*$/, '$1')),
    ['list', 'edit', 'edit', 'edit', 'apps'],
  );
});

test('owner-setup: a name that is taken stops it before anything is made', async (t) => {
  const x = await lab(t);
  x.apple.add('bundleIds', { identifier: `${PREFIX}.host`, name: 'Another App' });
  await assert.rejects(sitting(x.outside), /is taken by "Another App"/);
  assert.ok(x.apple.requests.every((r) => r.startsWith('GET ')));
  // A longer name of another app is not ours, and in nobody's way.
  const y = await lab(t);
  y.apple.add('bundleIds', { identifier: `${PREFIX}.phone.other`, name: 'Another App' });
  await sitting(y.outside);
  assert.equal(y.apple.of('bundleIds').length, 7);
  assert.throws(() => prefixOf('some one/x'), /cannot be a name/);
});

test('owner-setup: too many certificates stop it, and the owner is told to revoke none', async (t) => {
  const x = await lab(t);
  x.apple.refuses = (type) =>
    type === 'certificates' ? [409, 'ENTITY_ERROR', 'You already have a current one'] : undefined;
  await assert.rejects(sitting(x.outside), /Revoke none/);
  assert.ok(existsSync(x.fileOf('SETUP00001')), 'the keys are needed for the next try');
  // All places of the holder are taken: the page of Apple could not help either.
  const y = await lab(t);
  const request = execFileSync(
    '/usr/bin/openssl',
    ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=x', '-keyout', '/dev/null'],
    { encoding: 'utf8', stdio: 'pipe' },
  );
  for (let i = 0; i < 5; i++) y.apple.sign(request, DEVELOPER_ID);
  y.apple.refuses = strict;
  await assert.rejects(sitting(y.outside), /all 5 are in use.*Revoke none/);
});

test('owner-setup: started again it goes on, and makes nothing twice', async (t) => {
  const x = await lab(t);
  x.person.makesApp = false;
  const sleep = x.outside.sleep.bind(x.outside);
  const close = new Error('the program was closed');
  x.outside.sleep = async (ms) => {
    await sleep(ms);
    if (x.opened.some((p) => p.endsWith('/apps'))) throw close;
  };
  await assert.rejects(sitting(x.outside), close);
  const before = x.apple.of('certificates').length;
  x.person.makesApp = true;
  x.outside.sleep = sleep;
  await sitting(x.outside);
  assert.deepEqual(
    [before, x.apple.of('certificates').length, x.apple.of('bundleIds').length, x.github.rulesets.length],
    [2, 2, 6, 2],
  );
  assert.equal(x.person.made.length, 2, 'nor is a key asked for again');
});

test('owner-setup: what GitHub does not have is seen, and the next start only hands it in', async (t) => {
  const x = await lab(t);
  x.github.loses = 'XINU_TEAM';
  await assert.rejects(sitting(x.outside), /does not have XINU_TEAM in "testflight"/);
  assert.ok(x.keep.has() && existsSync(x.outside.folder) && existsSync(x.fileOf('SETUP00001')));
  x.github.loses = undefined;
  x.apple.refuses = () => assert.fail('nothing is made a second time');
  await sitting(x.outside);
  assert.equal(x.github.secrets.size, 25);
  assert.equal(existsSync(x.outside.folder), false);
});

test('owner-setup: no secret goes into a room that is not locked', async (t) => {
  const x = await lab(t);
  x.github.isDeaf = true;
  await assert.rejects(sitting(x.outside), /not locked/);
  assert.equal(x.github.secrets.size, 0);
  const hasty = await lab(t);
  hasty.github.isHasty = true;
  await assert.rejects(sitting(hasty.outside), /"live" on GitHub is not locked/);
  const open = await lab(t);
  open.github.isOpen = true;
  await assert.rejects(sitting(open.outside), /every run from outside waits for your approval/);
  assert.equal(open.github.secrets.size, 0);
  const y = await lab(t);
  y.github.isAdmin = false;
  await assert.rejects(sitting(y.outside), /gh auth login/);
});

test('owner-setup: the offer of a release has a room of its own, with an approval, no wait and no secret', async (t) => {
  const x = await lab(t);
  await sitting(x.outside);
  assert.equal(x.github.waits, 'all_external_contributors');
  const { wait_timer, reviewers, can_admins_bypass, only } = x.github.room('offer');
  assert.deepEqual(
    [wait_timer, reviewers, can_admins_bypass, only],
    [0, [{ type: 'User', id: 7 }], false, [{ name: 'mac-v*', type: 'tag' }]],
  );
  assert.equal(x.github.room('release')['wait_timer'], 30);
  assert.ok(![...x.github.secrets.keys()].some((name) => name.startsWith('offer/')));
  const y = await lab(t);
  y.github.secrets.set('offer/XINU_TEAM', 'x');
  await assert.rejects(sitting(y.outside), /"offer" on GitHub holds a secret/);
});

test('owner-setup: a rule of GitHub counts by what it says, and not by its name', async (t) => {
  const [main] = RULESETS;
  // One of the same name that is switched off, or says less.
  for (const weaker of [{ enforcement: 'disabled' }, { rules: main.rules.slice(1) }]) {
    const x = await lab(t);
    x.github.rulesets.push({ ...main, ...weaker });
    await assert.rejects(sitting(x.outside), /"Xinu Bot main" on GitHub was made weaker/);
    assert.equal(x.github.secrets.size, 0);
  }
  // One that somebody else may pass is no lock, and one of another name that says the same is.
  const y = await lab(t);
  y.github.rulesets.push(
    { ...main, name: 'open', bypass_actors: [{ actor_id: 1 }] },
    { ...main, name: 'main', id: 1, node_id: 'x' },
  );
  await sitting(y.outside);
  assert.deepEqual(
    y.github.rulesets.map((r) => r['name']),
    ['open', 'main', 'Xinu Bot mac releases'],
  );
});

test('owner-setup: another repository than the one that was named is never touched', async (t) => {
  const x = await lab(t);
  x.github.now = 'Someone/renamed';
  await assert.rejects(sitting(x.outside), /knows someone\/thebot as Someone\/renamed now/);
  assert.ok(x.github.calls.every((c) => c.length === 2));
  x.outside.repository = '';
  await assert.rejects(sitting(x.outside), /is no repository/);
});

test('owner-setup: a key with the wrong access leads back to that key, for Apple does not say it before', async (t) => {
  const x = await lab(t);
  x.person.access.setup = ['Developer'];
  await sitting(x.outside);
  const words = x.said.join('\n');
  assert.match(words, /Apple refuses this to the key "xinu-setup".*\n.*the access "Admin" may/);
  assert.deepEqual(
    x.person.made.map((k) => k.which),
    ['setup', 'upload', 'setup'],
    'the other key stays',
  );
  assert.match(words, /made by mistake, if they still stand there: SETUP00001\./);
  assert.equal(existsSync(x.fileOf('SETUP00001')), false);
  // Nobody can see that the key for GitHub may do too much, so the owner is told where to look.
  assert.match(words, /"xinu-ci" stays, and "Developer" has to stand beside it/);
});

test('owner-setup: only a file that comes after the question is taken, and the owner sees its number', async (t) => {
  const x = await lab(t);
  x.person.looks = ['n'];
  const sleep = x.outside.sleep.bind(x.outside);
  let isFirst = true;
  x.outside.sleep = (ms) => {
    if (!isFirst) return sleep(ms);
    isFirst = false;
    writeFileSync(x.fileOf('FOREIGN001'), 'of another program');
    return Promise.resolve();
  };
  await sitting(x.outside);
  assert.match(x.said.join('\n'), /AuthKey_FOREIGN001\.p8 has come/);
  assert.equal(x.github.secrets.get('release/XINU_NOTARY_KEY_ID'), 'UPLOAD0002');
  assert.equal(readFileSync(x.fileOf('FOREIGN001'), 'utf8'), 'of another program');
});

test('owner-setup: a missing signature is called by its name', async (t) => {
  const x = await lab(t);
  x.apple.isUnsigned = true;
  await assert.rejects(sitting(x.outside), /waits for your signature.*Business/);
});

test('owner-setup: a connection that is lost for a while ends nothing', async (t) => {
  const x = await lab(t);
  x.apple.refuses = strict;
  x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
  const sleep = x.outside.sleep.bind(x.outside);
  let isShut = false;
  x.outside.sleep = async (ms) => {
    // The lid is closed while the owner fills in Apple's page.
    if (!isShut && x.opened.some((f) => REQUEST.test(f))) {
      isShut = true;
      x.apple.away = 7;
    }
    await sleep(ms);
  };
  await sitting(x.outside);
  assert.deepEqual([isShut, x.apple.away, x.apple.of('certificates').length], [true, 0, 2]);
  // Where nobody waits for anything it says so, and not in the words of Node.
  const y = await lab(t);
  y.apple.away = 99;
  await assert.rejects(sitting(y.outside), /connection to Apple was lost/);
});

test('owner-setup: a certificate of the wrong kind is named, and the next try has a request of its own', async (t) => {
  const x = await lab(t);
  x.apple.refuses = strict;
  x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
  x.person.choices = [
    { ...DEVELOPER_ID, kind: 'Developer ID Installer' },
    { ...DEVELOPER_ID, authority: 'Apple Certification Authority' },
    { ...DEVELOPER_ID, days: 38 },
  ];
  await sitting(x.outside);
  const words = x.said.join('\n');
  assert.match(words, /is a "Developer ID Installer" and no "Developer ID Application"\. Leave it there/);
  assert.match(words, /is from the older authority and not from the "G2 Sub-CA"/);
  assert.match(words, /ends too soon, on /);
  assert.equal(new Set(x.opened.filter((f) => REQUEST.test(f))).size, 4);
  const [profile] = x.apple.of('profiles').filter((p) => p.attributes['profileType'] === 'MAC_APP_DIRECT');
  assert.deepEqual(
    profile?.relationships?.['certificates']?.data,
    [{ id: x.apple.of('certificates').at(-1)?.id, type: 'certificates' }],
    'the last one is used',
  );
});

test('owner-setup: it never says "Done." while the key that may do all is not seen to be over', async (t) => {
  const left = /^ONE THING IS LEFT: revoke the key "xinu-setup" \(SETUP00001\) on the page https:/;
  const ends = async (o: { knows: RegExp; when?: (x: Awaited<ReturnType<typeof lab>>) => void }) => {
    const x = await lab(t);
    x.person.revokes = false;
    const open = x.outside.open.bind(x.outside);
    x.outside.open = (what) => {
      open(what);
      if (x.keep.has()) o.when?.(x);
    };
    await sitting(x.outside);
    assert.match(x.said.at(-1) ?? '', left);
    assert.match(x.said.join('\n'), o.knows);
    assert.ok(!x.said.some((line) => /Done|does not work any more/.test(line)), x.said.join('\n'));
    assert.equal(existsSync(x.fileOf('SETUP00001')), false);
    // Whoever starts it again reads of it too.
    await sitting(x.outside);
    assert.match(x.said.at(-1) ?? '', /"xinu-setup" still stands .*revoke it/);
  };
  await ends({ knows: /Apple still takes it/ });
  await ends({ knows: /Apple does not answer now/, when: (x) => (x.apple.away = 1e6) });
  await ends({ knows: /Its file is gone from Downloads/, when: (x) => rmSync(x.fileOf('SETUP00001')) });
});

test('owner-setup: what is left for the first phone build stands at the end, after another start too', async (t) => {
  const x = await lab(t);
  x.apple.refuses = (type) => (type === 'betaTesters' ? [409, 'ENTITY_ERROR', 'not yet'] : undefined);
  x.github.loses = 'XINU_TEAM';
  await assert.rejects(sitting(x.outside), /does not have XINU_TEAM/);
  x.github.loses = undefined;
  await sitting(x.outside);
  assert.match(x.said.at(-2) ?? '', /^Left for the day of the first phone build: TestFlight, "Owner"/);
  assert.equal(x.said.at(-1), 'Done.');
});

test('owner-setup: two keys of two teams are never used together', async (t) => {
  const x = await lab(t);
  x.person.teams.upload = [OTHER_ISSUER];
  // They would copy the other Issuer ID as well, if they were asked for it.
  x.person.issuers = [ISSUER, OTHER_ISSUER];
  x.person.revokes = false;
  await assert.rejects(sitting(x.outside), /closed/);
  assert.match(x.said.join('\n'), /of another team than the first key/);
  assert.ok(x.apple.requests.every((r) => r.startsWith('GET ')));
  assert.deepEqual([x.github.secrets.size, x.keep.has()], [0, false]);

  x.person.unknown = ['', 'n'];
  await sitting(x.outside);
  assert.equal(x.asked.filter((q) => q.includes('Issuer ID (')).length, 1, 'the one that is proven stays');
  assert.deepEqual(
    x.person.made.map((k) => k.which),
    ['setup', 'upload', 'upload'],
  );
  assert.equal(x.github.secrets.get('release/XINU_NOTARY_ISSUER'), ISSUER);
  assert.equal(x.github.secrets.get('release/XINU_NOTARY_KEY_ID'), 'UPLOAD0003');
  // The key that may do all is alive, and a wrong Issuer ID must not make it look dead.
  assert.ok(!x.said.some((line) => line.includes('does not work any more')));
  assert.match(x.said.at(-1) ?? '', /ONE THING IS LEFT/);
  assert.match(x.said.join('\n'), /made by mistake, if they still stand there: UPLOAD0002\./);
});

test('owner-setup: a key that Apple does not know gives way to another, and a wrong Issuer ID is typed again', async (t) => {
  const x = await lab(t);
  x.person.makesApp = false;
  const sleep = x.outside.sleep.bind(x.outside);
  x.outside.sleep = async (ms) => {
    await sleep(ms);
    if (x.opened.some((p) => p.endsWith('/apps'))) throw new Error('closed');
  };
  await assert.rejects(sitting(x.outside), /closed/);
  // Half way they revoke the first key, as they were told to do at the end.
  x.apple.keys.delete('SETUP00001');
  x.person.makesApp = true;
  x.outside.sleep = sleep;
  x.person.unknown = ['n'];
  await sitting(x.outside);
  assert.deepEqual(
    x.person.made.map((k) => k.which),
    ['setup', 'upload', 'setup'],
    'the other key is not asked for again',
  );
  assert.equal(x.said.at(-1), 'Done.');

  const y = await lab(t);
  y.person.issuers = [OTHER_ISSUER, ISSUER];
  y.person.unknown = [''];
  await sitting(y.outside);
  assert.equal(y.person.made.length, 2);
  assert.equal(y.said.at(-1), 'Done.');
});

test('owner-setup: a certificate that the list of Apple does not show yet is not asked for again', async (t) => {
  for (const isTerse of [false, true]) {
    const x = await lab(t);
    x.apple.refuses = (type, a) => (a['certificateType'] === 'DISTRIBUTION' ? undefined : strict(type, a));
    x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
    x.apple.isTerse = isTerse;
    x.apple.isSlow = 6;
    await sitting(x.outside);
    assert.equal(x.apple.of('certificates').length, 2);
    assert.deepEqual(
      x.opened.filter((f) => f.endsWith('.certSigningRequest')).map((f) => basename(f)),
      ['developer-id.certSigningRequest'],
      'only the one that Apple gives to nobody but its holder is handed in by hand',
    );
  }
});

test('owner-setup: a certificate that Apple took before a stop is not asked for again by the next start', async (t) => {
  for (const [isTerse, isGone] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const) {
    const x = await lab(t);
    let asked = 0;
    x.apple.refuses = (type, a) => {
      if (a['certificateType'] !== 'DISTRIBUTION') return strict(type, a);
      asked++;
      return undefined;
    };
    x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
    x.apple.isTerse = isTerse;
    x.apple.isSlow = 1_000;
    // Closed at the first wait after Apple has made it, while its list does not show it.
    const sleep = (ms: number): Promise<void> =>
      asked > 0 ? Promise.reject(new Error('closed')) : x.outside.sleep(ms);
    await assert.rejects(sitting({ ...x.outside, sleep }), /closed/);
    assert.equal(asked, 1);

    // One that is still not in the list after an hour is not late: somebody has revoked it.
    if (isGone) {
      x.apple.kept.splice(
        x.apple.kept.findIndex((k) => k.type === 'certificates'),
        1,
      );
      const past = new Date(Date.now() - 2 * 60 * 60_000);
      utimesSync(join(x.outside.folder, 'distribution.answer.json'), past, past);
    }
    x.apple.isSlow = 4;
    await sitting(x.outside);
    assert.equal(asked, isGone ? 2 : 1);
    assert.equal(x.said.at(-1), 'Done.');
  }
});

test('owner-setup: an answer that is not of Apple is not taken for an empty list', async (t) => {
  const x = await lab(t);
  x.apple.proxies = (request) => request.startsWith('GET /v1/bundleIds?');
  await assert.rejects(sitting(x.outside), /connection to Apple was lost/);
  assert.ok(
    x.apple.requests.every((r) => r.startsWith('GET ')),
    'nothing is made',
  );
});

test('owner-setup: what the person drags to Apple lies alone in its folder', async (t) => {
  const x = await lab(t);
  x.apple.refuses = strict;
  x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
  x.person.choices = [{ ...DEVELOPER_ID, kind: 'Developer ID Installer' }];
  const beside: string[][] = [];
  const open = x.outside.open.bind(x.outside);
  x.outside.open = (what) => {
    if ('file' in what) beside.push(readdirSync(dirname(what.file)));
    open(what);
  };
  await sitting(x.outside);
  assert.deepEqual(beside, [['developer-id.certSigningRequest'], ['developer-id-2.certSigningRequest']]);
});

test('owner-setup: whoever stops between the two model keys was told what that costs', async (t) => {
  const x = await lab(t);
  const hidden = x.outside.hidden.bind(x.outside);
  let isTold: boolean | undefined;
  x.outside.hidden = (q) => {
    isTold ??= x.said.some((line) => line.includes('if you stop between them, the first one is asked for'));
    return q.includes('OpenAI') ? Promise.reject(new Error('closed')) : hidden(q);
  };
  await assert.rejects(sitting(x.outside), /closed/);
  assert.equal(isTold, true, 'before the first of them');
  const made = x.apple.requests.filter((r) => r.startsWith('POST ')).length;
  x.outside.hidden = hidden;
  await sitting(x.outside);
  assert.equal(x.apple.requests.filter((r) => r.startsWith('POST ')).length, made);
  assert.equal(x.said.at(-1), 'Done.');
});

test('owner-setup: moving puts the same into another repository, and deletes the copy on the word of the owner', async (t) => {
  const x = await lab(t);
  await assert.rejects(move(x.outside), /There is no "Xinu Bot setup"/);
  await sitting(x.outside);
  const requests = x.apple.requests.length;
  const next = new GitHubStandIn('Someone/new');
  const outside = { ...x.outside, gh: next.gh, repository: 'Someone/new' };

  next.loses = 'XINU_HOST_PROFILE';
  await assert.rejects(move(outside), /does not have XINU_HOST_PROFILE/);
  assert.ok(x.keep.has(), 'nothing is deleted before all is in place');
  next.loses = undefined;
  await move(outside);
  assert.deepEqual(next.secrets, x.github.secrets);
  assert.equal(next.rulesets.length, 2);
  assert.ok(x.keep.has(), 'nor without the word');

  const asked = x.said.length;
  await move({ ...outside, ask: () => Promise.resolve(' delete ') });
  const words = x.said.slice(asked).join('\n');
  // Each of these reads secrets that the others do not.
  for (const proof of [
    /phone build is in TestFlight/,
    /signed Mac build opens/,
    /"models" asked both\s+model companies/,
  ])
    assert.match(words, proof);
  assert.equal(x.keep.has(), false);
  assert.equal(x.apple.requests.length, requests, 'Apple is not asked for anything');
  // A room that is not locked gets nothing.
  const open = new GitHubStandIn('Someone/new');
  open.isDeaf = true;
  x.keep.keep('{}');
  await assert.rejects(move({ ...outside, gh: open.gh }), /not locked/);
  assert.equal(x.keep.asked, 4);
});

test('owner-setup: after the copy is deleted only another word makes everything again', async (t) => {
  const x = await lab(t);
  const posts = (): number => x.apple.requests.filter((r) => r.startsWith('POST ')).length;
  await sitting(x.outside);
  await assert.rejects(renew(x.outside), /of the last time is still in the login keychain/);
  await move({ ...x.outside, ask: () => Promise.resolve('delete') });

  const [made, secrets, opened] = [posts(), new Map(x.github.secrets), x.opened.length];
  await sitting(x.outside);
  assert.match(
    x.said.at(-1) ?? '',
    /done already, and nothing was made now\. Tell us if you want to renew it/,
  );
  assert.deepEqual([posts(), x.github.secrets, x.opened.length], [made, secrets, opened]);
  assert.equal(existsSync(x.outside.folder), false, 'or the next start would pass for one that goes on');

  // Stopped half way, the renewal goes on with either line.
  x.github.loses = 'XINU_TEAM';
  await assert.rejects(renew(x.outside), /does not have XINU_TEAM/);
  x.github.loses = undefined;
  const anew = posts();
  assert.ok(anew > made);
  await sitting(x.outside);
  assert.equal(posts(), anew);
  assert.equal(x.said.at(-1), 'Done.');
  assert.notEqual(x.github.secrets.get('live/XINU_SENTINEL'), secrets.get('live/XINU_SENTINEL'));
});

test('owner-setup: a newer model key can be read at every moment while another takes its place', () => {
  /** Replaces what is there, and ends before the step of this number. True: it came to its end. */
  const replaced = (places: [KeepStandIn, KeepStandIn], text: string, stop: number): boolean => {
    let left = stop;
    const step = (): void => {
      if (left-- === 0) throw new Error('it ended');
    };
    const [place, second] = places.map((one): Keep => ({
      has: () => one.has(),
      read: () => one.read(),
      keep: (value) => {
        step();
        assert.equal(one.has(), false, 'the keychain takes nothing over something');
        one.keep(value);
      },
      drop: () => {
        step();
        one.drop();
      },
    })) as [Keep, Keep];
    try {
      new Replaceable(place, second).keep(text);
      return true;
    } catch (e) {
      assert.match(String(e), /it ended/);
      return false;
    }
  };
  // Ended before each step, and the next try before each of its steps again.
  for (let first = 0, isOver = false; !isOver; first++)
    for (let next = 0, isDone = false; !isDone; next++) {
      const places: [KeepStandIn, KeepStandIn] = [new KeepStandIn(), new KeepStandIn()];
      places[0].keep('older');
      const now = new Replaceable(...places);
      isOver = replaced(places, 'newer', first);
      const before = now.read();
      assert.equal(before, first === 0 ? 'older' : 'newer', `ended before step ${first + 1}`);
      isDone = replaced(places, 'newest', next);
      const isThere = places.some((one) => one.text === 'newest');
      assert.equal(
        now.read(),
        isThere ? 'newest' : before,
        `ended before step ${first + 1}, then ${next + 1}`,
      );
      if (isDone)
        assert.deepEqual(
          places.map((one) => one.text),
          ['newest', undefined],
        );
    }
});

test('owner-setup: Apple Health is switched on for the phone alone, once, and it says so', async (t) => {
  const asked = (x: Awaited<ReturnType<typeof lab>>): string[] =>
    x.apple.of('bundleIdCapabilities').map((c) => String(c.attributes['capabilityType']));
  const x = await lab(t);
  await sitting(x.outside);
  assert.equal(asked(x).filter((c) => c === 'HEALTHKIT').length, 1);
  assert.match(x.said.join('\n'), /HealthKit: switched on for "Xinu Bot Phone"/);
  const [phone] = x.apple.of('bundleIds').filter((b) => b.attributes['name'] === 'Xinu Bot Phone');
  const on = x.apple.of('bundleIdCapabilities').find((c) => c.attributes['capabilityType'] === 'HEALTHKIT');
  assert.deepEqual(on?.relationships?.['bundleId'], { data: { id: phone?.id, type: 'bundleIds' } });
  const profile = Buffer.from(x.github.secrets.get('testflight/XINU_PHONE_PROFILE') ?? '', 'base64');
  assert.match(profile.toString(), /com\.apple\.developer\.healthkit/);

  // One that has it already is read, and nothing is made for it.
  const y = await lab(t);
  const there = y.apple.add('bundleIds', { identifier: `${PREFIX}.phone`, name: 'Xinu Bot Phone' });
  y.apple.add('bundleIdCapabilities', { capabilityType: 'HEALTHKIT' }, { bundleId: { data: there } });
  await sitting(y.outside);
  assert.equal(asked(y).filter((c) => c === 'HEALTHKIT').length, 1);
  assert.match(y.said.join('\n'), /HealthKit: was on already/);
});

test('owner-setup: a tick that is missing is asked for again, and leaves one profile more at the most', async (t) => {
  /** The profiles of the phone app that are left at Apple. */
  const left = (x: Awaited<ReturnType<typeof lab>>): number =>
    x.apple.of('profiles').filter((p) => String(p.attributes['name']).startsWith('Xinu Bot Phone')).length;
  const x = await lab(t);
  x.apple.refuses = strict;
  // Pressed Return without saving, three times.
  x.person.ticks = [false, false, false, true];
  await sitting(x.outside);
  assert.equal(left(x), 2, 'the one that showed it, and the good one');
  const profile = Buffer.from(x.github.secrets.get('testflight/XINU_PHONE_PROFILE') ?? '', 'base64');
  assert.match(profile.toString(), / 2 com\.apple\.\S+healthkit com\.apple\.\S+\.time-sensitive$/);

  // Who never saves it leaves no row of them, also not by starting again.
  const y = await lab(t);
  y.apple.refuses = strict;
  await assert.rejects(sitting(y.outside), /lacks "Time Sensitive Notifications"/);
  assert.equal(left(y), 2);
  y.person.ticks = [true];
  await sitting(y.outside);
  assert.equal(left(y), 3);

  // Should Apple not call the older one invalid, a new one still finds the tick.
  const z = await lab(t);
  z.apple.refuses = strict;
  z.apple.isForgetful = true;
  z.person.ticks = [false, true];
  await sitting(z.outside);
  assert.equal(left(z), 2);
});

test('owner-setup: a name that is not in the app group is asked for again, and nothing goes on without it', async (t) => {
  const x = await lab(t);
  // Return was pressed for the share page without saving.
  x.person.groups = [true, false, true];
  await sitting(x.outside);
  assert.match(x.said.join('\n'), /"Xinu Bot Share" still lacks "App Groups"/);
  for (const name of ['XINU_PHONE_PROFILE', 'XINU_SHARE_PROFILE', 'XINU_WIDGETS_PROFILE']) {
    const paper = Buffer.from(x.github.secrets.get(`testflight/${name}`) ?? '', 'base64').toString();
    assert.match(paper, new RegExp(`<string>group\\.${PREFIX.replaceAll('.', '\\.')}</string>`), name);
  }

  // Where Apple refuses the ability to a program, a person ticks it on the same page.
  const z = await lab(t);
  z.apple.refuses = (type, a) =>
    type === 'bundleIdCapabilities' && a['capabilityType'] === 'APP_GROUPS'
      ? [409, 'ENTITY_ERROR', 'not a valid value']
      : undefined;
  await sitting(z.outside);
  assert.equal(z.asked.filter((q) => q.includes('lies in the group')).length, 3);

  const y = await lab(t);
  y.person.groups = Array<boolean>(20).fill(false);
  await assert.rejects(sitting(y.outside), /"Xinu Bot Phone" lacks "App Groups"/);
  assert.equal(y.github.secrets.size, 0);
  y.person.groups = [];
  await sitting(y.outside);
  assert.equal(y.github.secrets.size, 25);
});

test('owner-setup: another model key takes the place of the first, here and after the move', async (t) => {
  const x = await lab(t);
  const live = (company: string, github = x.github) => github.secrets.get(`live/XINU_LIVE_${company}_KEY`);
  await assert.rejects(models(x.outside), /has no keys yet/);
  await sitting(x.outside);
  const [secrets, asked, kept] = [new Map(x.github.secrets), x.keep.asked, x.keep.text];

  // Return alone changes nothing, and macOS is not asked.
  x.person.pastes = {};
  await models(x.outside);
  assert.deepEqual([x.github.secrets, x.keep.asked, x.newer.has()], [secrets, asked, false]);

  // GitHub loses it on the first try. The company does not show it again, so the next start hands in what was kept.
  const fresh = 'sk-ant-invented-111111';
  x.known.add(fresh);
  x.person.pastes = { Anthropic: fresh };
  x.github.loses = 'XINU_LIVE_ANTHROPIC_KEY';
  x.github.secrets.delete('live/XINU_LIVE_ANTHROPIC_KEY');
  await assert.rejects(models(x.outside), /does not have XINU_LIVE_ANTHROPIC_KEY/);
  x.github.loses = undefined;
  x.person.pastes = {};
  await models(x.outside);
  assert.deepEqual([live('ANTHROPIC'), live('OPENAI')], [fresh, MODEL_KEYS.OpenAI]);
  // One for the other company does not push the first out.
  const second = 'sk-invented-1111111111';
  x.known.add(second);
  x.person.pastes = { OpenAI: second };
  await models(x.outside);
  assert.equal(x.keep.text, kept, 'the copy that nobody has twice is never written again');
  assert.equal(x.keep.asked, asked);
  assert.match(x.said.join('\n'), /At OpenAI, delete the older key "xinu-live-tests"/);
  const words = [...x.said, ...x.github.calls.flat()].join('\n');
  assert.ok(![fresh, second].some((v) => words.includes(v)), 'no value is shown or stands in an argument');

  const next = new GitHubStandIn('Someone/new');
  const outside = { ...x.outside, gh: next.gh, repository: 'Someone/new' };
  await move({ ...outside, ask: () => Promise.resolve('delete') });
  assert.deepEqual([live('ANTHROPIC', next), live('OPENAI', next)], [fresh, second]);
  assert.equal(next.secrets.size, 25);
  assert.deepEqual([x.keep.has(), x.newer.has()], [false, false]);

  // Without a copy only GitHub gets it.
  x.person.pastes = { Anthropic: MODEL_KEYS.Anthropic };
  await models(outside);
  assert.deepEqual([live('ANTHROPIC', next), live('OPENAI', next)], [MODEL_KEYS.Anthropic, second]);
  assert.equal(x.newer.has(), false);
});

test('owner-setup: model keys that a stop left behind are never laid over fresh ones', async (t) => {
  const old = 'sk-ant-invented-222222';
  const fresh = 'sk-ant-invented-333333';
  const live = (x: Awaited<ReturnType<typeof lab>>) => x.github.secrets.get('live/XINU_LIVE_ANTHROPIC_KEY');
  const stopped = async () => {
    const x = await lab(t);
    x.known.add(old).add(fresh);
    await sitting(x.outside);
    x.person.pastes = { Anthropic: old };
    await models(x.outside);
    // The second of the two deletions fails.
    const drop = x.newer.drop.bind(x.newer);
    x.newer.drop = () => assert.fail('the keychain is locked');
    await assert.rejects(move({ ...x.outside, ask: () => Promise.resolve('delete') }), /is locked/);
    x.newer.drop = drop;
    assert.deepEqual([x.keep.has(), x.newer.has()], [false, true]);
    return x;
  };

  const x = await stopped();
  x.person.pastes = { ...MODEL_KEYS, Anthropic: fresh };
  await renew(x.outside);
  assert.equal(live(x), fresh);

  const y = await stopped();
  y.person.pastes = { Anthropic: fresh };
  await models(y.outside);
  assert.equal(live(y), fresh);
  y.person.pastes = { OpenAI: MODEL_KEYS.OpenAI };
  await models(y.outside);
  assert.deepEqual([live(y), y.newer.has()], [fresh, false]);
});

test('owner-setup: a model key waits for the end of the setup', async (t) => {
  const x = await lab(t);
  x.github.loses = 'XINU_TEAM';
  await assert.rejects(sitting(x.outside), /does not have XINU_TEAM/);
  await assert.rejects(models(x.outside), /is not finished/);
});
