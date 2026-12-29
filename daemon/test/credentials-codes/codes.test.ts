import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ConnectionView, NoticeCard, OwnerCodeSource, OwnerSigned } from '@xinu/proto';
import { rootOf, rowOf } from '../../src/connections/rows.ts';
import { registerCodeRule } from '../../src/connectors/shared/codes.ts';
import { CodeSources, LOOK_MS } from '../../src/credentials/codes.ts';
import { changeAttempt, endAttempt, insertAttempt } from '../../src/credentials/rows.ts';
import { epochOf } from '../../src/engine/rows.ts';
import type { Logger } from '../../src/log.ts';
import { registeringAs } from '../../src/registry.ts';
import { type Store, openOf } from '../../src/store/index.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Mail } from '../support/fake-mail/box.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';
import { CARD, codeIs } from '../support/temp-store.ts';

const SITE = 'acc_01JZ0000000000000000005TE1';
const SHOP = 'codes@shop.example';
const CODE = '482913';
const words = (code: string): string => `Your sign-in code is ${code}. It expires in ten minutes.`;

/** A real mailbox behind the real reader, a site of the same space, and the keeper of what its owner signs. */
async function lab(t: TestContext) {
  const x: MailTest = await mailStart(t);
  const source = await x.link('google', sam);
  const w = await x.atWork();
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config,
           created_at)
         VALUES (?, 'work', 'site', 'shop.example', 'https://shop.example', 'ok', 0, 1, 1, 1, ?, ?)`,
      )
      .run([
        SITE,
        JSON.stringify({ connection: { service: 'site.address', inForce: 1, since: 1, deadlines: [] } }),
        x.clock.now(),
      ]),
  );
  const store = {
    readTx: (f: Parameters<typeof x.read>[0]) => x.read(f),
    tx: (f: Parameters<typeof x.tx>[0]) => x.tx(f),
  } as unknown as Store;
  const sources = new CodeSources({
    ...{ clock: x.clock, log: { error: () => undefined } as unknown as Logger, store: () => store },
    ...{ audit: () => x.port('audit'), readers: () => [x.mailPort.codes] },
  });
  registeringAs('test', () => {
    registerCodeRule(sources);
  });
  let made = 0;
  const s = {
    ...{ x, source, sources },
    /** The owner signs in at the site, and it waits for a code. */
    begins(run = w.ctx.run.id): string {
      const id = `try-${++made}`;
      const at = x.clock.now();
      x.tx((tx) => {
        const who = { id, account: SITE, card: CARD, device: x.phone.deviceId, run, lease: 'lse_1' };
        const page = { document: 'doc-1', binding: 1, stage: `stg-${made}`, endsAt: at + 300_000 };
        insertAttempt(tx, { ...who, ...page }, at);
        changeAttempt(tx, id, { phase: 'code' });
      });
      return id;
    },
    ends(id: string, outcome: 'ok' | 'unconfirmed' = 'ok'): void {
      x.tx((tx) => endAttempt(tx, id, outcome, x.clock.now()));
    },
    comes: (m: Partial<Mail> = {}): Mail =>
      x.box(sam).put({
        ...{ from: `Shop <${SHOP}>`, subject: 'Your code', text: words(CODE), at: x.clock.now() + 1000 },
        ...{ headers: proofLines('google', 'shop.example'), ...m },
      }),
    find: (signIn: string, typed = CODE) =>
      inTime(x, sources.find({ signIn, account: SITE, typed: sources.mark(typed) })),
    read: (signIn: string, isOver = (): boolean => false) =>
      inTime(x, sources.read({ signIn, account: SITE, until: x.clock.now() + LOOK_MS, isOver })),
    offers: (): (NoticeCard & { id: string })[] =>
      x
        .read((r) =>
          r
            .prepare(
              "SELECT id, body FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = 'code_source'",
            )
            .all([]),
        )
        .map((c) => ({ ...(JSON.parse(String(c['body'])) as NoticeCard), id: String(c['id']) })),
    signed(change: Partial<OwnerCodeSource> = {}): { body: OwnerCodeSource; signed: OwnerSigned } {
      const body: OwnerCodeSource = {
        ...{ v: 1, kind: 'code_source', expiresAt: x.clock.now() + 60_000, epoch: x.read(epochOf) },
        ...{ deviceId: x.phone.deviceId, nonce: 'n', account: SITE, source, sender: SHOP, ...change },
      };
      return { body, signed: x.phone.sign(body) };
    },
    says(change: Partial<OwnerCodeSource> = {}): void {
      const { body, signed } = s.signed(change);
      x.tx((tx) => {
        sources.accept(tx, SITE, body, signed, x.phone.deviceId);
      });
    },
    /** From the first sign-in, for which they typed the code, to their signature. */
    async agreed(): Promise<void> {
      const id = s.begins();
      s.comes();
      await x.clock.advance(2000);
      s.ends(id);
      await s.find(id);
      s.says();
      await x.clock.advance(1000);
    },
  };
  return s;
}

test('code.offer: after a sign-in for which the owner typed the code, one card says where it came from', async (t) => {
  const s = await lab(t);
  const id = s.begins();
  s.comes();
  s.comes({
    ...{ from: 'Bank <codes@bank.example>', text: words('551204') },
    headers: proofLines('google', 'bank.example'),
  });
  await s.x.clock.advance(2000);
  s.ends(id);
  await s.find(id, '482 913');
  const [offer, ...more] = s.offers();
  assert.deepEqual([offer?.actions, more], [['read_codes', 'ack'], []]);
  const { sourceName, ...codes } = offer?.codes ?? assert.fail('no offer');
  assert.deepEqual(codes, { account: SITE, site: 'shop.example', source: s.source, sender: SHOP });
  assert.match(offer?.text ?? '', /codes@shop\.example/);
  assert.ok(sourceName.length > 0 && (offer?.text ?? '').includes(sourceName));
  assert.ok(!s.x.written().includes(CODE), 'the code is written down nowhere');

  // It is asked once, whatever they say.
  const again = s.begins();
  s.comes({ text: words('730218') });
  await s.x.clock.advance(2000);
  s.ends(again);
  await s.find(again, '730218');
  assert.equal(s.offers().length, 1);
});

for (const [why, first] of [
  ['the code came from nowhere that is known', (s) => void s.comes({ text: words('551204') })],
  ['nobody proves who sent it', (s) => void s.comes({ headers: [] })],
  [
    'two senders sent the same one',
    (s) => {
      s.comes();
      s.comes({ from: 'Bank <codes@bank.example>', headers: proofLines('google', 'bank.example') });
    },
  ],
] satisfies [string, (s: Awaited<ReturnType<typeof lab>>) => void][])
  test(`code.offer: there is none when ${why}`, async (t) => {
    const s = await lab(t);
    const id = s.begins();
    first(s);
    await s.x.clock.advance(2000);
    s.ends(id);
    await s.find(id);
    assert.deepEqual(s.offers(), []);
  });

test('code.offer: there is none for work that is not the owner’s, and none when the sign-in did not work', async (t) => {
  const s = await lab(t);
  // Where a run comes from is fixed once it is said; only the test makes one of another origin.
  s.x.tx((tx) => {
    openOf(tx).db.exec('DROP TRIGGER runs_origin_stays');
  });
  const other = await s.x.atWork({ origin: 'other' });
  // A site has one sign-in at a time.
  for (const [run, outcome] of [
    [other.ctx.run.id, 'ok'],
    [undefined, 'unconfirmed'],
  ] as const) {
    const id = s.begins(run);
    s.comes();
    await s.x.clock.advance(2000);
    s.ends(id, outcome);
    await s.find(id);
  }
  assert.deepEqual(s.offers(), []);
});

test('code.read: with one signature the next code of that sender is read, and only while the site waits for it', async (t) => {
  const s = await lab(t);
  const early = s.begins();
  s.comes();
  await s.x.clock.advance(2000);
  assert.equal(await s.read(early), null, 'nothing is read without a signature');
  s.ends(early, 'unconfirmed');
  await s.agreed();
  assert.deepEqual(s.offers(), [], 'the card is answered');

  const id = s.begins();
  // The message takes its time.
  s.x.clock.setTimer(7000, () => {
    s.comes({ text: words('730218'), at: s.x.clock.now() });
  });
  assert.equal(await s.read(id), '730218');
  assert.ok(!s.x.written().includes('730218'));
  s.ends(id);
  s.comes({ text: words('551204') });
  await s.x.clock.advance(2000);
  assert.equal(await s.read(id), null, 'the sign-in is over');
});

test('code.read: the owner is asked when none comes in time, when two come, and when somebody else sends one', async (t) => {
  const s = await lab(t);
  await s.agreed();
  const began = s.x.clock.now();
  const late = s.begins();
  assert.equal(await s.read(late), null);
  assert.ok(s.x.clock.now() - began <= LOOK_MS + 5000);
  s.ends(late, 'unconfirmed');
  const two = s.begins();
  for (const code of ['730218', '551204']) s.comes({ text: words(code) });
  await s.x.clock.advance(2000);
  assert.equal(await s.read(two), null);
  s.ends(two, 'unconfirmed');
  await s.x.clock.advance(2000);
  const forged = s.begins();
  s.comes({ text: words('730218'), headers: [] });
  s.comes({
    ...{ from: 'Bank <codes@bank.example>', text: words('551204') },
    headers: proofLines('google', 'bank.example'),
  });
  await s.x.clock.advance(2000);
  assert.equal(await s.read(forged), null);
  s.comes({ text: words('118820') });
  await s.x.clock.advance(2000);
  assert.equal(await s.read(forged, () => true), null, 'it was stopped meanwhile');
});

test('code.signature: only what was offered is taken, and a changed row or a lost device lets nothing be read', async (t) => {
  const s = await lab(t);
  assert.throws(() => s.says(), codeIs('conflict'), 'nothing was offered');
  const id = s.begins();
  s.comes();
  await s.x.clock.advance(2000);
  s.ends(id);
  await s.find(id);
  assert.throws(() => s.says({ sender: 'codes@bank.example' }), codeIs('conflict'));
  s.says();
  const rule = { space: 'work', account: SITE, source: s.source, sender: SHOP };
  const reads = (m = {}): boolean => s.x.read((r) => s.sources.reads(r, { ...rule, ...m }));
  assert.equal(reads(), true);
  for (const m of [{ sender: 'codes@bank.example' }, { source: SITE }, { space: 'personal' }])
    assert.equal(reads(m), false, JSON.stringify(m));

  const config = s.x.row(SITE)['config'] as string;
  const put = (text: string): void =>
    void s.x.tx((tx) => tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([text, SITE]));
  put(config.replace(SHOP, 'codes@bank.example'));
  assert.deepEqual([reads(), reads({ sender: 'codes@bank.example' })], [false, false]);
  put(config);
  assert.equal(reads(), true);
  s.x.tx((tx) => tx.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([s.x.phone.deviceId]));
  assert.equal(reads(), false);
  // Nothing says "Stop" here, so the owner may be asked again.
  assert.equal(
    s.x.read((r) => s.sources.compares(r, rule)),
    true,
  );
});

test('code.stop: the page of the mailbox names the site, and “Stop” ends it for good', async (t) => {
  const s = await lab(t);
  await s.agreed();
  const page = s.x.read((r) => rootOf(r, rowOf(r, s.source)).id);
  const shown = async (): Promise<ConnectionView['codesFor']> => (await s.x.view(page)).codesFor;
  assert.deepEqual(await shown(), [{ account: SITE, site: 'shop.example', sender: SHOP }]);
  const id = s.begins();
  s.comes({ text: words('730218') });
  await s.x.clock.advance(2000);
  s.x.tx((tx) => {
    s.sources.stop(tx, SITE, s.x.phone.deviceId);
  });
  assert.equal(await s.read(id), null);
  assert.equal(await shown(), undefined);
  s.ends(id);
  await s.find(id, '730218');
  assert.deepEqual(s.offers(), [], 'nobody asks again');
});
