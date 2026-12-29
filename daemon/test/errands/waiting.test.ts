import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MandatesAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { until } from '../support/model-lab.ts';
import {
  VALUES,
  asksFor,
  fillsForm,
  formCard,
  formState,
  signsForm,
  turnsFor,
} from '../support/form-owner.ts';
import { newMac } from '../support/new-mac.ts';
import {
  FORMS,
  KEEPS,
  KEPT,
  KEYED,
  LOST,
  MAILBOX,
  PRESET,
  type PlayedForms,
  playedForms,
} from '../support/played-forms.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { finds } from '../support/spellings.ts';
import { letIn, notMe, purges } from '../support/strangers.ts';
import { onNewMac, pairAgain, resume, usedDaemon } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, items, says } from '../vault/catch-lab.ts';

const [ONE, TWO] = [`${FORMS}/one`, `${FORMS}/two`];
const VALUE = 'Heron#Lamp';

interface FormDay extends WholeDaemon {
  forms: PlayedForms;
}
/** The whole daemon on a machine without Chrome, whose bot fills in these forms one after another. */
async function formDay(t: TestContext, ...addresses: string[]): Promise<FormDay> {
  const now: { d?: FormDay } = {};
  const d = (await wholeDaemon(
    t,
    addresses.flatMap((a) => turnsFor(() => now.d ?? assert.fail('it has not started'), a)),
    { forms: true },
  )) as FormDay;
  now.d = d;
  d.forms = playedForms();
  await plays(d, d.forms);
  return d;
}
async function plays(d: WholeDaemon, forms: PlayedForms): Promise<void> {
  assert.equal(await d.host.need('errands'), 'ready');
  Object.assign(d.host.port('browser'), forms.browser);
}
const offers = async (phone: ScriptedDevice): Promise<unknown[]> =>
  ((await phone.call('GET', '/mandates')) as unknown as MandatesAnswer).waiting;
/** A sheet that is over cannot be changed or signed any more. */
async function isDead(d: WholeDaemon, phone: ScriptedDevice, thread: string): Promise<void> {
  const { id, body } = formCard(d, thread);
  assert.equal(body.offer, undefined, JSON.stringify(body));
  assert.deepEqual(await offers(phone), []);
  const answer = { kind: 'edit', rev: body.record?.rev ?? 1, values: [], submit: true };
  await assert.rejects(phone.change('POST', `/cards/${id}/answer`, { answer }), /conflict/);
}

const planOf = (d: WholeDaemon, id: string): string =>
  String(d.rows('SELECT plan FROM errands WHERE id = ?', id)[0]?.['plan']);
/** Whether any row that a form leaves behind has this in it. */
const isKept = (d: WholeDaemon, words: string): boolean =>
  ['errands', 'errand_lines', 'errand_releases', 'cards', 'events', 'actions'].some((table) =>
    JSON.stringify(d.rows(`SELECT * FROM ${table}`)).includes(words),
  );

test('errand.waiting: a form that waited for a signature is over on another Mac, and is not filled in there', async (t) => {
  const now: { d?: WholeDaemon; thread?: string; id?: string } = {};
  const old = await usedDaemon(t, {
    forms: true,
    turns: turnsFor(() => now.d ?? assert.fail('it has not started'), ONE),
    async before(d) {
      now.d = d;
      await plays(d, playedForms());
      now.thread = await d.thread();
      assert.equal(await d.ask(now.thread, asksFor(ONE)), 'needs_owner', d.lines.slice(-8).join(''));
      now.id = await fillsForm(d, now.thread);
      assert.equal((await offers(d.phone)).length, 1);
    },
  });
  const mac = newMac(t, { disk: old.disk, key: old.key, set: old.set });
  // Put back by a build that fills in no forms, which is all the same to what is kept.
  const d = await onNewMac(t, mac, []);
  const phone = await pairAgain(d, old.d.phone);
  await resume(phone);
  const forms = playedForms();
  await plays(d, forms);
  const { thread, id } = now as { thread: string; id: string };
  assert.equal(formState(d, id), 'interrupted');
  await isDead(d, phone, thread);
  assert.deepEqual(forms.sent, []);
});

test('errand.waiting: a form that was asked for with a device of somebody else is over once the owner says so', async (t) => {
  const d = await formDay(t, ONE);
  const thread = await d.thread();
  const mac = await letIn(d, d.phone);
  const { runId } = await mac.send(thread, asksFor(ONE));
  assert.equal(await d.settled(runId as string), 'needs_owner', d.lines.slice(-8).join(''));
  const { errandId } = formCard(d, thread).body;
  await notMe(d, mac);
  await until('the form is over', () => ['interrupted', 'closed'].includes(formState(d, errandId)));
  await isDead(d, d.phone, thread);
  assert.deepEqual(d.forms.sent, []);
});

test('errand.vault: a password that is noticed late closes the form that waits with it, and is in no form any more', async (t) => {
  const now: { d?: FormDay } = {};
  const turns = [
    ...turnsFor(() => now.d ?? assert.fail(), ONE),
    ...turnsFor(() => now.d ?? assert.fail(), KEEPS).slice(0, 2),
    says('Kept.'),
  ];
  const d = (await wholeDaemon(t, turns, { forms: true })) as FormDay;
  now.d = d;
  d.forms = playedForms();
  await plays(d, d.forms);
  const values = { ...VALUES, 'Why do you write?': `The club knows me as ${VALUE}` };
  // One went out with it, and one waits.
  const [first, second] = [await d.thread(), await d.thread()];
  await d.ask(first, asksFor(ONE));
  const sent = await fillsForm(d, first, values);
  await signsForm(d, first);
  await until('it is sent', () => formState(d, sent) === 'accepted');
  await d.ask(second, asksFor(KEEPS));
  const waits = await fillsForm(d, second, values);
  assert.ok(finds(VALUE, await everywhere(d)).length > 0);
  // What the page sends along unseen has the value in it too, and the sheet knows it by its digest.
  const keepsDigest = () => /"held":\["[0-9a-f]{64} known"\]/.test(planOf(d, waits));
  assert.ok([KEPT, PRESET].every((x) => x.includes(VALUE)) && keepsDigest());

  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.equal(keepsDigest(), false, 'the digest of what the page sends along is still there');
  // Whoever knows the rest of a sentence, or the address, could try guesses against a plain digest of it.
  const guesses = [KEPT, PRESET, values['Why do you write?'], `form ${KEEPS}`];
  assert.deepEqual(
    guesses.filter((x) => isKept(d, sha256Hex(x))),
    [],
    'the value can be guessed by a digest',
  );
  assert.deepEqual([formState(d, sent), formState(d, waits)], ['accepted', 'closed']);
  await isDead(d, d.phone, second);
  assert.match(JSON.stringify(formCard(d, first).body.record), /\[vault: /);
  assert.equal(d.forms.sent.length, 1);
});

test('sheet.along: a form with the key of its own mailbox is laid out and sent, and the key is written down nowhere', async (t) => {
  const d = await formDay(t, KEYED);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, asksFor(KEYED)), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(formCard(d, thread).body.record?.carries?.names, ['access_key']);
  const id = await fillsForm(d, thread);
  assert.match(planOf(d, id), /"held":\["[0-9a-f]{64} access_key"\]/);
  await signsForm(d, thread);
  await until('it is sent', () => formState(d, id) === 'accepted');
  assert.equal(d.forms.sent.length, 1);
  const page = await d.phone.call('GET', '/errands?sent=all');
  assert.deepEqual(
    (page['sent'] as JsonObject[]).map((row) => row['id']),
    [id],
  );
  assert.deepEqual(finds(MAILBOX, await everywhere(d)), []);
  assert.equal(isKept(d, sha256Hex(MAILBOX)), false, 'the key can be guessed by its digest');
  d.store.tx((tx) =>
    tx
      .prepare("UPDATE errands SET state='refused_by_site', step='refused', pressed_at=NULL WHERE id=?")
      .run([id]),
  );
  const refused = await d.phone.call('GET', '/errands?sent=all');
  assert.equal((refused['sent'] as JsonObject[])[0]?.['result'], 'Declined by the site');
});

test('errand.purge: a form that is forgotten leaves none of its words, and the same request is still known', async (t) => {
  const d = await formDay(t, ONE, ONE);
  const [first, second] = [await d.thread(), await d.thread()];
  await d.ask(first, asksFor(ONE));
  const id = await fillsForm(d, first);
  await signsForm(d, first);
  await until('it is sent', () => formState(d, id) === 'accepted');
  const known = () => d.rows('SELECT app_key, state FROM errands WHERE id = ?', id).map((r) => ({ ...r }));
  const before = known();

  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner' AND thread_id = ?", first);
  await purges(d.phone, String(message?.['id']));
  await d.host.port('purger').idle();
  assert.deepEqual(known(), before);
  const rows = ['errands', 'errand_lines', 'errand_releases', 'cards'].flatMap((table) =>
    d.rows(`SELECT * FROM ${table}`),
  );
  assert.doesNotMatch(JSON.stringify(rows), /Robin Lark|I like birds|AB-20417/);

  assert.equal(await d.ask(second, asksFor(ONE)), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(
    formCard(d, second).body.earlier.map((e) => e.errandId),
    [id],
  );
});

test('errand.offer: nothing is there to sign once "Send again" is taken back, or the form is forgotten', async (t) => {
  const d = await formDay(t, ONE, ONE);
  const [first, second] = [await d.thread(), await d.thread()];
  await d.ask(first, asksFor(ONE));
  const sent = await fillsForm(d, first);
  await signsForm(d, first);
  await until('it is sent', () => formState(d, sent) === 'accepted');

  await d.ask(second, asksFor(ONE));
  const id = await fillsForm(d, second);
  /** The owner says on the sheet whether the same request goes out once more. */
  const goesAgain = async (again: boolean): Promise<number> => {
    const sheet = formCard(d, second);
    const answer = { kind: 'edit', rev: sheet.body.record?.rev ?? 0, values: [], submit: true, again };
    await d.phone.change('POST', `/cards/${sheet.id}/answer`, { answer });
    return (await offers(d.phone)).length;
  };
  assert.deepEqual([await goesAgain(true), await goesAgain(false), await goesAgain(true)], [1, 0, 1]);

  // The form alone, while its talk and its run stay.
  await purges(d.phone, id);
  await d.host.port('purger').idle();
  assert.equal(formState(d, id), 'closed');
  assert.deepEqual(await offers(d.phone), []);
});

test('errand.lapsed: a sheet whose time is over is not signed, and nothing of it is typed', async (t) => {
  const d = await formDay(t, ONE);
  const thread = await d.thread();
  await d.ask(thread, asksFor(ONE));
  await fillsForm(d, thread);
  const { id, body } = formCard(d, thread);
  const ends = Date.now() + 60_000;
  await d.phone.change('POST', `/cards/${id}/answer`, {
    answer: {
      ...{ kind: 'edit', rev: body.record?.rev ?? 0, values: [] },
      limit: { ...body.record?.limit, until: ends } as JsonObject,
    },
  });
  d.setClock(5 * 60_000);
  await signsForm(d, thread).catch(() => undefined);
  await d.phone.call('GET', '/mandates');
  assert.notEqual(formState(d, body.errandId), 'running');
  const lines = d.rows('SELECT state FROM errand_lines').map((l) => l['state']);
  assert.ok(lines.every((s) => s === 'planned'));
  assert.deepEqual(d.forms.sent, []);
});

test('errand.list: "What I sent" goes on page by page, also through forms of one moment, and none is on two', async (t) => {
  const now: { d?: FormDay } = {};
  const d = (await wholeDaemon(
    t,
    // The bot asks for each of them, and none is signed.
    [ONE, TWO, LOST].flatMap((a) => turnsFor(() => now.d ?? assert.fail(), a).slice(0, 2)),
    { forms: true },
  )) as FormDay;
  now.d = d;
  await plays(d, playedForms());
  for (const address of [ONE, TWO, LOST]) await d.ask(await d.thread(), asksFor(address));
  // All of one moment, so that the time alone cannot say where the next page begins.
  d.store.tx((x) => x.prepare('UPDATE errands SET created_at = 1000').run([]));
  const seen: string[] = [];
  let query = '?limit=1';
  for (let page = 1; page <= 3; page++) {
    const { errands, more } = (await d.phone.call('GET', `/errands${query}`)) as unknown as {
      errands: { errandId: string; at: number }[];
      more: boolean;
    };
    assert.deepEqual([errands.length, more], [1, page < 3]);
    const [one] = errands;
    seen.push(one?.errandId ?? '');
    query = `?limit=1&before=${one?.at}&beforeId=${one?.errandId}`;
  }
  assert.equal(new Set(seen).size, 3);
  assert.deepEqual((await d.phone.call('GET', '/errands?sent=all'))['sent'], []);
});
