import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, OrderedTextParams, TextWorkList, TextWorkOrder } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { textLimits } from '../../src/connectors/apple-messages/text-schedule.ts';
import { TEXT_WORK } from '../../src/policy/text-work.ts';
import { alone } from '../alone/lab.ts';
import { WHY } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { InventedTexts } from '../support/fake-texts.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { onEnd } from '../support/on-end.ts';
import { OpenApp } from '../support/open-app.ts';
import { SAM, connectTexts, keeps } from '../support/text-desk.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const zone = 'America/New_York';
const twice = { kind: 'cron', expr: '0 8,19 * * *', tz: 'owner' } as const;
test('texts.work: local morning and evening count every recipient on both sides of a clock change', () => {
  const now = Date.parse('2027-03-10T05:00:00Z');
  const limits = textLimits({ trigger: twice }, { days: 10 }, 2, zone, now);
  assert.equal(limits?.timeZone, zone);
  assert.equal(limits?.perDay, 4);
  assert.equal(limits?.perRun, 2);
  assert.equal(limits?.total, 40);
  assert.equal(textLimits({ trigger: twice }, { times: 3 }, 2, zone, now)?.total, 6);
  assert.equal(
    textLimits({ trigger: { kind: 'webhook', hook: 'news' } }, { compose: true }, 1, zone, now),
    null,
  );
});

test('texts.work: an open app creates the routine and signs its exact words. A real firing sends through policy after it closes', async (t) => {
  TEXT_WORK.open = true;
  onEnd(t, () => {
    TEXT_WORK.open = false;
  });
  const texts = new InventedTexts();
  texts.chat([SAM], { chat: 'old', service: 'sms', lastAt: 1 });
  const direct = texts.chat([SAM], { chat: 'recent', lastAt: 2 });
  const order = "Text Sam 'Good morning' every day at 8 and 19 three times.";
  const words = 'Good morning';
  const sent: string[] = [];
  let refuse = false;
  let account = '';
  let installed = '';
  let d: WholeDaemon;
  const x = await alone(
    t,
    (seen) => {
      const all = textOf(seen);
      const last = seen.blocks.at(-1);
      if (/^BRIEF /m.test(all)) return says(JSON.stringify({ text: words, missing: [] }));
      if (all.includes('<act>')) {
        const message = /id: (\S+) \(new\)/.exec(all)?.[1] ?? '';
        return says(
          JSON.stringify({ ordered: 'yes', time: 'now', is_set: false, message, receivers: ['Sam'] }),
        );
      }
      if (last?.type === 'tool_result') return says('Done.');
      if (all.includes('This work began by itself'))
        return calls({
          name: 'draft_message',
          args: {
            op: 'draft',
            channel: 'text',
            account,
            recipients: [{ handle: SAM }],
            brief: words,
            verbatim: [words],
            intent: 'send_if_allowed',
          },
        });
      if (!last?.text?.includes(order)) return says('{}');
      const automation = {
        name: 'Morning',
        slug: 'morning',
        prompt: 'Send the greeting to Sam.',
        why: WHY,
        trigger: twice,
        tools: ['draft_message'],
        acts: [
          { tool: 'draft_message', operation: 'send', account, to: [SAM], text: { exact: words, times: 3 } },
        ],
      };
      return calls({
        name: 'tool_call',
        args: { op: 'call', name: 'schedule', operation: 'create', args: { automation } },
      });
    },
    {
      rules: mayConnect,
      background: true,
      switches: { 'apple.messages': true },
      fixtures: {
        ...texts.fixtures,
        'apple.messages.order': (p) => {
          installed = (p as { body: string }).body;
          return {};
        },
        'apple.messages.send_ordered': async (p): Promise<Json> => {
          const { actionId, runId, signed, payload, content } = p as unknown as OrderedTextParams;
          const { orderId } = JSON.parse(signed.body) as TextWorkOrder;
          const status = await d.mac.call('daemon.text_order', {
            orderId,
            bodySha256: sha256Hex(signed.body),
            actionId,
            runId,
          });
          assert.equal(status.active, true);
          assert.equal(signed.body, installed);
          assert.equal(content.target['chat'], direct.chat);
          if (refuse) return { error: 'permission_missing' };
          sent.push(Buffer.from(payload, 'base64').toString('utf8'));
          return { level: 'read_back', ref: { chat: direct.chat }, at: d.host.clock.now() };
        },
      },
    },
  );
  d = x.d;
  for (const name of ['connections', 'apple-messages', 'voices', 'outbound', 'triggers'])
    assert.equal(await d.host.need(name), 'ready', x.why());
  account = await connectTexts({ phone: app(d.phone) });
  keeps({ d }, 'Sam', SAM);
  const open = new OpenApp(d.phone, () => d.host.clock.now());
  await open.open();
  const { runId } = await open.say(await d.thread(), order);
  assert.equal(await d.settled(String(runId)), 'succeeded', x.why());
  assert.equal(
    d.rows("SELECT 1 FROM standing_orders WHERE automation='morning' AND revoked_at IS NULL").length,
    1,
    x.why(),
  );
  await x.reaches(
    'the resolved order',
    () => d.rows("SELECT id FROM text_orders WHERE state='pending'").length === 1,
  );
  const { orders } = (await d.phone.call('GET', '/text-orders')) as unknown as TextWorkList;
  const [card] = orders;
  assert.ok(card?.ordered);
  assert.equal(card.order.exactText, words);
  assert.equal(card.order.exactSha256, sha256Hex(words));
  assert.equal(card.order.destinations?.[0]?.chat, direct.chat);
  assert.equal(card.order.perDay, 2);
  assert.equal(card.order.total, 3);
  const key = d.phone.approve;
  assert.ok(key);
  const body = canonicalJson(card.order as unknown as Json);
  await d.phone.change('POST', `/text-orders/${card.order.orderId}/sign`, {
    signed: { body, keyId: key.keyId, signature: key.sign(body) },
  });
  d.phone.close();
  await x.comes('morning');
  assert.deepEqual(sent, [words], x.why());
  assert.equal(
    d.rows(
      "SELECT id FROM actions WHERE tool='draft_message' AND state='confirmed' AND facts ->> '$.own.signedText'=1",
    ).length,
    1,
  );
  refuse = true;
  await x.due('morning');
  const notices = () =>
    d.rows(
      "SELECT body ->> '$.text' AS text FROM cards WHERE kind='notice' AND body ->> '$.code'='draft_not_sent'",
    );
  await x.reaches('one explanation of the failed text', () => notices().length > 0);
  assert.equal(notices().length, 1);
  assert.match(String(notices()[0]?.['text']), /permission.*draft/i);
  assert.deepEqual(sent, [words]);
  assert.equal(
    d.rows(
      "SELECT id FROM actions WHERE tool='draft_message' AND state='failed' AND state_reason='permission_missing'",
    ).length,
    1,
  );
});
