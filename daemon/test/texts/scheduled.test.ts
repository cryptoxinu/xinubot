import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, OrderedTextParams, TextWorkList, TextWorkOrder } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { renewalNotice, setupNotice } from '../../src/connectors/apple-messages/order-notices.ts';
import { LIFETIME, textLimits } from '../../src/connectors/apple-messages/text-schedule.ts';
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

const zone = 'America/New_York';
const twice = { kind: 'cron', expr: '0 8,19 * * *', tz: 'owner' } as const;
test('texts.work: local morning and evening count every recipient on both sides of a clock change', () => {
  const now = Date.parse('2027-03-10T05:00:00Z');
  const limits = textLimits({ trigger: twice }, { days: 10 }, 2, zone, now);
  assert.equal(limits?.timeZone, zone);
  assert.equal(limits?.perDay, 4);
  assert.equal(limits?.perRun, 2);
  assert.equal(limits?.total, 40);
  assert.equal(limits?.expiresAt, Date.parse('2027-03-20T04:00:00Z'));
  const earlier = Date.parse('2027-03-12T15:00:00Z');
  assert.equal(
    textLimits({ trigger: twice, expiresAt: earlier }, { days: 3 }, 1, zone, now)?.expiresAt,
    earlier,
  );
  assert.equal(textLimits({ trigger: twice }, { times: 3 }, 2, zone, now)?.total, 6);
  assert.equal(
    textLimits({ trigger: { kind: 'webhook', hook: 'news' } }, { compose: true }, 1, zone, now),
    null,
  );
});

test('texts.work: a signature covers 180 days but the total covers the whole order', () => {
  const now = Date.parse('2027-03-10T05:00:00Z');
  const end = Date.parse('2027-09-26T04:00:00Z');
  const duration = textLimits({ trigger: twice }, { days: 200 }, 2, zone, now);
  const dated = textLimits({ trigger: twice, expiresAt: end }, { compose: true }, 2, zone, now);
  const counted = textLimits({ trigger: twice }, { times: 400 }, 2, zone, now);
  for (const limits of [duration, dated, counted]) {
    assert.ok(limits);
    assert.equal(limits.expiresAt, now + LIFETIME);
    assert.deepEqual([limits.perRun, limits.perDay, limits.total], [2, 4, 800]);
    assert.match(limits.schedule ?? '', /800 texts in all.*signature/i);
  }
  const hourly = { ...twice, expr: '0 * * * *' };
  const year = textLimits({ trigger: hourly }, { days: 365 }, 1, 'UTC', Date.parse('2027-01-01T00:30:00Z'));
  assert.equal(year?.total, 365 * 24 - 1);
  const ongoing = textLimits({ trigger: twice }, { compose: true }, 2, zone, now);
  assert.equal(ongoing?.expiresAt, now + LIFETIME);
  assert.equal(ongoing?.total, undefined);
});

test('texts.work: the closed phone hears once per open problem and returns to its card', async (t) => {
  const x = await alone(t, []);
  const { d } = x;
  const thread = await d.thread();
  d.phone.close();
  const work = sha256Hex('morning');
  const update = (ended: boolean) =>
    d.host.store.tx((tx) => {
      setupNotice(tx, thread, 'morning', 1, false);
      renewalNotice(tx, thread, work, ended, !ended);
    });
  update(false);
  await x.hears((p) => p.body.includes('Scheduled texts are paused'));
  await x.hears((p) => p.body.includes('ends within a day'));
  update(true);
  update(true);
  await x.sent();
  const notices = (await x.heard()).filter(
    (p) => p.kind === 'notice' && p.url.startsWith('xinubot://thread/' + thread + '/card/'),
  );
  assert.equal(notices.length, 2, x.why());
  const renewal = notices.find((p) => p.body.includes('ends within a day'));
  assert.ok(renewal?.cardId);
  assert.equal(renewal.url, 'xinubot://thread/' + thread + '/card/' + renewal.cardId);
  assert.match(
    String(d.rows("SELECT body ->> '$.text' AS text FROM cards WHERE id=?", renewal.cardId)[0]?.['text']),
    /ended/,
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
  const order = "Text Sam 'Good morning' every day at 8 for three days.";
  const words = 'Good morning';
  const sent: string[] = [];
  let refuse = false;
  let account = '';
  let installed = '';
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
      if (
        last?.type === 'tool_result' ||
        last?.text?.includes('has gone out. Do not write or send it again.')
      )
        return says('Done.');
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
        trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' },
        tools: ['draft_message'],
        acts: [
          { tool: 'draft_message', operation: 'send', account, to: [SAM], text: { exact: words, days: 3 } },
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
  const { d } = x;
  for (const name of ['connections', 'apple-messages', 'voices', 'outbound', 'triggers'])
    assert.equal(await d.host.need(name), 'ready', x.why());
  account = await connectTexts({ phone: app(d.phone) });
  keeps({ d }, 'Sam', SAM);
  const open = new OpenApp(d.phone, () => d.host.clock.now());
  await open.open();
  const { runId } = await open.say(await d.thread(), order);
  assert.ok(typeof runId === 'string');
  assert.equal(await d.settled(runId), 'succeeded', x.why());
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
  assert.ok(card.order.ownId);
  assert.equal(
    d.rows("SELECT own_id FROM automations WHERE slug='morning'")[0]?.['own_id'],
    card.order.ownId,
  );
  assert.equal(card.order.exactSha256, sha256Hex(words));
  assert.equal(card.order.destinations?.[0]?.chat, direct.chat);
  assert.equal(card.order.perDay, 1);
  const local = Temporal.Instant.fromEpochMilliseconds(card.order.issuedAt).toZonedDateTimeISO(
    card.order.timeZone ?? 'UTC',
  );
  assert.equal(card.order.total, 3);
  const after = local.add({ days: local.hour >= 8 ? 4 : 3 }).startOfDay();
  assert.equal(card.order.expiresAt, after.epochMilliseconds);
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
