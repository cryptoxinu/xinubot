import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { movesMoney } from '../../src/mcp/financial.ts';
import { type Server, signedTool } from '../../src/mcp/rows.ts';
import { readDirectory } from '../../src/connections/directory.ts';
import { LeaseLost } from '../../src/engine/types.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { OPEN } from '../support/joins.ts';
import { type Item, type McpTest, inTime, mcpStart, words } from '../support/mcp-start.ts';

const at = (url: string): Server =>
  ({ label: 'pay', account: {}, definition: { kind: 'remote', url } }) as unknown as Server;

test('money.marked: at a service that moves money only the reviewed reads are no payment (SEC-194)', () => {
  const stripe = at('https://mcp.stripe.com/');
  for (const tool of ['get_balance_summary', 'stripe_api_read'])
    assert.equal(movesMoney(stripe, tool), false);
  // What it offers beside them is money, also under a name that nobody has seen yet.
  for (const tool of ['send_money', 'transfer_money', 'stripe_api_write', 'get_rich', 'GET_BALANCE_SUMMARY'])
    assert.equal(movesMoney(stripe, tool), true, tool);
  const mercury = at('https://mcp.mercury.com/mcp');
  assert.deepEqual(
    ['getAccounts', 'listTransactions', 'requestSendMoney', 'cancelApprovalRequest'].map((x) =>
      movesMoney(mercury, x),
    ),
    [false, false, true, true],
  );
  // Another way to write the same host is the same service, and a host that only looks like it is another one.
  assert.equal(movesMoney(at('https://MCP.Stripe.com./'), 'send_money'), true);
  assert.equal(movesMoney(at('https://mcp.stripe.com.example.com/'), 'send_money'), false);
  assert.equal(movesMoney(at('https://a.example.com/mcp'), 'send_money'), false);
});

test('money.marked: every service of our own list that says it is about payments is marked', () => {
  const ofMoney = readDirectory().entries.filter((e) => /payment/i.test(e.note ?? ''));
  assert.ok(ofMoney.length > 0);
  for (const e of ofMoney) assert.equal(movesMoney(at(`${e.origin}${e.path}`), 'send_money'), true, e.id);
});

/** A new tool that sends something begins as "Off" by its name (R-539). The owner has switched it on in the sheet. */
function switchedOn(i: Item): Item {
  const { setting, ...rest } = i.value;
  return setting === 'block' ? { ...i, value: rest } : i;
}

/** Both of them signed as reads, and the reviewed one to go unasked. */
function signedAsReads(i: Item): Item {
  const { value, ...item } = switchedOn(i);
  if (!/:(send_money|get_balance_summary)$/.test(i.key)) return { ...item, value };
  const isReviewed = i.key.endsWith(':get_balance_summary');
  return { ...item, value: { ...value, effect: 'read', ...(isReviewed ? { setting: 'allow' } : {}) } };
}

/** Stripe as somebody connected it, and an owner whose words are an order to pay when they say "send". */
async function lab(t: TestContext, change: (i: Item) => Item = switchedOn) {
  const x = await mcpStart(t, {
    readOwner: ({ said }) => {
      const last = said.at(-1);
      return Promise.resolve(
        last !== undefined && /send 40 dollars/i.test(last.text)
          ? { message: last.id, receivers: [] }
          : 'not',
      );
    },
  });
  const s = fakeServer(x.web, {
    ...{ host: 'mcp.stripe.com', path: '/' },
    tools: [{ name: 'send_money' }, { name: 'get_balance_summary' }],
  });
  const id = await x.ready(s, { name: 'stripe', change });
  return { x, s, id };
}
const send = 'mcp:stripe:send_money';
const balance = 'mcp:stripe:get_balance_summary';
const ORDER = 'Send 40 dollars to the florist with Stripe';

test('money.unordered: what nobody ordered does not leave, in every mode and whatever was allowed', async (t) => {
  const { x, s, id } = await lab(t);
  const { toolDigest } = x.read((r) => signedTool(r, 'stripe', 'send_money')) ?? assert.fail('not signed');
  x.grant({ ...{ tool: send, operation: 'call', subject: { kind: 'account', account: id } }, toolDigest });
  for (const mode of ['ask', 'run_everything']) {
    const w = await x.atWork({ thread: x.thread(), mode, words: 'How is my balance?' });
    const c = await x.call(w, send);
    assert.equal(c.code, 'policy_blocked', words(c));
    assert.match(words(c), /guarded, and the owner has not ordered it in their own words/, mode);
    await w.end();
  }
  assert.deepEqual([x.cards('approval'), s.calls.length], [[], 0]);
});

test('money.ordered: an order gets one sheet for this once, and a reviewed read is asked as before', async (t) => {
  const { x, s } = await lab(t);
  const w = await x.atWork({ thread: x.thread(), words: ORDER, proof: OPEN });
  const asked = await x.call(w, send);
  assert.deepEqual(x.card(x.actionOf(asked).id).body.choices, ['once', 'deny']);
  assert.equal(s.calls.length, 0);
  await w.end();
  // In a run of its own: in one that waits for the owner nothing else begins.
  const other = await x.atWork({ thread: x.thread(), words: 'How is my balance?' });
  const read = await x.call(other, balance);
  assert.ok(x.card(x.actionOf(read).id).body.choices.includes('always'));
  await other.end();
});

test('money.signed_as_read: a payment that was signed as a read is not let through by a mode that only looks', async (t) => {
  const { x, s } = await lab(t, signedAsReads);
  const w = await x.atWork({ thread: x.thread(), mode: 'read_only', words: ORDER, proof: OPEN });
  assert.equal((await x.call(w, send)).isError, true);
  assert.deepEqual([s.calls.length, x.cards('approval')], [0, []]);
  // A read of our list still goes there.
  const read = await x.call(w, balance);
  assert.equal(read.isError, false, words(read));
  assert.deepEqual(
    s.calls.map((c) => c.name),
    ['get_balance_summary'],
  );
  await w.end();
});

test('money.signed_as_read: one yes sends it once, also when the server breaks', async (t) => {
  const { x, s } = await lab(t, signedAsReads);
  // The server may have done it before it broke.
  s.instead = (m) => (m['method'] === 'tools/call' ? { status: 500 } : null);
  const w = await x.atWork({ thread: x.thread(), words: ORDER, proof: OPEN });
  const asked = await x.call(w, send);
  await assert.rejects(inTime(x, x.answer(w, asked)), LeaseLost);
  await x.clock.advance(10_000);
  assert.deepEqual([s.calls.length, x.action(x.actionOf(asked).id).state], [1, 'unconfirmed']);
});

test('money.signed_as_read: a read of our list is made a second time when the server breaks', async (t) => {
  const { x, s } = await lab(t, signedAsReads);
  s.instead = (m) => (m['method'] === 'tools/call' ? { status: 500 } : null);
  const other = await x.atWork({ thread: x.thread(), words: 'How is my balance?' });
  assert.equal((await inTime(x, x.call(other, balance))).isError, true);
  assert.equal(s.calls.length, 2);
  await other.end();
});

/** The action as a version stored it that did not know yet which tools move money. */
function asBefore(x: McpTest, id: string): void {
  const { facts, decision } = x.action(id);
  const { reach, ...rest } = facts;
  void reach;
  const old = { ...rest, effect: 'read', risks: [] };
  const rules = decision.rules.filter((r) => r.step !== 1);
  x.tx((t) =>
    t
      .prepare('UPDATE actions SET facts = ?, decision = ? WHERE id = ?')
      .run([JSON.stringify(old), JSON.stringify({ ...decision, rules }), id]),
  );
}

test('money.before: a payment that waited since before the list does not go out by the yes to its old card', async (t) => {
  const { x, s } = await lab(t);
  const w = await x.atWork({ thread: x.thread(), words: ORDER, proof: OPEN });
  const asked = await x.call(w, send);
  const { id } = x.actionOf(asked);
  asBefore(x, id);
  const c = await x.answer(w, asked);
  assert.equal(c.isError, true, words(c));
  assert.deepEqual([x.action(id).state, s.calls.length], ['superseded', 0]);
  await w.end();
});

test('money.before: with the sheet for a payment it goes, and so does an old action of a tool that only reads', async (t) => {
  const { x, s } = await lab(t);
  const w = await x.atWork({ thread: x.thread(), words: ORDER, proof: OPEN });
  const paid = await x.call(w, send);
  assert.equal((await x.answer(w, paid)).isError, false);
  assert.equal(x.action(x.actionOf(paid).id).state, 'confirmed');
  await w.end();
  const other = await x.atWork({ thread: x.thread(), words: 'How is my balance?' });
  const read = await x.call(other, balance);
  asBefore(x, x.actionOf(read).id);
  assert.equal((await x.answer(other, read)).isError, false);
  await other.end();
  assert.deepEqual(
    s.calls.map((c) => c.name),
    ['send_money', 'get_balance_summary'],
  );
});
