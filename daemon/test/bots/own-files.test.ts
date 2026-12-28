import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BotRecipe, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { readRecipe } from '../../src/bots/recipe.ts';
import { RECIPE, botsStart } from '../support/bots-start.ts';
import type { AtWork } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

type Files = { files: { path: string; commit: string }[] };
type AFile = { text: string; commit: string };

test('bot.read: its own texts with the commit of each, and nothing of the other space', async (t) => {
  const b = await botsStart(t);
  const both = ['work', 'personal'];
  const notes = [
    { name: 'plan', text: 'First this.\n' },
    { name: 'health', text: '---\nsensitive: health\n---\nRest.\n' },
  ];
  await b.made('ada', { spaces: both, recipe: { memory: { core: 'The list is long.\n', notes } } });
  await b.made('cleo');
  await b.edit('bots/ada/memory/personal/MEMORY.md', 'The finch sings.\n');
  await b.edit('bots/ada/notes/home.md', '---\nspace: personal\n---\nAt home.\n');
  await b.edit('bots/ada/notes/loose.md', 'Of no space.\n');
  await b.edit('bots/ada/SOUL.md', 'Ada is brief.\n');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const said = (args: JsonObject) => b.result(w, 'read', args);

  const list = await said({});
  const { files } = list.said as unknown as Files;
  assert.deepEqual(files.map((f) => f.path).sort(), [
    ...['BOT.yaml', 'SOUL.md', 'memory/work/MEMORY.md', 'notes/health.md', 'notes/plan.md'],
  ]);
  for (const f of files) assert.equal(f.commit, b.commitOf(`bots/ada/${f.path}`));

  const soul = await said({ path: 'SOUL.md' });
  const { text, commit } = soul.said as unknown as AFile;
  assert.deepEqual([text, commit], ['Ada is brief.\n', b.commitOf('bots/ada/SOUL.md')]);
  assert.deepEqual(soul.labels, { ...NO_LABELS, spaces: ['work'] });
  assert.equal((await said({ path: 'notes/plan.md' })).labels?.untrusted, true, 'it came in a file');
  const health = (await said({ path: 'notes/health.md' })).labels;
  assert.deepEqual([health?.private, health?.privateSources.length], [true, 1]);

  for (const path of [
    ...['memory/personal/MEMORY.md', 'notes/home.md', 'notes/loose.md', 'none.md'],
    ...['../cleo/SOUL.md', 'bots/cleo/SOUL.md'],
  ])
    await assert.rejects(said({ path }), codeIs('not_found'), path);
  await assert.rejects(said({ bot: 'cleo' }), codeIs('policy_blocked'));
  await assert.rejects(said({ bot: 'nobody' }), codeIs('not_found'));
  // A bot that has one space alone may still hold a note from the time when it had two.
  await b.edit('bots/cleo/notes/loose.md', 'Of no space.\n');
  const cleo = await b.atWork({ thread: b.thread('work', 'cleo') });
  await assert.rejects(b.result(cleo, 'read', { path: 'notes/loose.md' }), codeIs('not_found'));
  const primary = await b.atWork();
  assert.ok(((await b.result(primary, 'read', { bot: 'cleo' })).said as unknown as Files).files.length > 0);
});

test('bot.ask_mode: another mode waits in the talk for the signature, once', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const thread = b.thread('work', 'ada');
  const yaml = b.text('bots/ada/BOT.yaml') ?? '';
  const asks = (at: AtWork, mode: string, more = {}) =>
    b.result(
      at,
      'propose_edit',
      {
        ...{ bot: 'ada', path: 'BOT.yaml', newText: `${yaml}mode: ${mode}\n`, reason: 'You asked for it' },
        baseCommit: b.commitOf('bots/ada/BOT.yaml'),
      },
      more,
    );
  const timed = await b.atWork({ thread, source: 'automation' });
  await assert.rejects(asks(timed, 'read_only', { attended: false }), codeIs('policy_blocked'));
  await timed.end();
  const w = await b.atWork({ thread });
  const ask = (mode: string) => asks(w, mode);
  const { said } = await ask('read_only');
  const { status, pendingId } = said as { status: string; pendingId: string };
  assert.equal(status, 'pending');
  assert.equal(((await ask('read_only')).said as { pendingId: string }).pendingId, pendingId);
  const cards = () =>
    b.read((r) =>
      r.prepare("SELECT state, thread_id, body FROM cards WHERE kind = 'proposal' ORDER BY id").all(),
    );
  const [card, ...others] = cards();
  assert.deepEqual([card?.['state'], card?.['thread_id'], others.length], ['open', w.run.threadId, 0]);
  assert.equal((JSON.parse(String(card?.['body'])) as JsonObject)['proposalId'], pendingId);
  const [p] = b.proposals('rule');
  assert.deepEqual([p?.id, p?.origin, p?.tainted], [pendingId, 'agent', false]);
  const { pending } = await b.route<{ pending: { pendingId: string; diff: string }[] }>('GET /policy');
  assert.deepEqual(
    pending.map((x) => x.pendingId),
    [pendingId],
  );
  assert.match(pending[0]?.diff ?? '', /ada\.mode/);

  // The card takes no yes of its own: it leads to the sheet.
  await assert.rejects(b.accept(pendingId, { plain: true }), codeIs('needs_approval'));
  const mode = () => b.read((r) => b.port('roster').find(r, 'ada'))?.rights.mode;
  assert.equal(mode(), 'ask');
  await b.sign(pendingId);
  assert.equal(mode(), 'read_only');
  assert.equal(cards()[0]?.['state'], 'resolved');

  const next = ((await ask('run_everything')).said as { pendingId: string }).pendingId;
  await b.reject(next);
  assert.equal(cards()[1]?.['state'], 'resolved');
  await assert.rejects(ask('run_everything'), codeIs('conflict'));
  assert.equal(mode(), 'read_only');
});

test('bot.ask_mode_private: what a private chat asked for is told to its own device alone', async (t) => {
  const b = await botsStart(t);
  const thread = b.thread('work', 'primary');
  b.tx((x) => x.prepare("UPDATE threads SET private_to = 'another' WHERE id = ?").run([thread]));
  const w = await b.atWork({ thread });
  const path = 'bots/primary/BOT.yaml';
  await b.result(w, 'propose_edit', {
    ...{ bot: 'primary', path: 'BOT.yaml', newText: `${b.text(path) ?? ''}mode: read_only\n` },
    ...{ baseCommit: b.commitOf(path), reason: 'You asked for it' },
  });
  assert.equal(b.proposals('rule').length, 1);
  const { pending } = await b.route<{ pending: unknown[] }>('GET /policy');
  assert.deepEqual(pending, []);
});

const SOUL = 'You are brief and use no lists.\n';
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const admin = (operation: string, args: JsonObject): Turn['events'] => [
  { tool_call: { name: 'tool_call', args: { op: 'call', name: 'bot_admin', operation, args } } },
  { stop: 'tool_calls' },
];
/** What a model does: it takes the commit from the result that it has just read. */
const proposes = (d: () => WholeDaemon, path: string, newText: () => string, bot = 'primary'): Turn => ({
  get events() {
    const seen = [...JSON.stringify(d().server.calls().at(-1)).matchAll(/commit\\+":\\+"([0-9a-f]{40})/g)];
    const baseCommit = seen.at(-1)?.[1] ?? 'none';
    return admin('propose_edit', {
      bot,
      path,
      newText: newText(),
      baseCommit,
      reason: 'You asked',
    });
  },
});

const skillOf = (name: string, space: string, says: string): string =>
  `---\nname: ${name}\ndescription: ${says}\n${space === '' ? '' : `metadata:\n  xinu-spaces: ${space}\n`}---\n${says}\n`;
async function withSkills(b: Awaited<ReturnType<typeof botsStart>>): Promise<void> {
  await b.made('ada', { spaces: ['work', 'personal'] });
  for (const [name, space] of [
    ['clinic', 'personal'],
    ['clinic-loud', 'Personal'],
    ['clinic-typo', 'privat'],
    ['office', 'work'],
    ['plain', ''],
  ] as const) {
    const says = name.startsWith('clinic') ? `CANARY ${name}.` : `Does ${name}.`;
    await b.edit(`bots/ada/skills/${name}/SKILL.md`, skillOf(name, space, says));
    await b.edit(`bots/ada/skills/${name}/more/steps.md`, `${says}\n`);
  }
}

test('bot.read_skills: a skill of the other space is not there, with none of its files', async (t) => {
  const b = await botsStart(t);
  await withSkills(b);
  const seen = async (space: string): Promise<string[]> => {
    const w = await b.atWork({ thread: b.thread(space, 'ada') });
    const { files } = (await b.result(w, 'read', {})).said as unknown as Files;
    for (const path of ['skills/clinic-typo/SKILL.md', 'skills/clinic-typo/more/steps.md'])
      await assert.rejects(b.result(w, 'read', { path }), codeIs('not_found'), path);
    if (space === 'work')
      for (const path of ['skills/clinic/SKILL.md', 'skills/clinic/more/steps.md'])
        await assert.rejects(b.result(w, 'read', { path }), codeIs('not_found'), path);
    await w.end();
    return files.map((f) => f.path).filter((path) => path.startsWith('skills/'));
  };
  const both = (names: string[]) =>
    names.flatMap((n) => [`skills/${n}/SKILL.md`, `skills/${n}/more/steps.md`]);
  assert.deepEqual(await seen('work'), both(['office', 'plain']));
  assert.deepEqual(await seen('personal'), both(['clinic-loud', 'clinic', 'plain']));
});

test('recipe.export_skills: a skill of the other space stays, and is counted', async (t) => {
  const b = await botsStart(t);
  await withSkills(b);
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const said = await b.admin(w, 'export', { bot: 'ada' });
  const text = readFileSync(join(b.f.dir.root, 'workspaces', w.run.id, 'files', said.path), 'utf8');
  const { recipe } = readRecipe(JSON.parse(text));
  assert.deepEqual(
    recipe.skills.map((s) => [s.name, s.files.length]),
    [
      ['office', 2],
      ['plain', 2],
    ],
  );
  assert.ok(!/CANARY|clinic/.test(text));
  assert.deepEqual(said.removed, [{ kind: 'other_space', count: 3 }]);
});

test('talk.change_how_you_write: a talk changes how the bot writes, and which mode it has', async (t) => {
  let yaml = '';
  const d: WholeDaemon = await wholeDaemon(t, [
    { events: admin('read', { path: 'SOUL.md' }) },
    proposes(
      () => d,
      'SOUL.md',
      () => SOUL,
    ),
    says('It waits for your yes.'),
    says('Yes.'),
    { events: admin('read', { path: 'BOT.yaml' }) },
    proposes(
      () => d,
      'BOT.yaml',
      () => `${yaml}mode: read_only\n`,
    ),
    says('It waits for your signature.'),
  ]);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  const id = await d.thread();
  const card = (): { proposalId?: string } => {
    const [row] = d.rows(
      "SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open' AND thread_id = ?",
      id,
    );
    return JSON.parse((row?.['body'] as string | undefined) ?? '{}') as { proposalId?: string };
  };
  const say = async (text: string): Promise<void> =>
    assert.equal(await d.ask(id, text), 'succeeded', d.lines.slice(-8).join(''));

  await say('Change how you write: shorter, no lists.');
  await d.phone.change('POST', `/proposals/${card().proposalId ?? ''}/resolve`, { decision: 'accept' });
  await d.phone.change('POST', `/threads/${id}/reset`);
  await say('Are you brief now?');
  assert.ok(
    JSON.stringify(d.server.calls().at(-1)).includes(SOUL.trim()),
    'the new character is in the request',
  );

  ({ text: yaml } = (await d.phone.call('GET', '/home/file?path=bots%2Fprimary%2FBOT.yaml')) as {
    text: string;
  });
  await say('From now on only read.');
  const { pending, policyVersion } = (await d.phone.call('GET', '/policy')) as unknown as {
    pending: { pendingId: string; diff: string }[];
    policyVersion: number;
  };
  const [asked] = pending;
  assert.equal(asked?.pendingId, card().proposalId);
  const key = d.phone.approve;
  assert.ok(key !== null);
  const body = canonicalJson({
    ...{ v: 1, kind: 'policy', pendingId: asked?.pendingId ?? '', diffDigest: sha256Hex(asked?.diff ?? '') },
    ...{
      policyVersion,
      expiresAt: d.host.clock.now() + 60_000,
      deviceId: d.phone.id,
      nonce: d.phone.nonce(),
    },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  const authority = { body, keyId: key.keyId, signature: key.sign(body) };
  await d.phone.change('POST', '/policy/confirm', { authority });
  const [mode] = d.rows("SELECT value FROM policy_items WHERE key = 'primary.mode' AND state = 'in_force'");
  assert.equal(mode?.['value'], '"read_only"');
  assert.deepEqual(card(), {});
  d.script.check();
});

test('bot.read_others: who may change the others reads how they are, in the space of its run', async (t) => {
  const b = await botsStart(t);
  const tools = ['bot_admin'];
  await b.made('designer', { spaces: ['work', 'personal'], recipe: { tools } });
  const memory = { core: 'The list is long.\n', notes: [{ name: 'plan', text: 'First this.\n' }] };
  await b.made('ada', { spaces: ['work', 'personal'], recipe: { memory } });
  await b.made('finch', { spaces: ['personal'] });
  await b.edit('bots/ada/SOUL.md', 'Ada is brief.\n');
  const hidden = b.thread('work', 'ada');
  b.tx((x) => x.prepare("UPDATE threads SET private_to = 'another' WHERE id = ?").run([hidden]));
  await (await b.atWork({ thread: hidden })).end();
  const message = b.read((r) => r.prepare('SELECT id FROM messages WHERE thread_id = ?').get([hidden]))?.[
    'id'
  ];
  assert.ok(typeof message === 'string');
  await b.edit(
    'bots/ada/corrections.md',
    [
      '- [work] Say the date. {src: x; origin: owner}',
      '- [personal] The canary sings. {src: x; origin: owner}',
      `- [work] Be kind. {src: ${message}; origin: owner}`,
      '',
    ].join('\n'),
  );
  const w = await b.atWork({ thread: b.thread('work', 'designer') });
  const read = (args: JsonObject) => b.result(w, 'read', { bot: 'ada', ...args });

  const { files } = (await read({})).said as unknown as Files;
  assert.deepEqual(files.map((f) => f.path).sort(), ['BOT.yaml', 'SOUL.md', 'corrections.md']);
  const corrections = await read({ path: 'corrections.md' });
  assert.equal(
    (corrections.said as unknown as AFile).text,
    '- [work] Say the date. {src: x; origin: owner}\n',
  );
  assert.deepEqual(corrections.labels, { ...NO_LABELS, spaces: ['work'] });
  const soul = (await read({ path: 'SOUL.md' })).said as unknown as AFile;
  assert.deepEqual([soul.text, soul.commit], ['Ada is brief.\n', b.commitOf('bots/ada/SOUL.md')]);
  assert.equal((await read({ path: 'BOT.yaml' })).labels?.untrusted, true, 'it came in a file');
  for (const path of ['memory/work/MEMORY.md', 'notes/plan.md', 'memory/personal/MEMORY.md'])
    await assert.rejects(read({ path }), codeIs('not_found'), path);
  await assert.rejects(b.result(w, 'read', { bot: 'finch' }), codeIs('not_found'));
});

test('talk.designer: it reads a bot, proposes a change, and after the yes that bot speaks by it', async (t) => {
  const NEW_SOUL = 'Ada answers in one sentence.\n';
  const d: WholeDaemon = await wholeDaemon(t, [
    { events: admin('read', { bot: 'ada', path: 'SOUL.md' }) },
    proposes(
      () => d,
      'SOUL.md',
      () => NEW_SOUL,
      'ada',
    ),
    says('It waits for your yes.'),
    says('Yes.'),
  ]);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  const designer = readRecipe(
    JSON.parse(
      readFileSync(new URL('../../../recipes/bots/bot-designer.xinu-recipe.json', import.meta.url), 'utf8'),
    ),
  ).recipe;
  await bring(d, 'bot-designer', designer);
  await bring(d, 'ada', RECIPE);
  const threadOf = async (bot: string): Promise<string> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot, space: 'personal' });
    return (thread as { id: string }).id;
  };
  const talk = await threadOf('bot-designer');
  assert.equal(await d.ask(talk, 'Ada talks too much.'), 'succeeded', d.lines.slice(-8).join(''));
  const [asked] = d.rows("SELECT id, target FROM proposals WHERE state = 'open'");
  assert.equal(asked?.['target'], 'bots/ada/SOUL.md', JSON.stringify(d.server.calls().at(-1)).slice(-1500));
  await d.phone.change('POST', `/proposals/${String(asked['id'])}/resolve`, { decision: 'accept' });
  assert.equal(await d.ask(await threadOf('ada'), 'Are you brief now?'), 'succeeded');
  assert.ok(JSON.stringify(d.server.calls().at(-1)).includes(NEW_SOUL.trim()));
  d.script.check();
});

/** A bot from a recipe, that the owner signs on the phone. */
async function bring(d: WholeDaemon, slug: string, recipe: BotRecipe): Promise<void> {
  const input = { slug, spaces: ['personal'], recipe } as unknown as JsonObject;
  await d.phone.change('POST', '/imports', { kind: 'recipe', input });
  const waiting = () => d.rows("SELECT id, diff FROM proposals WHERE state = 'open'")[0];
  await until('the bot is proposed', () => waiting() !== undefined);
  const { id, diff } = waiting() ?? {};
  const key = d.phone.approve;
  assert.ok(key !== null);
  const body = canonicalJson({
    ...{ v: 1, kind: 'proposal', proposalId: String(id), diffDigest: sha256Hex(String(diff)) },
    ...{ confirmReplace: false, expiresAt: d.host.clock.now() + 60_000 },
    ...{ deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  const authority = { body, keyId: key.keyId, signature: key.sign(body) };
  await d.phone.change('POST', `/proposals/${String(id)}/resolve`, { decision: 'accept', authority });
}
