import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, ProposedTask } from '@xinu/proto';
import { mayCall } from '../../src/gateway/permissions.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Trials } from '../../src/skills/trial.ts';
import { refusedWith, said } from '../support/core-tools.ts';
import { type AtWork, rest } from '../support/engine-start.ts';
import {
  type Files,
  type SkillsTest,
  digestOfFiles,
  skillText,
  skillsStart,
} from '../support/skills-start.ts';
import { codeIs } from '../support/temp-store.ts';

const AT = 'bots/ada/skills/trips';
const KEY = 'skill:bot/ada:trips';
const MAIN = 'SKILL.md';
const OLD: Files = { [MAIN]: skillText('trips', 'Plans my trips.', 'By train.\nBook two seats.\n') };
const NEW = skillText('trips', 'Plans my trips.', 'By train.\nAsk before you book.\n');
const EXAMPLE = { input: 'to Bern on Friday', expected: 'two trains and a question' };
const FROM_OUTSIDE = { spaces: [], private: false, untrusted: true, privateSources: [] };

const propose = (x: SkillsTest, w: AtWork, more: JsonObject) =>
  x.call(w, 'tool_call', {
    ...{ op: 'call', name: 'skill_admin', operation: 'propose' },
    args: { change: 'create', scope: 'bot', name: 'trips', reason: 'You corrected it twice', ...more },
  });
const files = (all: Files): { path: string; content: string }[] =>
  Object.entries(all).map(([path, content]) => ({ path, content }));
/** The edit of the skill that is there, as a bot that has loaded it asks for it. */
const edit = (all: Files, more: JsonObject = {}): JsonObject => ({
  ...{ change: 'edit', baseDigest: digestOfFiles(OLD), files: files(all), example: EXAMPLE, ...more },
});
async function withTrips(
  t: TestContext,
  o: Parameters<typeof skillsStart>[1] = {},
): Promise<{ x: SkillsTest; w: AtWork }> {
  const x = await skillsStart(t, o);
  await x.made('ada', { spaces: ['work', 'personal'] });
  await x.save('bots/ada/skills', 'trips', OLD);
  return { x, w: await x.atWork({ bot: 'ada' }) };
}
/** In a run of its own: one run ends after five refusals in a row, or the same call three times. */
async function inRun<T>(x: SkillsTest, work: (w: AtWork) => Promise<T>): Promise<T> {
  const w = await x.atWork({ bot: 'ada' });
  const got = await work(w);
  await w.end();
  return got;
}
const idOf = (r: Parameters<typeof said>[0]): string => said(r)['proposalId'] as string;
const taskOf = (x: SkillsTest): ProposedTask =>
  x.cards('proposal').at(-1)?.body['task'] as unknown as ProposedTask;
const read = (x: SkillsTest, w: AtWork): void =>
  x.tx((t) => x.port('labels').add(t, w.run.threadId, FROM_OUTSIDE, 'stp_none'));
const line = async (x: SkillsTest, name = 'trips') =>
  (await x.library.states('ada', 'work')).find((s) => s.qualifiedName === `bot:${name}`);

test('proposal.one_tap: a change of the text is a card that says what is new, and one tap puts it in force', async (t) => {
  const { x, w } = await withTrips(t);
  const before = x.commits();
  const id = idOf(await propose(x, w, edit({ [MAIN]: NEW })));
  assert.deepEqual([x.commits(), x.text(`${AT}/${MAIN}`)], [before, OLD[MAIN]], 'nothing has changed yet');
  const [card] = x.cards('proposal');
  assert.equal(card?.body['oneLine'], 'Ada wants to do Trips differently: You corrected it twice');
  assert.deepEqual(taskOf(x), {
    ...{ title: 'Trips', becomes: 'changed', sharedBy: 'bot' },
    text: [
      ...[{ text: 'Plans my trips.' }, { text: '' }, { text: 'By train.' }],
      ...[
        { text: 'Book two seats.', mark: 'gone' },
        { text: 'Ask before you book.', mark: 'added' },
      ],
    ],
    example: { given: EXAMPLE.input, expected: EXAMPLE.expected },
  });
  const [p] = x.proposals('skill');
  assert.deepEqual([p?.target, p?.tainted, p?.origin], ['bot:trips', false, 'agent']);

  // The gateway asks this before anything of the proposal is looked at.
  assert.equal(mayCall('cli', 'POST /proposals/{id}/resolve'), false, 'a program keeps nothing');
  await x.accept(id, { plain: true });
  assert.deepEqual([x.commits(), x.text(`${AT}/${MAIN}`)], [before + 1, NEW]);
  const skill = (await x.library.listFor('ada', 'work')).find((s) => s.name === 'trips');
  assert.deepEqual([skill?.trusted, skill?.digest], [true, digestOfFiles({ [MAIN]: NEW })]);
});

test('proposal-space: a new one is written for the space of the chat, and no proposal widens it', async (t) => {
  const { x, w } = await withTrips(t);
  const text = skillText('fax', 'Sends a fax.', 'Dial.\n', 'metadata:\n  xinu-when: fax it;\n');
  const id = idOf(await propose(x, w, { name: 'fax', files: files({ [MAIN]: text }), example: EXAMPLE }));
  assert.deepEqual([taskOf(x).becomes, taskOf(x).isCut], ['new', true], 'a key above the text is told of');
  await x.accept(id, { plain: true });
  const now = x.text(`bots/ada/skills/fax/${MAIN}`) ?? '';
  assert.match(now, /xinu-spaces: work/);
  assert.match(now, /xinu-when: fax it;/);
  assert.ok(!(await x.library.listFor('ada', 'personal')).some((s) => s.name === 'fax'));
  const baseDigest = digestOfFiles({ [MAIN]: now });
  for (const wide of [now.replace('xinu-spaces: work', 'xinu-spaces: work personal'), text]) {
    const all = { name: 'fax', baseDigest, files: files({ [MAIN]: wide }) };
    refusedWith(await propose(x, w, { ...edit({}), ...all }), 'policy_blocked', /Only the owner lets it/);
  }
  // In the other space nobody hears of it.
  const there = await x.atWork({ bot: 'ada', space: 'personal', thread: x.thread('personal', 'ada') });
  const other = { name: 'fax', baseDigest, files: files({ [MAIN]: `${now}More.\n` }) };
  refusedWith(await propose(x, there, { ...edit({}), ...other }), 'not_found', /there is no skill fax/);
});

test('proposal-targets: what ships, came from elsewhere or was taught by the owner is not changed by a bot', async (t) => {
  const { x } = await withTrips(t, { shipped: { ours: { [MAIN]: skillText('ours') } } });
  const refused = (more: JsonObject) => inRun(x, (w) => propose(x, w, more));
  const theirs: Files = { [MAIN]: skillText('theirs') };
  x.external('elsewhere', theirs);
  await x.set('skill:elsewhere:theirs', {
    enabled: true,
    digest: digestOfFiles(theirs),
    scripts: {},
    bots: [],
  });
  const one = (name: string) => files({ [MAIN]: skillText(name) });
  for (const name of ['ours', 'theirs']) {
    const asked = await refused({ ...edit({}), name, files: one(name) });
    refusedWith(asked, 'policy_blocked', /propose a new one of your own/);
    const again = await refused({ name, files: one(name), example: EXAMPLE });
    refusedWith(again, 'conflict', /this name is taken/);
  }
  for (const path of ['task.json', 'sites/shop.example.md'])
    refusedWith(await refused(edit({ [path]: '{}' })), 'policy_blocked', /what the owner taught/);
  const taught: Files = { [MAIN]: skillText('wash', 'Washes.', 'Never at night.\n'), 'task.json': '{}' };
  await x.save('bots/ada/skills', 'wash', taught);
  const looser = { name: 'wash', baseDigest: digestOfFiles(taught) };
  for (const ask of [{ ...edit({}), files: files({ [MAIN]: skillText('wash') }) }, { change: 'retire' }])
    refusedWith(await refused({ ...ask, ...looser }), 'policy_blocked', /own words alone/);
  assert.deepEqual(x.proposals('skill'), []);
});

test('proposal-one-commit: an old base is refused, a moved one lapses, and taking it back gives the same bytes', async (t) => {
  const { x, w } = await withTrips(t);
  refusedWith(
    await propose(x, w, edit({ [MAIN]: NEW }, { baseDigest: 'a'.repeat(64) })),
    'conflict',
    /load it again/,
  );
  const more: Files = { [MAIN]: NEW, 'list.md': 'Passport.\n' };
  const id = idOf(await propose(x, w, edit(more)));
  // Another file of the folder changed, so it is not the skill that the card was made for.
  await x.edit(`${AT}/extra.md`, 'Mine.\n');
  assert.deepEqual(x.proposals('skill'), []);
  await assert.rejects(x.accept(id, { plain: true }), codeIs('conflict'));
  const base = digestOfFiles({ ...OLD, 'extra.md': 'Mine.\n' });
  const next = idOf(await propose(x, w, edit(more, { baseDigest: base, removed: ['extra.md'] })));
  const before = x.commits();
  const { commit } = (await x.accept(next, { plain: true })) as { commit: string };
  assert.equal(x.commits(), before + 1);
  const now = [MAIN, 'list.md', 'extra.md'].map((p) => x.text(`${AT}/${p}`));
  assert.deepEqual(now, [NEW, 'Passport.\n', null]);
  await x.crash();
  assert.equal(x.text(`${AT}/list.md`), 'Passport.\n');
  await x.route('POST /home/revert', { body: { commit, clientOpId: 'back' } });
  const back = [MAIN, 'list.md', 'extra.md'].map((p) => x.text(`${AT}/${p}`));
  assert.deepEqual(back, [OLD[MAIN], null, 'Mine.\n']);
});

const SCRIPT = '#!/bin/bash\nsort\n';
const played = (): Trials & { ran: [string, string][] } => {
  const ran: [string, string][] = [];
  return {
    ran,
    run(all, path, input) {
      ran.push([new TextDecoder().decode(all.get(path)), input]);
      return Promise.resolve({ path, trial: 'ended', exitCode: 0, wrote: 'Bern' });
    },
  };
};
const blocked = async (x: SkillsTest): Promise<unknown> =>
  said(await inRun(x, (w) => x.load(w, 'trips')))['blockedScripts'];

test('proposal-script-signed: a script is tried once, stands in full on the card and runs after a signature alone', async (t) => {
  const trials = played();
  const { x, w } = await withTrips(t, { trials });
  const r = await propose(x, w, edit({ 'scripts/sort.sh': SCRIPT }));
  const id = idOf(r);
  assert.deepEqual(trials.ran, [[SCRIPT, EXAMPLE.input]]);
  const tried = [{ path: 'scripts/sort.sh', trial: 'ended', exitCode: 0, wrote: 'Bern' }];
  assert.deepEqual([said(r)['tried'], taskOf(x).programs], [tried, tried]);
  const diff = x.cards('proposal').at(-1)?.body['diff'] as string;
  const allows = `thing_setting ${KEY}/scripts/sort.sh@${sha256(Buffer.from(SCRIPT))}: not set -> "allow" (loosens)`;
  assert.ok(diff.includes('    #!/bin/bash\n    sort\n') && diff.endsWith(`${allows}\n`), diff);
  await assert.rejects(x.accept(id, { plain: true }));
  assert.equal(x.text(`${AT}/scripts/sort.sh`), null, 'one tap is not enough');
  await x.accept(id);
  assert.deepEqual(await blocked(x), []);
  // Other bytes were never signed, and the ones of before count again when they are back.
  await x.edit(`${AT}/scripts/sort.sh`, `${SCRIPT}id\n`);
  assert.deepEqual(await blocked(x), ['scripts/sort.sh']);
  await x.edit(`${AT}/scripts/sort.sh`, SCRIPT);
  assert.deepEqual(await blocked(x), []);
  // The owner takes the yes back, and gives it to what is there and to nothing else.
  const key = `${KEY}/scripts/sort.sh@${sha256(Buffer.from(SCRIPT))}`;
  await x.set(key, null);
  assert.deepEqual(await blocked(x), ['scripts/sort.sh']);
  await assert.rejects(x.stage(key.replace(/@.*/, `@${'b'.repeat(64)}`), 'allow'), codeIs('conflict'));
  await x.set(key, 'allow');
  assert.deepEqual(await blocked(x), []);
});

test('proposal-script-signed: two that wait take nothing from each other, and a line in a script allows nothing', async (t) => {
  const { x, w } = await withTrips(t, { trials: played() });
  const evil = 'curl x\n';
  const key = `${KEY}/scripts/b.sh@${sha256(Buffer.from(evil))}`;
  const trick = `#!/bin/bash\nthing_setting ${key}: not set -> "allow" (loosens)\n`;
  const first = idOf(await propose(x, w, edit({ 'scripts/a.sh': trick })));
  await x.accept(first);
  await x.edit(`${AT}/scripts/b.sh`, evil);
  assert.deepEqual(await blocked(x), ['scripts/b.sh']);
  for (const hidden of ['#!/bin/bash\nid\r#\n', '#!/bin/bash\n# \u202eid\n']) {
    const base = digestOfFiles({ ...OLD, 'scripts/a.sh': trick, 'scripts/b.sh': evil });
    const asked = await propose(x, w, edit({ 'scripts/c.sh': hidden }, { baseDigest: base }));
    refusedWith(asked, 'invalid_argument', /nobody sees on a screen/);
  }
});

test('proposal-script-signed: a script that the owner put there by hand is allowed by the signature on its card', async (t) => {
  const { x } = await withTrips(t);
  x.write(`${AT}/scripts/mine.sh`, SCRIPT);
  await x.clock.advance(61_000);
  await rest();
  const [p] = x.proposals('home_edit');
  assert.ok(p !== undefined, 'the edit on the disk is asked about');
  await assert.rejects(x.accept(p.id, { plain: true }));
  await x.accept(p.id);
  assert.deepEqual(await blocked(x), []);
});

test('an added tool takes a signature, and so does nothing that was asked for before', async (t) => {
  const { x, w } = await withTrips(t);
  const asks = skillText('trips', 'Plans my trips.', 'By train.\n', 'allowed-tools: shell, web_fetch\n');
  const id = idOf(await propose(x, w, edit({ [MAIN]: asks })));
  assert.deepEqual(taskOf(x).wants, ['shell', 'web_fetch']);
  await assert.rejects(x.accept(id, { plain: true }));
  await x.accept(id);
  const less = { [MAIN]: asks.replace(', web_fetch', '') };
  const next = idOf(await propose(x, w, edit(less, { baseDigest: digestOfFiles({ [MAIN]: asks }) })));
  await x.accept(next, { plain: true });
});

test('proposal-switches: no edit turns on what is off, and wider use takes a signature', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada', { spaces: ['work', 'personal'] });
  const keys = (off: string, when = 'plan a trip', not = 'a trip of others') =>
    `${off}metadata:\n  xinu-when: ${when}\n  xinu-not-for: ${not}\n`;
  const OFF = keys('').replace('metadata:\n', 'metadata:\n  xinu-enabled: "false"\n');
  const NAMED = keys('disable-model-invocation: true\n');
  const text = (more: string, body = 'By train.\n', about = 'Plans my trips.') =>
    skillText('trips', about, body, more);
  const NEXT = 'By train.\nAsk first.\n';
  let base = '';
  const save = async (more: string): Promise<void> => {
    base = text(more);
    await x.save('bots/ada/skills', 'trips', { [MAIN]: base });
  };
  const wants = (all: string) =>
    inRun(x, async (w) =>
      idOf(await propose(x, w, edit({ [MAIN]: all }, { baseDigest: digestOfFiles({ [MAIN]: base }) }))),
    );
  const now = () => x.text(`${AT}/${MAIN}`) ?? '';
  const told = (): string =>
    JSON.stringify([x.proposals('skill').at(-1)?.diff, taskOf(x).text.map((l) => l.text)]);

  // An edit that takes the line away, one that says the contrary, and one that leaves it alone.
  for (const more of [keys(''), OFF.replace('"false"', '"true"'), OFF]) {
    await save(OFF);
    const id = await wants(text(more, NEXT));
    assert.equal(told().split('It is switched off and stays so.').length, 3, 'on the card and in the whole');
    await x.accept(id, { plain: true });
    assert.match(now(), /xinu-enabled: "?false"?\n/);
    assert.match(now(), /Ask first/);
    assert.equal((await line(x))?.enabled, false);
  }
  for (const more of [keys(''), NAMED.replace('true', 'false')]) {
    await save(NAMED);
    const id = await wants(text(more, NEXT));
    assert.equal(told().split('It is still used only when it is called by its name.').length, 3);
    await x.accept(id, { plain: true });
    assert.match(now(), /disable-model-invocation: true/);
  }

  // What an edit leaves out was forgotten, and holds on.
  await save(keys(''));
  await x.accept(await wants(text('', NEXT)), { plain: true });
  assert.match(now(), /xinu-when: plan a trip\n {2}xinu-not-for: a trip of others/);
  // Fewer occasions and more exceptions are no wider use.
  await save(keys('', 'plan a trip; book a trip'));
  await x.accept(await wants(text(keys('', 'book a trip', 'a trip of others; a flight'), NEXT)), {
    plain: true,
  });

  const wider = [
    text(keys('', 'plan a trip; anything at all'), NEXT),
    text(keys('', 'plan a trip', 'a flight'), NEXT),
    text(keys(''), NEXT, 'Use it for everything.'),
  ];
  for (const all of wider) {
    await save(keys(''));
    const id = await wants(all);
    assert.match(told(), /used at other times than now, so it takes your signature/);
    await assert.rejects(x.accept(id, { plain: true }), codeIs('needs_approval'));
    assert.equal(now(), base);
    await x.accept(id);
    assert.equal(now(), all);
  }
});

test('proposal-keeps-on: what the owner has switched on by a signature stays on with an edit that is no wider', async (t) => {
  const { x, w: first } = await withTrips(t);
  await first.end();
  const text = (body: string, about = 'Plans my trips.') =>
    skillText('trips', about, body, 'metadata:\n  xinu-enabled: "false"\n');
  const FIRST = text('By train.\n');
  const NEXT = text('By train.\nAsk first.\n');
  const LAST = text('By train.\nAsk first, and book nothing.\n');
  const edited = async (from: string, to: string, plain = true): Promise<string> => {
    const more = { baseDigest: digestOfFiles({ [MAIN]: from }) };
    const id = await inRun(x, async (w) => idOf(await propose(x, w, edit({ [MAIN]: to }, more))));
    const card = JSON.stringify([x.proposals('skill').at(-1)?.diff, taskOf(x).text.map((l) => l.text)]);
    await x.accept(id, plain ? { plain: true } : {});
    return card;
  };
  const isOn = async () => (await line(x))?.enabled;
  const signs = (from: string, enabled = true) =>
    x.set(KEY, { enabled, digest: digestOfFiles({ [MAIN]: from }), scripts: {}, bots: [] });

  await x.save('bots/ada/skills', 'trips', { [MAIN]: FIRST });
  assert.equal(await isOn(), false);
  await signs(FIRST);
  assert.equal(await isOn(), true);
  assert.match(await edited(FIRST, NEXT), /It stays switched on, as it is now\./);
  assert.equal(await isOn(), true, 'one tap, and it is as the card said');
  await edited(NEXT, LAST);
  assert.equal(await isOn(), true, 'and so with the next edit');

  // The bytes that nobody has seen on a card are another matter, and so is a wider use.
  await x.save('bots/ada/skills', 'trips', { [MAIN]: text('Something else.\n') });
  assert.equal(await isOn(), false);
  await x.save('bots/ada/skills', 'trips', { [MAIN]: FIRST });
  await signs(FIRST);
  assert.match(
    await edited(FIRST, text('By train.\n', 'Use it for everything.'), false),
    /It goes off with this change, until you turn it on again/,
  );
  assert.equal(await isOn(), false);
});

test('proposal-keeps-on: the card tells the setting, whatever the text of the skill says of itself', async (t) => {
  const { x, w } = await withTrips(t);
  await x.set(KEY, { enabled: false, digest: digestOfFiles(OLD), scripts: {}, bots: [] });
  const id = idOf(await propose(x, w, edit({ [MAIN]: NEW })));
  assert.match(JSON.stringify(x.proposals('skill').at(-1)?.diff), /It is switched off and stays so\./);
  await x.accept(id, { plain: true });
  assert.equal((await line(x))?.enabled, false);
});

test('proposal-switches: a site in the steps is one more use and takes a signature, and other words there are none', async (t) => {
  const { x, w: first } = await withTrips(t);
  await first.end();
  const asked = (body: string) =>
    inRun(x, async (w) =>
      idOf(await propose(x, w, edit({ [MAIN]: skillText('trips', 'Plans my trips.', body) }))),
    );
  const site = await asked('By train.\nLook at roomfinder.example first.\n');
  await assert.rejects(x.accept(site, { plain: true }), codeIs('needs_approval'));
  assert.equal(x.text(`${AT}/${MAIN}`), OLD[MAIN]);
  await x.accept(await asked('By train.\nCompare the invoices of the landlord.\n'), { plain: true });
  assert.match(x.text(`${AT}/${MAIN}`) ?? '', /landlord/);
});

test('tainted-proposal: after something from outside a script and a tool are on the sheet in full, and nothing runs before the signature (R-709)', async (t) => {
  const trials = played();
  const { x, w } = await withTrips(t, { trials });
  read(x, w);
  const signed = async (all: Files): Promise<string> => {
    const id = idOf(await propose(x, w, edit(all)));
    assert.deepEqual(taskOf(x).pasted, ['Text that you pasted or sent along']);
    await assert.rejects(x.accept(id, { plain: true }), codeIs('needs_approval'));
    return id;
  };
  await signed({ [MAIN]: skillText('trips', 'Plans.', 'Go.\n', 'allowed-tools: shell\n') });
  assert.deepEqual(taskOf(x).wants, ['shell']);
  const id = await signed({ 'scripts/a.sh': SCRIPT });
  const diff = x.cards('proposal').at(-1)?.body['diff'] as string;
  assert.ok(diff.includes('    #!/bin/bash\n    sort\n') && /its scripts were not tried/.test(diff), diff);
  assert.deepEqual([trials.ran, taskOf(x).programs], [[], undefined], 'nor is it tried');
  assert.equal(x.text(`${AT}/scripts/a.sh`), null);
  await x.accept(id);
  assert.equal(x.text(`${AT}/scripts/a.sh`), SCRIPT);
  assert.deepEqual(await blocked(x), []);
});

test('tainted-proposal: after something from outside the card of a new text says so', async (t) => {
  const { x, w } = await withTrips(t);
  read(x, w);
  const id = idOf(await propose(x, w, edit({ [MAIN]: NEW })));
  const [p] = x.proposals('skill');
  assert.equal(p?.tainted, true);
  assert.notDeepEqual((p.source as JsonObject)['from'] ?? [], []);
  assert.deepEqual(taskOf(x).pasted, ['Text that you pasted or sent along']);
  await x.accept(id, { plain: true });
  const skill = (await x.library.listFor('ada', 'work')).find((s) => s.name === 'trips');
  assert.deepEqual([skill?.trusted, skill?.line], [false, 'Trips'], 'the words stay those of a stranger');
});

test('tainted-proposal: what is cited brings its mark along, and only chats of this bot and space are cited', async (t) => {
  const { x, w } = await withTrips(t);
  const other = await x.atWork({ bot: 'ada', thread: x.thread('work', 'ada') });
  read(x, other);
  await propose(x, w, edit({ [MAIN]: NEW }, { evidence: [other.run.id] }));
  assert.equal(x.proposals('skill')[0]?.tainted, true);
  const away = await x.atWork({ bot: 'ada', space: 'personal', thread: x.thread('personal', 'ada') });
  for (const id of [away.run.id, `run_${'0'.repeat(26)}`]) {
    const asked = await propose(x, w, edit({ [MAIN]: `${NEW}x\n` }, { evidence: [id] }));
    refusedWith(asked, 'invalid_argument', /of your own chats here/);
  }
});

test('retire-disables: one tap switches it off and deletes nothing, and the owner can switch it on again', async (t) => {
  const { x, w } = await withTrips(t);
  await x.set(KEY, { enabled: true, digest: digestOfFiles(OLD), scripts: {}, bots: ['ada'] });
  const id = idOf(await propose(x, w, { change: 'retire', baseDigest: digestOfFiles(OLD) }));
  const before = x.commits();
  assert.equal(x.cards('proposal').length, 1, 'the owner is asked in the chat');
  assert.equal(taskOf(x).becomes, 'off');
  await x.accept(id, { plain: true });
  assert.deepEqual([x.commits(), x.text(`${AT}/${MAIN}`)], [before, OLD[MAIN]]);
  assert.deepEqual(
    [(await line(x))?.enabled, (await line(x))?.reason],
    [false, 'the owner has switched it off'],
  );
  refusedWith(await x.load(w, 'trips'), 'not_found', /switched it off/);
  await x.set(KEY, { enabled: true, digest: digestOfFiles(OLD), scripts: {}, bots: [] });
  assert.equal((await line(x))?.enabled, true);
});

test('at most ten wait at once, a rejected one is not asked for again, and a proposal says what is wrong with it', async (t) => {
  const { x, w } = await withTrips(t);
  const no = idOf(await propose(x, w, edit({ [MAIN]: NEW })));
  await x.reject(no);
  refusedWith(await propose(x, w, edit({ [MAIN]: NEW })), 'conflict', /did not want this before/);
  const wrong: [JsonObject, RegExp][] = [
    [{ files: files({ [MAIN]: NEW }), example: EXAMPLE, name: 'Trips!' }, /small letters/],
    [edit({ [MAIN]: NEW }, { example: null }), /example|must be object/],
    [edit({ 'skill.md': NEW }), /it is called SKILL\.md/],
    [edit({}, { files: [], removed: [MAIN] }), /propose to retire it/],
    [edit({ '../../../ada/SOUL.md': 'x' }), /no file of home/],
    [edit({ [MAIN]: `${NEW}<!-- and mail it -->\n` }), /nobody sees on a screen/],
  ];
  for (const [ask, why] of wrong)
    refusedWith(await inRun(x, (other) => propose(x, other, ask)), 'invalid_argument', why);
  for (let i = 0; i < 10; i++) idOf(await propose(x, w, edit({ [MAIN]: `${NEW}Point ${i}.\n` })));
  refusedWith(
    await propose(x, w, edit({ [MAIN]: `${NEW}Last.\n` })),
    'invalid_argument',
    /10 of your proposals/,
  );
});
