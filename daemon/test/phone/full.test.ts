import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Validator } from '@xinu/proto/validator';
import * as fits from '@xinu/proto/validators';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { setting } from '../support/strangers.ts';
import { MAKES_ADA, madeAda, refused } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// The pages of the full phone app (L25a), each with the routes that it reads and writes. The people of the owner are not
// among them: `/entities` has nobody that answers it before lane L21.

const HEARS = 'I read it.';
const VOICE = 'owner/voices/work-neutral/CARD.md';
const SOUL = 'bots/ada/SOUL.md';

/** A daemon that was used: one answer was paid for, there is a second bot, and something waits for the owner's yes. */
async function used(t: TestContext): Promise<WholeDaemon & { asked: string }> {
  const d = await wholeDaemon(t, [...MAKES_ADA, { events: [{ text: HEARS }, { stop: 'end' }] }]);
  await d.host.need('bots');
  await madeAda(d);
  assert.equal(await d.ask(await d.thread(), 'Read this.'), 'succeeded');
  const parts = { home: d.host.port('homeRepo'), roster: d.host.port('roster') };
  const asked = d.store.tx((tx) => {
    const draft = draftOfFiles(tx, parts, [{ path: 'owner/PROFILE.md', text: 'Drinks tea.\n' }]);
    return d.host.port('proposals').queue(tx, {
      ...{ kind: 'home_edit', origin: 'agent', tainted: false, source: { bot: 'ada' }, ...draft },
    });
  });
  return { ...d, asked };
}

/** What a route answered, when it is what the schema says. */
async function read<T>(d: WholeDaemon, path: string, valid: Validator<T>): Promise<T> {
  const body: unknown = await d.phone.call('GET', path);
  assert.ok(valid(body), `${path}: ${JSON.stringify(valid.faults)}`);
  return body;
}
/** Of a route whose answer the schema leaves open: the fields without which the page of the app shows nothing. */
function has(at: string, body: Json | undefined, fields: Record<string, string>): void {
  for (const [name, type] of Object.entries(fields)) {
    const value = (body as JsonObject | undefined)?.[name];
    assert.equal(Array.isArray(value) ? 'array' : typeof value, type, `${at}: ${name}`);
  }
}
const fileOf = (path: string): string => `/home/file?path=${encodeURIComponent(path)}`;
const historyOf = (path: string): string => `/home/history?path=${encodeURIComponent(path)}`;

test('daemon.phone_full: every page of the full app gets data in the form that the contract names', async (t) => {
  const d = await used(t);

  await t.test('the inbox and what waits for a yes', async () => {
    await read(d, '/inbox', fits.validateInbox);
    const { proposals } = await read(d, '/proposals', fits.validateProposalsPage);
    const mine = proposals.find((p) => p.id === d.asked);
    assert.deepEqual([mine?.target, mine?.tainted], ['owner/PROFILE.md', false]);
    assert.match(mine?.diff ?? '', /^\+Drinks tea\.$/m);
  });

  await t.test('what is known', async () => {
    has('all', await d.phone.call('GET', '/memory/search?space=personal'), { items: 'array' });
    const found = await d.phone.call('GET', '/memory/search?space=personal&q=tea');
    has('one word', found, { known: 'array', said: 'array' });
  });

  await t.test('the rules', async () => {
    const rules = await d.phone.call('GET', '/policy');
    has('/policy', rules, {
      ...{ items: 'array', grants: 'array', denials: 'array', folders: 'array', pending: 'array' },
      ...{ policyVersion: 'number', fullAccess: 'object' },
    });
    has('/policy fullAccess', rules['fullAccess'], { reaches: 'boolean', every: 'object', bots: 'array' });
  });

  await t.test('the texts of the owner, the voices, and their history', async () => {
    const all = await read(d, fileOf('owner/voices'), fits.validateHomeFile);
    assert.ok(all.files?.some((f) => f.path === VOICE));
    const card = await read(d, fileOf(VOICE), fits.validateHomeFile);
    assert.equal(card.cap, 1500);
    has(VOICE, card.data, { features: 'object' });
    await read(d, historyOf('owner'), fits.validateHomeHistory);
  });

  await t.test('a bot', async () => {
    const { bots } = await read(d, '/bots', fits.validateBotsAnswer);
    assert.deepEqual(bots.map((b) => b.slug).sort(), ['ada', 'primary']);
    const one = await d.phone.call('GET', '/bots/ada');
    has('/bots/ada', one, {
      ...{ bot: 'object', role: 'string', rights: 'object', files: 'array', text: 'string' },
      ...{ pending: 'array', counts: 'object' },
    });
    has('its rights', one['rights'], { spaces: 'array', primary: 'boolean', mode: 'string', peers: 'array' });
    has('its counts', one['counts'], { facts: 'number', automations: 'number', threads: 'number' });
    const { commits } = await read(d, historyOf('bots/ada'), fits.validateHomeHistory);
    has('a change', commits[0], {
      ...{ commit: 'string', changeId: 'string', at: 'number', paths: 'array', verb: 'string' },
      ...{ actor: 'string', diff: 'string' },
    });
  });

  await t.test('what was used, and the limits', async () => {
    const usage = await d.phone.call('GET', '/usage');
    has('/usage', usage, {
      ...{ zone: 'string', byDay: 'array', byBot: 'array', byAutomation: 'array', byProvider: 'array' },
      ...{ limits: 'array', credits: 'array', assumedFree: 'object' },
    });
    const sum = (rows: Json | undefined): number =>
      (rows as { costMicro: number }[]).reduce((n, r) => n + r.costMicro, 0);
    assert.ok(sum(usage['byDay']) > 0, 'an answer was paid for');
    assert.equal(sum(usage['byProvider']), sum(usage['byBot']), 'one month, counted in two ways');
    const day = (usage['limits'] as JsonObject[]).find((l) => l['limit'] === 'day');
    has('the limit of a day', day, {
      ...{ spentMicro: 'number', heldMicro: 'number', ceilingMicro: 'number', leftMicro: 'number' },
    });
  });

  await t.test('this Mac, and what was done', async () => {
    await read(d, '/health', fits.validateHealthAnswer);
    const { entries } = await read(d, '/audit?after=0', fits.validateAuditPage);
    assert.ok(entries.length > 0);
    const none = await read(d, '/audit?after=0&q=nobody-wrote-this-word', fits.validateAuditPage);
    assert.deepEqual(none, { entries: [], more: false });
  });

  await t.test('the order of the list, which a later device does not write over', async () => {
    await read(d, '/state?after=0', fits.validateStatePage);
    const order = { sections: [], pinned: ['ada'], hidden: [] };
    const kept = await d.phone.putState('roster', order, 0);
    assert.ok(fits.validateStatePutAnswer(kept));
    await assert.rejects(d.phone.putState('roster', { ...order, pinned: [] }, 0), refused('conflict'));
    const { entries } = await read(d, '/state?after=0', fits.validateStatePage);
    assert.deepEqual(entries.find((e) => e.key === 'roster')?.value, order);
  });
});

test('daemon.phone_full: an edit that is sent twice is done once, and can be taken back', async (t) => {
  const d = await used(t);
  const { commit, text } = await read(d, fileOf(SOUL), fits.validateHomeFile);
  const commits = async (): Promise<number> =>
    (await read(d, historyOf(SOUL), fits.validateHomeHistory)).commits.length;
  const before = await commits();
  const edit = {
    ...{ clientOpId: randomUUID(), path: 'SOUL.md', text: 'Ada reads slowly.\n', baseCommit: commit },
  };
  const first = await d.phone.call('POST', '/bots/ada/files', edit);
  assert.ok(fits.validateFileEditAnswer(first));
  assert.deepEqual(await d.phone.call('POST', '/bots/ada/files', edit), first, 'the same answer');
  assert.equal(await commits(), before + 1);

  // What another device has not seen yet is not written over.
  const late = { path: 'SOUL.md', text: 'Ada reads fast.\n', baseCommit: commit };
  await assert.rejects(d.phone.change('POST', '/bots/ada/files', late), refused('conflict'));

  const back = { clientOpId: randomUUID(), commit: first['changeId'] as string };
  const taken = await d.phone.call('POST', '/home/revert', back);
  assert.ok(fits.validateFileEditAnswer(taken));
  assert.deepEqual(await d.phone.call('POST', '/home/revert', back), taken);
  assert.equal((await read(d, fileOf(SOUL), fits.validateHomeFile)).text, text);
  assert.equal(await commits(), before + 2);

  const yes = { clientOpId: randomUUID(), decision: 'accept', editedText: 'Drinks green tea.\n' };
  const accepted = await d.phone.call('POST', `/proposals/${d.asked}/resolve`, yes);
  assert.ok(fits.validateProposalResolveAnswer(accepted));
  assert.deepEqual(await d.phone.call('POST', `/proposals/${d.asked}/resolve`, yes), accepted);
  const profile = await read(d, fileOf('owner/PROFILE.md'), fits.validateHomeFile);
  assert.equal(profile.text, 'Drinks green tea.\n', 'the words of the owner, and not the proposed ones');

  const away = await d.phone.change('POST', '/bots/ada/archive', { archived: true });
  assert.ok(fits.validateArchiveAnswer(away));
  const gone = await d.phone.change('DELETE', '/bots/ada', { keepKnowledge: true });
  assert.ok(fits.validateBotRemoveAnswer(gone));
  await assert.rejects(d.phone.call('GET', '/bots/ada'), refused('not_found'));
});

test('daemon.phone_full: a rule holds only once it is signed, and a signature on older rules is refused', async (t) => {
  const d = await wholeDaemon(t, []);
  const FETCH = '*/*/web.fetch';
  const stage = async (key: string, value: Json) => {
    const shown = await d.phone.change('POST', '/policy/pending', { items: [setting(key, value)] });
    assert.ok(fits.validatePolicyPendingAnswer(shown));
    assert.equal(shown.diffDigest, sha256Hex(shown.diff), 'what is signed is what is read');
    return shown;
  };
  const confirm = ({ pendingId, diffDigest, policyVersion }: Awaited<ReturnType<typeof stage>>) =>
    d.phone.change('POST', '/policy/confirm', {
      authority: d.phone.own({
        kind: 'policy',
        pendingId,
        diffDigest,
        policyVersion,
      }) as unknown as JsonObject,
    });
  const now = async (key: string): Promise<Json | undefined> =>
    ((await d.phone.call('GET', '/policy'))['items'] as JsonObject[]).find((i) => i['key'] === key)?.[
      'value'
    ];

  const change = await stage(FETCH, 'allow');
  const other = await stage('*/*/web.search', 'allow');
  assert.equal(await now(FETCH), undefined, 'nothing holds before the signature');
  await confirm(change);
  assert.equal(await now(FETCH), 'allow');

  await assert.rejects(confirm(other), refused('conflict'));
  assert.equal(await now('*/*/web.search'), undefined);
  // It lapsed with the signature of the first. The page shows the same change over the rules of now.
  assert.deepEqual((await d.phone.call('GET', '/policy'))['pending'], []);
  await confirm(await stage('*/*/web.search', 'allow'));
  assert.equal(await now('*/*/web.search'), 'allow');
});

test('daemon.phone_full: a limit goes up with a signature, a credit is entered, and a pause ends signed', async (t) => {
  const d = await wholeDaemon(t, [{ events: [{ text: HEARS }, { stop: 'end' }] }]);
  const limitOfDay = async (): Promise<unknown> =>
    ((await d.phone.call('GET', '/usage'))['limits'] as JsonObject[]).find((l) => l['limit'] === 'day')?.[
      'ceilingMicro'
    ];
  const more = 150_000_000;
  await assert.rejects(d.phone.change('POST', '/limits/raise', {}), refused('needs_approval'));
  await d.phone.change('POST', '/limits/raise', {
    authority: d.phone.own({ kind: 'limit', limit: 'day', ceilingMicro: more }) as unknown as JsonObject,
  });
  assert.equal(await limitOfDay(), more);

  await d.phone.change('POST', '/prices', {
    entry: { kind: 'credit', provider: 'fake', loadedMicro: 5_000_000 },
  });
  const [credit] = (await d.phone.call('GET', '/usage'))['credits'] as JsonObject[];
  assert.deepEqual([credit?.['provider'], credit?.['loadedMicro']], ['fake', 5_000_000]);

  const id = await d.thread();
  assert.deepEqual(await d.phone.change('POST', '/pause'), { paused: true });
  const { runId } = await d.phone.send(id, 'Are you there?');
  await assert.rejects(d.phone.change('POST', '/resume'), refused('needs_approval'));
  const [run] = d.rows('SELECT state FROM runs WHERE id = ?', runId as string);
  assert.equal(run?.['state'], 'queued');
  const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
  assert.deepEqual(await d.phone.change('POST', '/resume', { authority }), { paused: false });
  assert.equal(await d.settled(runId as string), 'succeeded', 'what waited goes on');
});

test('daemon.phone_full: what is allowed for good is a list to sign, and its numbers go down with one tap', async (t) => {
  const d = await wholeDaemon(t, []);
  const app = mandateApp(d, d.phone);
  const list = () => read(d, '/mandates', fits.validateMandatesAnswer);
  const site = (origin: string): JsonObject => ({
    ...{ tool: 'web_fetch', operation: 'fetch', subject: { kind: 'site', origin } },
    ...{ coversTainted: true, coversDisclosure: false },
  });
  // As the page asks: once, and again after another look at it.
  const first = await app.stage({ everyday: true, add: [site('https://shop.example')] });
  const books = { everyday: true, add: [site('https://books.example')] };
  const sheet = await app.stage({ ...books, pendingId: first.pendingId });
  assert.ok(fits.validateMandateOffer(sheet));
  assert.deepEqual(
    (await list()).waiting.map((w) => [w.pendingId, w.terms.map((x) => x.grant.subject)]),
    [[first.pendingId, [{ kind: 'site', origin: 'https://books.example' }]]],
    'one list waits, with what was said last',
  );
  assert.equal((await list()).mandates.length, 0, 'nothing holds before the signature');
  await app.confirm(app.sign(sheet));
  const [made] = (await list()).mandates;
  assert.ok(made !== undefined);
  assert.deepEqual([made.state, made.everyday, made.terms[0]?.grant.coversTainted], ['in_force', true, true]);

  // More than was signed, with every number named, as the editor sends it.
  const [term] = made.terms;
  assert.ok(term !== undefined);
  const { mandateId, report, notAfter } = made;
  const add = [{ ...site('https://books.example'), covers: term.grant.covers ?? [], perDay: 20 }];
  const more = await app.stage({ mandateId, report, notAfter, add, awayDays: made.awayDays + 1 });
  await assert.rejects(app.shrink(made, { awayDays: made.awayDays + 1 }), refused('needs_approval'));
  await app.confirm(app.sign(more));
  const [grown] = (await list()).mandates;
  assert.ok(grown !== undefined);
  assert.deepEqual([grown.awayDays, grown.terms[0]?.leftToday], [made.awayDays + 1, 20]);

  const grantId = grown.terms[0]?.grant.grantId ?? '';
  const less = await app.shrink(grown, { terms: [{ grantId, perDay: 5 }], awayDays: 1 });
  assert.ok(fits.validateMandateChangeAnswer(less));
  const [now] = (await list()).mandates;
  assert.deepEqual([now?.awayDays, now?.terms[0]?.leftToday, now?.terms[0]?.grant.perDay], [1, 5, 20]);
  await assert.rejects(app.shrink(grown, { awayDays: 1 }), refused('conflict'));
});
