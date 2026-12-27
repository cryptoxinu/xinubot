import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { digestOf } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { accessText } from '../../src/policy/access.ts';
import { ofBot } from '../../src/policy/signed-words.ts';
import { sendIfAllowed } from '../../src/voices/ports.ts';
import { fakeModule } from '../support/fake-start.ts';
import { manifests, wireAccess } from '../support/full-access.ts';
import { MIRA, type OutboundTest, outboundStart, toMira } from '../support/outbound-start.ts';
import { putItem, signItem } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

// What the owner reads before they sign is what then happens to a message that a bot writes (CHANGES 1404). The words of
// the apps are read from the file that their own tests hold them against, so a sheet that is wrong falls here.

const WORDS = JSON.parse(
  readFileSync(new URL('../../../proto/fixtures/access-words.json', import.meta.url), 'utf8'),
) as Record<'noneSends' | 'onlyReads' | 'grantSends', string>;
const IF_ALLOWED = {
  ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan', intent: 'send_if_allowed' },
  recipients: [{ handle: MIRA, kind: 'to' }],
};
const FULL = { choice: 'on', manifest: digestOf(PRESENT) };

/** The build as it is, with the list of full access that it has. */
async function built(t: TestContext): Promise<OutboundTest> {
  const access = fakeModule('the-list', { wire: (h) => wireAccess(h, manifests(PRESENT), []) });
  const x = await outboundStart(t, { modules: [access] });
  return x;
}
const sign = (x: OutboundTest, kind: string, key: string, value: Json): void =>
  x.tx((tx) => {
    const item = { kind, key, value, at: x.clock.now() };
    putItem(tx, { ...item, by: DEVICE, signature: signItem(x.signer, { ...item, epoch: epochOf(tx) }) });
  });
const sheet = (x: OutboundTest, key: string, value: Json): string =>
  x.store.readTx((r) => accessText(r, key, value)).join('\n');
/** Whether a message that the bot writes goes out without a tap of the owner. */
const goes = async (x: OutboundTest): Promise<boolean> => {
  const d = await x.mail(IF_ALLOWED);
  const [state] = x.states(d);
  assert.equal(x.service.done.length, state === 'sent' ? 1 : 0);
  return state === 'sent';
};

test('said.sheets: this build has what sends without a tap, and both sheets speak of it', async (t) => {
  const x = await built(t);
  assert.notEqual(sendIfAllowed(), null);
  for (const [key, value] of [
    ['full_access', FULL],
    ['send.known', 'send'],
  ] as const) {
    const said = sheet(x, key, value);
    assert.ok(said.includes(WORDS.noneSends), said);
    assert.doesNotMatch(said, /each message that a bot writes waits for your Send/);
  }
});

test('said.grant: a permission that covers the message lets it go without a Send, as its sheet says', async (t) => {
  const x = await built(t);
  x.hasVoice();
  x.grants(toMira, { coversTainted: true, coversDisclosure: true });
  assert.equal(await goes(x), true);
  assert.match(WORDS.noneSends, /A permission that you signed lets each message go that it covers/);
  assert.match(WORDS.grantSends, /^A message that this covers goes out without your Send\./);
});

test('said.unsure: a draft in a voice that it hardly knows waits, with a permission too, as the sheets say', async (t) => {
  const x = await built(t);
  x.hasVoice({ texts: 1 });
  x.grants(toMira, { coversTainted: true, coversDisclosure: true });
  assert.equal(await goes(x), false);
  assert.match(WORDS.noneSends, /and so does each draft that Xinu Bot is unsure of/);
  assert.match(WORDS.grantSends, /A draft that Xinu Bot is unsure of still waits for you/);
});

test('said.mode: a bot that works without asking sends with no permission, as the sheets say', async (t) => {
  const x = await built(t);
  x.hasVoice();
  sign(x, 'bot_permission', 'primary.mode', 'run_everything');
  assert.equal(await goes(x), true);
  assert.equal(x.count('SELECT count(*) AS n FROM grants'), 0);
  assert.match(WORDS.noneSends, /work without asking needs no permission: it sends to people you have/);
  assert.match(
    ofBot('primary.mode', 'run_everything')?.join(' ') ?? '',
    /sends messages .* without your Send/,
  );
});

test('said.access: full access by itself sends none, whatever is chosen for messages, and its sheet says so', async (t) => {
  const x = await built(t);
  x.hasVoice();
  sign(x, 'thing_setting', 'full_access', FULL);
  sign(x, 'thing_setting', 'send.known', 'send');
  assert.equal(await goes(x), false);
  assert.match(WORDS.noneSends, /^In this version full access lets no bot send by itself\./);
  assert.match(
    sheet(x, 'send.known', 'send'),
    /This choice counts once you have signed for a version that can send/,
  );
});
