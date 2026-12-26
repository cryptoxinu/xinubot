import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { positionOf } from '../../src/connectors/mail/positions.ts';
import { MOST_BACK_MS } from '../../src/connectors/mail/poller.ts';
import type { NewItem } from '../../src/connectors/shared/message-source.ts';
import type { MailProvider } from '../support/fake-mail/index.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface Watch {
  x: MailTest;
  id: string;
  /** What whoever waits was told of, by the ids of the mails, in the order in which it came. */
  got: NewItem[];
  gaps: { from: number; to: number }[];
  /** Whether anything waits for new mail. */
  on: boolean;
  /** At which number of batches, counted from 1, the transaction of whoever waits throws, once. */
  failsAt: number;
  /** Until a look that began from now on has ended well. */
  look(): Promise<void>;
  /** Lets this time pass, with whatever it brings. */
  pass(ms: number): Promise<void>;
  ids(): string[];
}
async function watching(t: TestContext, p: MailProvider): Promise<Watch> {
  const w: Partial<Watch> & Pick<Watch, 'got' | 'gaps' | 'on' | 'failsAt'> = {
    ...{ got: [], gaps: [], on: false, failsAt: 0 },
  };
  let batches = 0;
  const x = await mailStart(t, {
    watch: () => ({
      needs: () => (w.on ? [w.id ?? ''] : []),
      found(_, items) {
        if ((batches += 1) === w.failsAt) throw new Error('the disk is full');
        w.got.push(...items);
      },
      gap: (_, __, from, to) => void w.gaps.push({ from, to }),
    }),
  });
  const id = await x.link(p, sam);
  const at = (): number => x.read((r) => positionOf(r, id))?.at ?? 0;
  const pass = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 5000) {
      await x.clock.advance(Math.min(left, 5000));
      // Until nothing is asked any more, so that no question is overtaken by the time.
      for (let n = -1; n !== x.web.asked.length;) {
        n = x.web.asked.length;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    }
  };
  const rest: Pick<Watch, 'x' | 'id' | 'pass' | 'ids' | 'look'> = {
    ...{ x, id, pass, ids: () => w.got.map((i) => i.itemId) },
    async look() {
      const from = x.clock.now();
      for (let n = 0; n < 60; n += 1) {
        await pass(5000);
        if (at() > from) return;
      }
      assert.fail(`no look has ended: ${x.f.lines.slice(-5).join('')}`);
    },
  };
  return Object.assign(w, rest);
}
const both = (name: string, fn: (w: Watch, p: MailProvider) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t) => {
      const w = await watching(t, p);
      await fn(w, p);
      assert.deepEqual(w.x.mails.writes(), []);
    });
};

both(
  'source.positions: nothing is asked while nobody waits, and what is there already is no news',
  async (w) => {
    const { x } = w;
    const box = x.box(sam);
    box.put({ at: x.clock.now() });
    const n = x.mails.asked.length;
    await w.pass(3 * MINUTE);
    assert.equal(x.mails.asked.length, n);
    w.on = true;
    await w.look();
    assert.deepEqual(w.ids(), []);
    const mail = box.put({
      ...{ at: x.clock.now(), subject: 'The offer', from: 'Dana <Dana.Reed@FIRM.example>', labels: ['Work'] },
      headers: [
        [
          'Authentication-Results',
          'mx.google.com; dkim=pass header.i=@firm.example; dmarc=pass header.from=firm.example',
        ],
      ],
    });
    box.sent({ at: x.clock.now() });
    box.put({ at: x.clock.now(), folder: 'spam' });
    await w.look();
    await w.look();
    assert.deepEqual(w.ids(), [mail.id]);
    const [item] = w.got;
    assert.deepEqual(
      [item?.accountId, item?.dedupeKey, item?.conversation],
      [w.id, `mail:${w.id}:${mail.id}`, mail.thread],
    );
    assert.deepEqual(
      [item?.facts.from?.value, item?.facts.subject, item?.facts.direct, item?.facts.knownSender],
      ['dana.reed@firm.example', 'The offer', true, false],
    );
    assert.deepEqual([item?.facts.authenticated, item?.facts.labels.includes('Work')], [true, true]);
    // Once a minute, and no more.
    const [from, at] = [x.mails.asked.length, x.clock.now()];
    await w.pass(10 * MINUTE);
    const looks = x.mails.asked.slice(from).filter((a) => /history|delta/.test(a.path)).length;
    assert.ok(looks >= 8 && looks <= 11, `${looks} looks in ${x.clock.now() - at} ms`);
  },
);

both('source.positions: a crash neither loses a mail nor tells of it twice', async (w) => {
  const { x } = w;
  w.on = true;
  await w.look();
  const mails = Array.from({ length: 25 }, () => x.box(sam).put({ at: x.clock.now() }).id);
  // The second twenty meet a fault: the first stay told, and the place is not moved.
  w.failsAt = 2;
  for (let n = 0; n < 60 && w.got.length === 0; n += 1) await w.pass(5000);
  assert.deepEqual(w.ids(), mails.slice(0, 20));
  await x.restart();
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), mails);
});

both('source.positions: two mails with one Message-ID are two', async (w) => {
  const { x } = w;
  w.on = true;
  await w.look();
  const headers: [string, string][] = [['Message-ID', '<same@sender.example>']];
  const ids = [1, 2].map(() => x.box(sam).put({ at: x.clock.now(), headers }).id);
  await w.look();
  assert.deepEqual(w.ids(), ids);
});

both('source.positions: a place that the service has forgotten', async (w) => {
  const { x } = w;
  const box = x.box(sam);
  w.on = true;
  await w.look();
  const told = box.put({ at: x.clock.now() }).id;
  await w.look();
  assert.deepEqual(w.ids(), [told]);
  const late = box.put({ at: x.clock.now() }).id;
  box.knownFrom = box.now;
  // What was told of is in the list of the last minutes, too, and is not told again.
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), [told, late]);
  assert.deepEqual([w.gaps, x.cards('notice')], [[], []]);
});

both('source.positions: after more than a week the owner is told what was not looked at', async (w) => {
  const { x, id } = w;
  const box = x.box(sam);
  // A notice stands in a chat.
  x.thread();
  w.on = true;
  await w.look();
  await inTime(x, x.route('POST /accounts/{id}/pause', { params: { id } }));
  const start = x.clock.now();
  box.put({ id: 'old', at: start + DAY });
  box.put({ id: 'new', at: start + 9 * DAY });
  await x.clock.jump(10 * DAY);
  box.knownFrom = box.now;
  await x.resume(id);
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), ['new']);
  assert.equal(w.gaps.length, 1);
  assert.ok((w.gaps[0]?.to ?? 0) >= start + 10 * DAY - MOST_BACK_MS);
  const [notice, ...more] = x.cards('notice').filter((c) => c.body['code'] === 'mail_gap');
  assert.deepEqual(more, []);
  assert.match(
    notice?.body['text'] as string,
    /was not looked at from .* to .*\. It is in your mailbox as always/,
  );
});

both(
  'mail.paused: a pause during a look keeps the place, and after it nothing is missed or told twice',
  async (w) => {
    const { x, id } = w;
    w.on = true;
    await w.look();
    const place = () => x.read((r) => positionOf(r, id));
    const mail = x.box(sam).put({ at: x.clock.now() });
    const held = Promise.withResolvers<void>();
    let isAsked = false;
    x.mails.before = (one) => {
      if (one.path !== `/messages/${mail.id}`) return Promise.resolve();
      isAsked = true;
      return held.promise;
    };
    const before = place();
    while (!isAsked) await w.pass(5000);
    await inTime(x, x.route('POST /accounts/{id}/pause', { params: { id } }));
    held.resolve();
    x.mails.before = () => Promise.resolve();
    const n = x.mails.asked.length;
    await w.pass(5 * MINUTE);
    assert.deepEqual([w.ids(), place(), x.mails.asked.length], [[], before, n]);
    await x.resume(id);
    await w.look();
    await w.look();
    assert.deepEqual(w.ids(), [mail.id]);
  },
);

both('source.positions: what came while nothing waited is no news for whatever waits next', async (w) => {
  const { x } = w;
  w.on = true;
  await w.look();
  w.on = false;
  await w.pass(MINUTE);
  x.box(sam).put({ at: x.clock.now() });
  await w.pass(5 * MINUTE);
  w.on = true;
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), []);
  const mail = x.box(sam).put({ at: x.clock.now() });
  await w.look();
  assert.deepEqual(w.ids(), [mail.id]);
});

both(
  'source.positions: a busy service, and a sign-in that ended, leave the place where it is',
  async (w, p) => {
    const { x, id } = w;
    w.on = true;
    await w.look();
    const place = x.read((r) => positionOf(r, id))?.position;
    const mail = x.box(sam).put({ at: x.clock.now() });
    x.mails.refuse({ status: 503, body: 'later' }, { times: 4, when: /history|delta/ });
    await w.look();
    assert.deepEqual(w.ids(), [mail.id]);
    const second = x.box(sam).put({ at: x.clock.now() });
    x.auth[p].end(sam);
    await w.pass(3 * MINUTE);
    assert.deepEqual(w.ids(), [mail.id]);
    assert.notEqual(x.read((r) => positionOf(r, id))?.position, place);
    await inTime(x, x.signIn(x.account(id).connection?.suite ?? '', x.auth[p], sam));
    await w.look();
    await until('it is told', () => w.ids().length === 2);
    assert.deepEqual(w.ids(), [mail.id, second.id]);
  },
);
