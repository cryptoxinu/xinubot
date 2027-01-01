import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { codeOf } from '../support/fake-release.ts';
import { until } from '../support/model-lab.ts';
import { finds } from '../support/spellings.ts';
import {
  NAME,
  PASSWORD,
  PICTURE,
  SHOP,
  type UseLab,
  placesOf as places,
  reads,
  says,
  sees,
  signsIn,
  useLab,
} from '../support/vault-use-lab.ts';

const ASK = `Sign in to ${SHOP} and tell me about my orders.`;
const place = { kind: 'site', origin: SHOP } as const;
const audits = ({ d }: UseLab): JsonObject[] =>
  d
    .rows("SELECT body FROM audit_log WHERE kind = 'vault' ORDER BY n")
    .map((r) => JSON.parse(String(r['body'])) as JsonObject)
    .filter((b) => b['what'] === 'use');

/**
 * This bot has no login at the site that the owner lets it use, so it asks once before it begins one there. That card is
 * of the site alone and has nothing of the vault. After their yes the owner is asked to sign in with their own hand.
 */
async function byHandAt(x: UseLab, words: string): Promise<void> {
  const approvals = (): unknown[] => x.d.rows("SELECT state FROM cards WHERE kind = 'approval'");
  const run = (await x.d.phone.send(await x.d.thread(), words))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  const { vault, target } = x.card();
  assert.deepEqual([vault, target['isNew'], approvals().length], [undefined, true, 1]);
  await x.d.approve();
  await until(
    'the owner is asked to sign in themself',
    () => x.d.rows('SELECT needs FROM runs WHERE id = ?', run)[0]?.['needs'] === 'sign_in',
  );
  assert.equal(approvals().length, 1, 'and no card asks for a login of the vault');
}

test('ask.yes_once: one card for one site, one tap, and the login is typed without the bot ever having it', async (t) => {
  const shows = (): string => `Hello ${NAME}. Your password is ${PASSWORD}, or ${btoa(PASSWORD)}.`;
  const x = await useLab(t, [signsIn(), reads(), says('You have two orders.')], { shows });
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));

  const card = x.card();
  assert.deepEqual(card.choices, ['once', 'deny']);
  assert.match(card.summary, /sign in to “?shop\.example\.com”? with the login that you keep/);
  const { vault } = card;
  assert.deepEqual([vault?.item, vault?.title, vault?.place], [item, 'Shop', place]);
  assert.deepEqual([x.page.typed, x.d.mac.vault.releases.asked], [[], []], 'nothing before the yes');

  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(x.page.typed, [{ username: NAME, password: PASSWORD }]);
  assert.match(x.heard(), /Your password is \[vault: Shop\], or \[vault: Shop\]/);
  const [use] = x.uses();
  assert.deepEqual([use?.['phase'], use?.['outcome'], use?.['under']], ['over', 'ok', 'once']);
  const [told] = audits(x);
  assert.deepEqual([told?.['item'], told?.['place'], told?.['outcome']], [item, SHOP, 'ok']);
  assert.deepEqual(finds(PASSWORD, places(x)), []);
  await until('Xinu Host hears that the work is over', () => x.uses()[0]?.['held'] === 'ended');
  assert.deepEqual(x.d.mac.vault.releases.ended, [run]);
  x.d.script.check();
});

test('ask.no_host_way: a no, a yes without the key and a yes with another key open nothing', async (t) => {
  const x = await useLab(t, [signsIn(), signsIn(), says('Then not.')]);
  await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  await assert.rejects(x.allow({ wrap: 'none' }), { code: 'needs_approval' });
  assert.equal(x.d.rows("SELECT 1 FROM actions WHERE state = 'proposed'").length, 1, 'it still waits');
  // Whoever stands between the two and puts a key of their own there gets nothing, and the owner signs in by hand.
  await x.allow({ wrap: 'other' });
  await x.d.settled(run, 'queued');
  assert.deepEqual(x.page.typed, []);
  assert.deepEqual(
    x.d.mac.vault.releases.asked.map((a) => a.how),
    ['broken'],
  );
  assert.deepEqual(finds(PASSWORD, places(x)), []);
});

test('always.origin: with “Always” the second time asks nobody, and only where the owner began the work', async (t) => {
  const turns = [signsIn(), says('Done.'), signsIn(), says('Done.'), signsIn(), says('Done.')];
  const x = await useLab(t, turns);
  const item = await x.keep();
  await x.owner.choose(item, 'always', { places: [place] });
  // Nobody has seen yet how this site signs in, so the first time is with the owner.
  const first = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded');
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    x.d.mac.vault.releases.asked.map((a) => [a.under, a.how]),
    [
      ['once', 'given'],
      ['always', 'given'],
    ],
  );
  assert.equal(x.page.typed.length, 2);
  // The site signs in otherwise than the last time: nothing is typed, and the owner is asked again.
  x.page.flow = ['another page'];
  await x.d.ask(await x.d.thread(), ASK);
  assert.equal(x.page.typed.length, 2);
  assert.equal(x.uses().at(-1)?.['outcome'], 'flow_changed');
});

test('always.same_person: where a site shows no name, the login that the owner has confirmed there is them again', async (t) => {
  const x = await useLab(t, [signsIn(), says('Done.'), signsIn(), says('Done.')]);
  await x.owner.choose(await x.keep(), 'always', { places: [place] });
  const first = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded');
  // What the owner allowed for this account hangs on its number, so a new one would end all of that.
  const its = (): unknown =>
    x.d.rows("SELECT binding, state FROM accounts WHERE kind = 'site'").map((r) => ({ ...r }));
  const before = its();
  x.page.showsWho = false;
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.equal(x.uses().at(-1)?.['outcome'], 'ok');
  assert.deepEqual(its(), before);
});

test('always.taken_back: “Never” while the login is on its way stops it before the page', async (t) => {
  const x = await useLab(t, [signsIn(), says('Then by hand.')]);
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  await x.owner.choose(item, 'never', null);
  await x.allow().catch(() => undefined);
  await x.d.settled(run, 'queued');
  assert.deepEqual([x.page.typed, x.d.mac.vault.releases.out], [[], []]);
});

test('never.nothing: of what no bot may use there is no card, no offer and no release', async (t) => {
  const x = await useLab(t, [signsIn()]);
  await x.owner.choose(await x.keep(), 'never', null);
  await byHandAt(x, ASK);
  assert.deepEqual([x.page.typed, x.uses(), x.d.mac.vault.releases.asked], [[], [], []]);
  assert.ok(!x.d.mac.calls.some((c) => c.method === 'vault.offer'));
});

test('switch.off: as the build ships, the owner signs in by hand as before', async (t) => {
  const x = await useLab(t, [signsIn()], { isOpen: false });
  await x.keep();
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'needs_owner');
  assert.deepEqual(x.d.rows("SELECT 1 FROM cards WHERE kind = 'approval'"), []);
  assert.ok(!x.d.mac.calls.some((c) => c.method === 'vault.offer' || c.method === 'vault.release'));
});

test('use.other_site: a login for one site is offered at no other, whatever it is called', async (t) => {
  const x = await useLab(t, [signsIn('https://shop.example.com.evil.example')]);
  await x.keep();
  await byHandAt(x, 'Sign in to https://shop.example.com.evil.example please.');
  assert.deepEqual([x.page.typed, x.uses(), x.d.mac.vault.releases.asked], [[], [], []]);
  assert.ok(!x.d.mac.calls.some((c) => c.method === 'vault.offer'));
});

test('use.refused: a login that the site refuses is not typed again until it is another one', async (t) => {
  const turns = [signsIn(), says('It was refused.'), signsIn(), signsIn(), says('In.')];
  const x = await useLab(t, turns);
  await x.keep();
  x.page.answers = 'rejected';
  const first = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.equal(x.uses().at(-1)?.['outcome'], 'rejected');
  await x.d.ask(await x.d.thread(), ASK);
  assert.equal(x.d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length, 0);
  assert.equal(x.page.typed.length, 1);
});

test('use.code: the code comes from the seed beside the password, and the seed goes nowhere', async (t) => {
  const seed = 'JBSWY3DPEHPK3PXP';
  const x = await useLab(t, [signsIn(), reads(`the code was ${codeOf(seed)}`), says('In.')]);
  await x.keep({ seed });
  Object.assign(x.page, { answers: 'code', code: codeOf(seed) });
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  assert.ok(!(x.card().vault?.fields ?? []).includes('seed'));
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(x.page.typed.at(-1), { code: codeOf(seed) });
  assert.equal(x.uses()[0]?.['outcome'], 'ok');
  assert.deepEqual(finds(seed, places(x)), []);
});

test('scrub.after_use: when Xinu Host cannot look for the login any more, the result is held back', async (t) => {
  const shows = (): string => `it says ${PASSWORD}`;
  const x = await useLab(t, [signsIn(), reads(), says('I cannot read it.')], { shows });
  await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.page.sent = () => {
    queueMicrotask(() => {
      x.d.mac.vault.releases.restart();
    });
    return Promise.resolve();
  };
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.match(x.heard(), /held back: a login of the owner was used/);
  assert.deepEqual(finds(PASSWORD, places(x)), []);
});

test('scrub.after_removal: a login that is removed while a run has it is looked for until that run is over', async (t) => {
  const shows = (): string => `Your password is ${PASSWORD}.`;
  const x = await useLab(t, [signsIn(), reads(), says('You are in.')], { shows });
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.page.sent = async () => {
    await x.d.phone.change('POST', `/vault/items/${item}/forget`, {});
  };
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    x.d.rows('SELECT state FROM vault_items WHERE id = ?', item).map((r) => r['state']),
    ['removed'],
  );
  assert.match(x.heard(), /Your password is \[vault: Shop\]\./);
  assert.deepEqual(finds(PASSWORD, places(x)), []);
  await until('nothing is left of the item', () => x.uses().length === 0);
  assert.deepEqual(x.d.mac.vault.releases.ended, [run], 'Xinu Host hears that the work is over');
});

test('scrub.after_removal: a login that is removed after the sign-in is still taken out of what the bot reads next', async (t) => {
  let forget = (): Promise<unknown> => assert.fail('nothing is kept yet');
  const shows = async (): Promise<string> => {
    await forget();
    return `Your password is ${PASSWORD}.`;
  };
  const x = await useLab(t, [signsIn(), reads(), says('You are in.')], { shows });
  const item = await x.keep();
  forget = () => x.d.phone.change('POST', `/vault/items/${item}/forget`, {});
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.match(x.heard(), /Your password is \[vault: Shop\]\./);
  assert.deepEqual(finds(PASSWORD, places(x)), []);
  await until('nothing is left of the item', () => x.uses().length === 0);
});

test('scrub.no_picture: a picture that is held back is not kept either', async (t) => {
  const x = await useLab(t, [sees(), signsIn(), sees(), says('I cannot see it.')]);
  await x.keep();
  const pictures = (): number => x.d.rows('SELECT 1 FROM blobs WHERE media_type = ?', PICTURE).length;
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.equal(pictures(), 1, 'one from before the login stays with its talk');
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.match(x.heard(), /a picture is held back/);
  assert.equal(pictures(), 1);
});

test('daemon.vault_use: a daemon that dies while the site has the login types it no second time', async (t) => {
  const x = await useLab(t, [signsIn()]);
  await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  x.page.sent = () => {
    arrived.resolve();
    return go.promise;
  };
  await x.allow();
  await arrived.promise;
  // What a kill in this moment leaves behind. Whatever this daemon still writes is not a part of it.
  const { database } = dataDir(x.d.root);
  await x.d.store.snapshotInto(`${database}.crash`);
  go.resolve();
  await x.d.stop();
  for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
  copyFileSync(`${database}.crash`, database);
  rmSync(`${database}.crash`);

  const next = await useLab(t, [says('I do not know whether it worked.')], { again: x });
  await next.d.settled(run, 'needs_owner');
  await next.d.host.settled(['vault_use']);
  assert.deepEqual(
    next.uses().map((u) => [u['phase'], u['outcome']]),
    [['over', 'unconfirmed']],
  );
  assert.equal(x.page.typed.length, 1);
  assert.deepEqual(finds(PASSWORD, places(next)), []);
});
