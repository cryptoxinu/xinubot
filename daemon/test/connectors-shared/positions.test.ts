import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { MOST_BACK_MS } from '../../src/connectors/mail/source.ts';
import { isOn } from '../../src/connectors/mail/switches.ts';
import { type MailProvider, proofLines } from '../support/fake-mail/index.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { ANY, MailWatch } from '../support/mail-watch.ts';
import { inTime } from '../support/mcp-start.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A key without the short name of the switching on under which it was found. */
const named = (key: string): string => key.replace(/^(mail:[^:]+):[\w-]{16}:/, '$1:');
interface Waiting {
  x: MailTest;
  id: string;
  w: MailWatch;
}
/** Something waits for the mail of Sam at work, and has looked once. */
const both = (name: string, fn: (o: Waiting, p: MailProvider) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      const id = await x.link(p, sam);
      x.box(sam).put({ at: x.clock.now() });
      const w = new MailWatch(x, id);
      await w.look();
      assert.deepEqual(w.ids(), [], 'what is there already is no news');
      await fn({ x, id, w }, p);
      assert.deepEqual(x.mails.writes(), []);
    });
};

both('source.positions: each new mail once, with who and when and no word of it', async ({ x, id, w }) => {
  const box = x.box(sam);
  const at = x.clock.now();
  const mail = box.put({
    at,
    subject: 'The offer',
    text: 'Eleven thousand.',
    from: 'Dana <Dana@FIRM.example>',
  });
  box.sent({ at });
  box.put({ at, folder: 'spam' });
  // The owner's own address in From, which anybody can write there.
  box.put({ at, from: `Sam <${sam.email}>` });
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), [mail.id]);
  const [firing] = w.got;
  assert.equal(named(firing?.key ?? ''), `mail:${id}:${mail.id}`);
  assert.deepEqual(firing?.event?.['ref'], {
    ...{ channel: 'mail', account: id, threadId: mail.thread, messageId: mail.id },
  });
  assert.match(JSON.stringify(firing.event), /dana@firm\.example/);
  assert.doesNotMatch(JSON.stringify([firing, w.state]), /offer|Eleven/);
  assert.deepEqual(firing.labels, {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: [`${id}/${mail.thread}`] },
  });
});

both('source.positions: a crash neither loses a mail nor tells of it twice', async ({ x, w }) => {
  const mails = Array.from({ length: 25 }, () => x.box(sam).put({ at: x.clock.now() }).id);
  const first = await w.ask();
  assert.deepEqual([first.firings.length, first.more], [20, true]);
  // The daemon ends before anything of it is written, and once more after the first part.
  await x.restart();
  w.keep(await w.ask());
  assert.deepEqual(w.ids(), mails.slice(0, 20));
  await w.ask();
  await x.restart();
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), mails);
});

both('source.positions: two mails with one Message-ID are two', async ({ x, w }) => {
  const headers: [string, string][] = [['Message-ID', '<same@sender.example>']];
  const ids = [1, 2].map(() => x.box(sam).put({ at: x.clock.now(), headers }).id);
  await w.look();
  assert.deepEqual(w.ids(), ids);
});

both('source.positions: a place that the service has forgotten', async ({ x, w }) => {
  const box = x.box(sam);
  const told = box.put({ at: x.clock.now() }).id;
  await w.look();
  assert.deepEqual(w.ids(), [told]);
  const late = box.put({ at: x.clock.now() }).id;
  box.knownFrom = box.now;
  // What was told of is in the list of the last minutes, too, and is not told again.
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), [told, late]);
  assert.deepEqual(x.cards('notice'), []);
});

both(
  'source.positions: two that wait since other times stand at one forgotten place',
  async ({ x, id, w }) => {
    const box = x.box(sam);
    const since = w.state as JsonObject & { at: number };
    const at = since.at + 10 * MINUTE;
    const old = box.put({ at: since.at + 2 * MINUTE }).id;
    const late = box.put({ at: at + MINUTE }).id;
    await x.clock.advance(12 * MINUTE);
    box.knownFrom = box.now;
    // Whoever of them is asked first, and the other one right after it.
    for (const isFirst of [true, false]) {
      const [first, second] = [new MailWatch(x, id), new MailWatch(x, id, ANY, 'another')];
      [first.state, second.state] = [since, { ...since, at, began: at }];
      await x.clock.advance(MINUTE);
      for (const each of isFirst ? [first, second] : [second, first]) each.keep(await each.ask());
      assert.deepEqual([first.ids(), second.ids()], [[old, late], [late]], String(isFirst));
    }
  },
);

both(
  'source.positions: what came before one of them began is no news for it, also in the same second',
  async ({ x, id, w }) => {
    const box = x.box(sam);
    const since = w.state as JsonObject & { at: number };
    // A service that is asked from this moment on answers from the whole second on.
    const second = Math.ceil(since.at / 1000) * 1000 + MINUTE;
    const [before, after] = [100, 1100].map((ms) => box.put({ at: second + ms }).id);
    await x.clock.advance(3 * MINUTE);
    box.knownFrom = box.now;
    for (const isFirst of [true, false]) {
      const [early, late] = [new MailWatch(x, id), new MailWatch(x, id, ANY, 'another')];
      early.state = { ...since, at: second, began: second };
      late.state = { ...since, at: second + 500, began: second + 500 };
      await x.clock.advance(MINUTE);
      for (const each of isFirst ? [early, late] : [late, early]) each.keep(await each.ask());
      assert.deepEqual([early.ids(), late.ids()], [[before, after], [after]], String(isFirst));
    }
  },
);

both('source.positions: after more than a week the owner is told once what was not looked at', async (o) => {
  const { x, id, w } = o;
  const box = x.box(sam);
  const other = new MailWatch(x, id, ANY, 'another');
  await other.look();
  // A notice stands in a chat.
  x.thread();
  const start = x.clock.now();
  box.put({ id: 'old', at: start + DAY });
  box.put({ id: 'new', at: start + 9 * DAY });
  await x.clock.jump(10 * DAY);
  box.knownFrom = box.now;
  for (const each of [w, other]) {
    await each.look();
    await each.look();
    assert.deepEqual(each.ids(), ['new']);
  }
  const [notice, ...more] = x.cards('notice').filter((c) => c.body['code'] === 'mail_gap');
  assert.deepEqual(more, []);
  const text = notice?.body['text'] as string;
  assert.match(text, /was not looked at from .* to .*\. It is in your mailbox as always/);
  const [, to = ''] = / to (\S+ \S+) UTC/.exec(text) ?? [];
  assert.ok(Date.parse(`${to.replace(' ', 'T')}Z`) >= start + 10 * DAY - MOST_BACK_MS - MINUTE, text);
});

both(
  'source.switched: a mail from between off and on starts nothing, and the next one does, once',
  async (o) => {
    const { x, id } = o;
    const box = x.box(sam);
    const whole = new MailWatch(x, x.account(id).connection?.suite ?? '');
    await whole.look();
    for (const w of [o.w, whole]) {
      const before = w.ids();
      x.may(id, 'starts_work', false);
      box.put({ at: x.clock.now() });
      // The daemon ends as well before anybody has looked.
      await x.restart();
      x.may(id, 'starts_work');
      await w.look();
      await w.look();
      assert.deepEqual(w.ids(), before);
      const next = box.put({ at: x.clock.now() });
      await w.look();
      await w.look();
      assert.deepEqual(w.ids(), [...before, next.id]);
    }
  },
);

both(
  'source.switched: a mail from the time while it was off starts nothing when it is moved later',
  async (o) => {
    const { x, id, w } = o;
    const box = x.box(sam);
    x.may(id, 'starts_work', false);
    const [seen, late] = [1, 2].map(() => box.put({ at: x.clock.now() }));
    assert.ok(seen !== undefined && late !== undefined);
    box.move(late, 'archive');
    await x.clock.advance(MINUTE);
    x.may(id, 'starts_work');
    await w.look();
    // The owner puts both back into the inbox, and it is not an hour since they came.
    for (const m of [seen, late]) {
      box.move(m, 'archive');
      await w.look();
      box.move(m, 'inbox');
      await w.look();
    }
    assert.deepEqual(w.ids(), []);
    const next = box.put({ at: x.clock.now() });
    await w.look();
    assert.deepEqual(w.ids(), [next.id]);
  },
);

both(
  'source.switched: it is asked first whose mailbox it is, and another address starts nothing',
  async (o, p) => {
    const { x, id, w } = o;
    const address = (): unknown => x.account(id).config['address'];
    // As after a sign-in of which nobody has heard yet whose mailbox it is.
    const unread = (): void =>
      x.tx((tx) => {
        tx.prepare("UPDATE accounts SET config = json_remove(config, '$.readUnder') WHERE id = ?").run([id]);
      });
    unread();
    x.box(sam).put({ at: x.clock.now() });
    x.mails.refuse(
      { status: 503, body: 'later' },
      { times: 50, when: p === 'google' ? /^\/profile$/ : /^$/ },
    );
    await assert.rejects(w.ask(), 'nobody knows whose it is');
    x.mails.refusals.length = 0;
    // It is still the same one: the place has stayed, and nothing is missed.
    await w.look();
    assert.equal(w.got.length, 1);

    unread();
    x.box(sam).address = 'office@firm.example';
    x.box(sam).put({ at: x.clock.now() });
    assert.equal(address(), sam.email);
    w.keep(await w.ask());
    assert.deepEqual([w.got.length, w.state, address()], [1, null, 'office@firm.example']);
    assert.equal(
      x.read((r) => isOn(r, id, 'starts_work')),
      false,
    );
  },
);

both('source.switched: what a look brings that began before off and on is nothing any more', async (o) => {
  const { x, id, w } = o;
  const mail = x.box(sam).put({ at: x.clock.now() });
  const held = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  x.mails.before = (one) => {
    if (one.path !== `/messages/${mail.id}`) return Promise.resolve();
    asked.resolve();
    return held.promise;
  };
  const look = w.ask();
  await inTime(x, asked.promise);
  x.may(id, 'starts_work', false);
  x.may(id, 'starts_work');
  held.resolve();
  w.keep(await look);
  assert.deepEqual([w.ids(), w.state], [[], null]);
  x.mails.before = () => Promise.resolve();
  await w.look();
  const next = x.box(sam).put({ at: x.clock.now() });
  await w.look();
  await w.look();
  assert.deepEqual(w.ids(), [next.id]);
});

both('mail.paused: a pause during a look keeps the place, and after it nothing is missed', async (o) => {
  const { x, id, w } = o;
  const mail = x.box(sam).put({ at: x.clock.now() });
  const held = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  x.mails.before = (one) => {
    if (one.path !== `/messages/${mail.id}`) return Promise.resolve();
    asked.resolve();
    return held.promise;
  };
  const look = assert.rejects(w.ask());
  await inTime(x, asked.promise);
  await inTime(x, x.route('POST /accounts/{id}/pause', { params: { id } }));
  held.resolve();
  await look;
  x.mails.before = () => Promise.resolve();
  const n = x.mails.asked.length;
  await assert.rejects(w.ask());
  assert.equal(x.mails.asked.length, n, 'nobody is asked while it is paused');
  await x.resume(id);
  await w.look();
  assert.deepEqual(w.ids(), [mail.id]);
});

both(
  'source.positions: a busy service, and a sign-in that ended, leave the place where it is',
  async (o, p) => {
    const { x, id, w } = o;
    const mail = x.box(sam).put({ at: x.clock.now() });
    x.mails.refuse({ status: 503, body: 'later' }, { times: 4, when: /history|delta/ });
    await assert.rejects(w.ask());
    await w.look();
    assert.deepEqual(w.ids(), [mail.id]);
    const second = x.box(sam).put({ at: x.clock.now() });
    x.auth[p].end(sam);
    await x.clock.advance(MINUTE);
    await assert.rejects(w.ask());
    await inTime(x, x.signIn(x.account(id).connection?.suite ?? '', x.auth[p], sam));
    await w.look();
    assert.deepEqual(w.ids(), [mail.id, second.id]);
  },
);

both('trigger.mail_filter: who may start something, and what is no filter', async ({ x, id }, p) => {
  const box = x.box(sam);
  const from = (value: string) => [{ field: 'from', op: 'equals', value }];
  const [dana, kim] = [
    new MailWatch(x, id, from('dana@firm.example')),
    new MailWatch(x, id, from('kim@x.example')),
  ];
  for (const w of [dana, kim]) await w.look();
  const forged = box.put({ at: x.clock.now() });
  const real = box.put({ at: x.clock.now(), headers: proofLines(p, 'firm.example') });
  const n = x.mails.asked.length;
  await dana.look();
  const asked = x.mails.asked.length - n;
  await kim.look();
  assert.deepEqual([dana.ids(), kim.ids()], [[real.id], []], `${forged.id} proves nothing`);
  // The same mailbox at the same place is asked once.
  await x.clock.advance(MINUTE);
  const before = x.mails.asked.length;
  await Promise.all([dana.ask(), dana.ask()]);
  assert.ok(x.mails.asked.length - before <= asked, 'each question went out twice');

  const refused = (filter: object[], account = id) =>
    assert.throws(
      () => {
        const w = new MailWatch(x, account, filter as never);
        x.read((r) => w.source.check?.(r, w.watch));
      },
      (e: { code?: string; details?: { field?: string } }) =>
        e.code === 'invalid_argument' && /^trigger\./.test(e.details?.field ?? ''),
    );
  refused([]);
  refused([{ field: 'nothing', op: 'equals', value: 'x' }]);
  refused([{ field: 'subject', op: 'above', value: 3 }]);
  refused(ANY, 'acc_00000000000000000000000000');
});

both(
  'trigger.mail_holds: right before the work a mail that is gone or in the bin starts nothing',
  async (o) => {
    const { x, id, w } = o;
    const box = x.box(sam);
    const [stays, gone, binned] = [0, 1, 2].map(() => box.put({ at: x.clock.now() }));
    await w.look();
    assert.equal(w.got.length, 3);
    box.remove(gone?.id ?? '');
    Object.assign(binned ?? {}, { folder: 'bin' });
    const keys = w.got.map((f) => f.key);
    const now = await inTime(
      x,
      w.source.confirm?.(w.watch, keys, new AbortController().signal) ??
        Promise.reject(new Error('it looks at nothing before the work')),
    );
    assert.deepEqual(now.keys.map(named), [`mail:${id}:${stays?.id}`]);
    // The owner switches off that mail starts work, after it was found: nothing begins, and what is done comes out.
    const still = (when: 'start' | 'delivery') =>
      x.read((r) => w.source.recheck?.(r, w.watch, now.keys, when).keys);
    assert.deepEqual(still('start'), now.keys);
    x.may(id, 'starts_work', false);
    assert.deepEqual([still('start'), still('delivery')], [[], now.keys]);
    // On again is another time: what waited from before does not begin with it.
    x.may(id, 'starts_work');
    assert.deepEqual([still('start'), still('delivery')], [[], now.keys]);
  },
);

both(
  'trigger.mail_whole: a trigger may name the connection, and somebody else’s mailbox begins anew',
  async (o, p) => {
    const { x, id } = o;
    const suite = x.account(id).connection?.suite ?? '';
    const w = new MailWatch(x, suite);
    await w.look();
    const mail = x.box(sam).put({ at: x.clock.now() });
    await w.look();
    assert.deepEqual([w.ids(), named(w.got[0]?.key ?? '')], [[mail.id], `mail:${id}:${mail.id}`]);
    // Another person signs in there: what lies in that mailbox is no news.
    x.box(samAtWork).put({ at: x.clock.now() });
    const state = w.state as { binding: number };
    w.state = { ...state, binding: state.binding - 1 };
    x.box(sam).put({ at: x.clock.now() });
    await w.look();
    assert.deepEqual(w.ids(), [mail.id], p);
  },
);
