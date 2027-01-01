import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { SiteChoice } from '../../src/browser/new-site.ts';
import { type BrowserLab, SPACE, browserLab } from '../support/browser-lab.ts';
import { said, words } from '../support/core-tools.ts';

const HOST = 'shop.example.org';
const SITE = `https://${HOST}`;

/** The real choice on the real store. No page is opened, so it needs no Chrome. */
async function lab(t: TestContext) {
  const x: BrowserLab = await browserLab(t);
  /** An account with the name that the owner gave it, for these bots. */
  const put = (name: string, label: string, bots: string[], more: JsonObject = {}): string => {
    const id = x.site(name, HOST, { allowed: false, principal: `${name}@example.com`, ...more });
    x.p.tx((q) => q.prepare('UPDATE accounts SET label = ? WHERE id = ?').run([label, id]));
    x.p.item('thing_setting', `browser.account.${id}`, bots);
    return id;
  };
  const rows = () =>
    x.p
      .read((r) => r.prepare("SELECT id, label FROM accounts WHERE kind = 'site' ORDER BY id").all([]))
      .map((r) => ({ id: String(r['id']), label: String(r['label']) }));
  /** What a run gets that these words of the owner began, once and when it asks again. */
  const asks = async (text: string, o: JsonObject = {}, site = SITE): Promise<SiteChoice> => {
    const { another = false, ...how } = o;
    const w = await x.p.atWork({ words: text, ...(how as Record<string, string>) });
    const by = { runId: w.run.id, another: another === true };
    const first = x.browser.chooseSite(SPACE, site, by);
    assert.deepEqual(x.browser.chooseSite(SPACE, site, by), first, 'asked twice');
    await w.end();
    return first;
  };
  return { x, put, rows, asks };
}

test('choose.one: of several accounts the one that this bot may use, and no word of the others', async (t) => {
  const { x, put, rows, asks } = await lab(t);
  put('theirs', 'Secret name', ['second']);
  const mine = put('mine', 'Mine', ['primary']);
  assert.deepEqual(await asks(`Look at ${SITE}`), { account: mine });
  assert.deepEqual(await asks('Go on', {}, `https://www.${HOST}`), { account: mine }, 'www is the same site');
  assert.equal(rows().length, 2);
  x.p.tx((q) => q.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([mine]));
  assert.deepEqual(await asks(`Look at ${SITE}`), { account: mine }, 'a pause makes no second one');
});

test('choose.end: after a choice only the account on the sheet is signed out', async (t) => {
  const { x, put } = await lab(t);
  const one = put('mine', 'Mine', ['primary']);
  const two = put('office', 'At work', ['primary']);
  const w = await x.p.atWork({ words: 'Stop using my login at shop.example.org' });
  const which = await x.call(w, 'sign_in', { op: 'sign_out', site: SITE });
  assert.equal(which.wait, undefined, words(which));
  assert.equal(x.p.cards('approval').length, 0);
  assert.match(words(which), /At work/);
  assert.match(words(which), /Mine/);
  const selected = await x.call(w, 'sign_in', { op: 'sign_out', account: two });
  assert.equal(selected.wait?.needs, 'approval', words(selected));
  assert.equal(x.p.cards('approval').length, 1);
  assert.equal(x.actionOf(selected).target['account'], two);
  assert.match(JSON.stringify(x.p.card(x.actionOf(selected).id).body), /At work/);
  const state = (id: string) =>
    x.p.read((r) => r.prepare('SELECT state FROM accounts WHERE id = ?').get([id]))?.['state'];
  assert.deepEqual([state(one), state(two)], ['ok', 'ok']);
  await x.answer(w, selected);
  assert.deepEqual([state(one), state(two)], ['ok', 'needs_sign_in']);
  await w.end();
});

test('choose.several: the one that the owner named, and else they are asked by the names of this bot alone', async (t) => {
  const { x, put, rows, asks } = await lab(t);
  const [mine, work] = [put('mine', 'Mine', ['primary']), put('work', 'At work', ['primary', 'second'])];
  const theirs = put('theirs', 'Secret name', ['second']);
  assert.deepEqual(await asks(`Order it at ${HOST} with the one at work`), { account: work });
  const both = [mine, work].map((id, n) => ({ account: id, label: ['Mine', 'At work'][n] ?? '' }));
  assert.deepEqual(await asks(`Order it at ${HOST}`), { which: both });
  assert.deepEqual(await asks('Compare Mine and At work'), { which: both });

  // Said earlier in this chat: it is not asked again.
  const thread = x.p.thread();
  await asks('For orders take Mine', { thread });
  assert.deepEqual(await asks('Order it', { thread }), { account: mine });

  const w = await x.p.atWork({ words: `Order it at ${HOST}` });
  const c = await x.call(w, 'sign_in', { op: 'sign_in', site: SITE });
  const { ok, reason, accounts } = said(c);
  assert.deepEqual([c.isError, c.wait, ok, reason], [true, undefined, false, 'needs_owner']);
  assert.deepEqual(accounts, both);
  assert.doesNotMatch(words(c), new RegExp(`Secret name|${theirs}`));
  // Nor by its number: whether there is such an account is not said.
  const byNumber = await x.call(w, 'sign_in', { op: 'sign_in', account: theirs });
  assert.doesNotMatch(words(byNumber), /Secret name|paused|signed in to/);
  await w.end();
  assert.deepEqual([rows().length, x.p.cards('sign_in').length], [3, 0]);
});

test('choose.paused: an account that the owner names while it is paused is told as paused, and no other is taken', async (t) => {
  const { x, put, asks } = await lab(t);
  const [mine, work] = [put('mine', 'Mine', ['primary']), put('work', 'At work', ['primary'])];
  x.p.tx((q) => q.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([work]));
  assert.deepEqual(await asks(`Order it at ${HOST} with the one at work`), { account: work });
  assert.deepEqual(await asks(`Order it at ${HOST}`), { account: mine }, 'nobody named the other one');
  const both = [mine, work].map((id, n) => ({ account: id, label: ['Mine', 'At work'][n] ?? '' }));
  assert.deepEqual(await asks('Compare Mine and At work'), { which: both });

  // Also when it was said earlier in this chat.
  const thread = x.p.thread();
  await asks('For orders take the one at work', { thread });
  assert.deepEqual(await asks('Order it', { thread }), { account: work });

  const w = await x.p.atWork({ words: `Sign in to ${HOST} at work` });
  const c = await x.call(w, 'sign_in', { op: 'sign_in', site: SITE });
  assert.equal(c.isError, true);
  assert.match(words(c), /paused their account At work/);
  assert.equal(x.p.cards('sign_in').length, 0);
  await w.end();
});

test('choose.another: a further account is made when the bot says that the owner wants one, once for each message', async (t) => {
  const { x, put, rows, asks } = await lab(t);
  const mine = put('mine', HOST, ['primary']);
  assert.deepEqual(await asks(`Do not use another account at ${HOST}`), { account: mine });
  const made = await asks(`At ${HOST} take the login that I have for the club too`, { another: true });
  const [second, ...more] = rows().filter((r) => r.id !== mine);
  assert.ok(second !== undefined && more.length === 0);
  assert.deepEqual([made, second.label], [{ account: second.id }, `${HOST} 2`]);
  // The clock is put back while the bot asks: what one message wants is still made once.
  const w = await x.p.atWork({ words: `I have another account at ${HOST}, sign in with that` });
  x.p.clock.set(-3_600_000);
  const by = { runId: w.run.id, another: true };
  const third = x.browser.chooseSite(SPACE, SITE, by);
  assert.deepEqual(x.browser.chooseSite(SPACE, SITE, by), third);
  x.p.clock.set(3_600_000);
  await w.end();
  assert.equal(rows().length, 3);
  // No run that began by itself makes one, whatever stands in its chat.
  const thread = x.p.thread();
  await (await x.p.atWork({ thread, words: `Use another account at ${HOST}` })).end();
  await asks('Go on', { thread, itself: 'automation', another: true });
  assert.equal(rows().length, 3);
});

test('choose.another: the tool hands on what the bot says', async (t) => {
  const { x, put } = await lab(t);
  put('mine', HOST, ['primary']);
  const byTool = await x.p.atWork({ words: `And at ${HOST} with a third one` });
  const choice = t.mock.method(x.browser, 'chooseSite', () => null);
  // One more is a sheet first, for nobody reads their words here.
  const further = await x.call(byTool, 'sign_in', { op: 'sign_in', site: SITE, another: true });
  assert.equal(further.wait?.needs, 'approval', words(further));
  await x.answer(byTool, further);
  await x.call(byTool, 'sign_in', { op: 'sign_in', site: SITE });
  assert.deepEqual(
    choice.mock.calls.map((c) => c.arguments[2]?.another),
    [true, false],
  );
  await byTool.end();
});

test('choose.new: an account that the owner added and gave to nobody is taken, one of another bot never', async (t) => {
  const { x, put, rows, asks } = await lab(t);
  put('theirs', HOST, ['second']);
  const free = x.site('free', HOST, {
    ...{ allowed: false, state: 'needs_sign_in', principal: 'free@example.com' },
    connection: { service: 'site.address', inForce: 0, since: 0, deadlines: [] },
  });
  // Whether they want a login there is judged before this: `order-of-sites.test.ts`.
  assert.deepEqual(await asks(`Order it at ${SITE}`), { account: free });
  assert.equal(rows().length, 2);
});

test('choose.written: where nobody has judged the order, a login at a new site takes its name in the words of the owner', async (t) => {
  const { x, rows } = await lab(t);
  const asked = async (text: string): Promise<SiteChoice> => {
    const w = await x.p.atWork({ words: text });
    const choice = x.browser.chooseSite(SPACE, SITE, { runId: w.run.id, written: true });
    await w.end();
    return choice;
  };
  assert.equal(await asked('Fill in the form of the club for me'), null);
  assert.deepEqual(rows(), []);
  const made = await asked(`Fill in the form at ${SITE}/join for me`);
  assert.ok(made !== null && 'account' in made);
  // One that is there already is used, whatever they call the site.
  assert.deepEqual(await asked('Fill in the form of the club for me'), made);
  assert.deepEqual(
    rows().map((a) => a.id),
    [made.account],
  );
});

test('choose.address: the account keeps the address as it was asked for', async (t) => {
  const { x, asks } = await lab(t);
  const made = await asks(`Order it at https://www.${HOST}`, {}, `https://www.${HOST}`);
  assert.ok(made !== null && 'account' in made);
  const row = x.p.read((r) =>
    r.prepare('SELECT origin_url, label, config FROM accounts WHERE id = ?').get([made.account]),
  );
  assert.deepEqual([row?.['origin_url'], row?.['label']], [`https://www.${HOST}`, HOST]);
  assert.deepEqual((JSON.parse(String(row?.['config'])) as { origins: string[] }).origins, [SITE]);
  assert.deepEqual(await asks(`Order it at ${SITE}`), made, 'the bare name is the same site');
});
