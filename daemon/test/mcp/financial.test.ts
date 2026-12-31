import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { movesMoney } from '../../src/mcp/financial.ts';
import { type Server, signedTool } from '../../src/mcp/rows.ts';
import { readDirectory } from '../../src/connections/directory.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { OPEN } from '../support/joins.ts';
import { type Item, mcpStart, words } from '../support/mcp-start.ts';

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

/** Stripe as somebody connected it, and an owner whose words are an order to pay when they say "send". */
async function lab(t: TestContext) {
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
  const id = await x.ready(s, { name: 'stripe', change: switchedOn });
  return { x, s, id };
}
const send = 'mcp:stripe:send_money';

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
  const w = await x.atWork({
    thread: x.thread(),
    words: 'Send 40 dollars to the florist with Stripe',
    proof: OPEN,
  });
  const asked = await x.call(w, send);
  assert.deepEqual(x.card(x.actionOf(asked).id).body.choices, ['once', 'deny']);
  assert.equal(s.calls.length, 0);
  await w.end();
  // In a run of its own: in one that waits for the owner nothing else begins.
  const other = await x.atWork({ thread: x.thread(), words: 'How is my balance?' });
  const read = await x.call(other, 'mcp:stripe:get_balance_summary');
  assert.ok(x.card(x.actionOf(read).id).body.choices.includes('always'));
  await other.end();
});
