import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { threadRecord } from '../../src/store/thread-record.ts';
import { tellMissed } from '../../src/connectors/mail/gaps.ts';
import { MOST_BACK_MS } from '../../src/connectors/mail/source.ts';
import { signInOf } from '../../src/connections/rows.ts';
import { endSwitches, isOn } from '../../src/connectors/mail/switches.ts';
import { type MailProvider, proofLines } from '../support/fake-mail/index.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { ANY, MailWatch, toldOf } from '../support/mail-watch.ts';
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
const both = (name: string, fn: (o: Waiting, p: MailProvider) => void | Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      const id = await x.link(p, sam);
      x.box(sam).put({ at: x.clock.now() - MINUTE });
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

both('source.positions: what came before one of them began is no news for it', async ({ x, id, w }) => {
  const box = x.box(sam);
  const since = w.state as JsonObject & { at: number };
  // A service that is asked from this moment on answers from the whole second on. The clocks can be five seconds apart.
  const second = Math.ceil(since.at / 1000) * 1000 + MINUTE;
  const [before, after] = [5100, 17_100].map((ms) => box.put({ at: second + ms }).id);
  await x.clock.advance(3 * MINUTE);
  box.knownFrom = box.now;
  for (const isFirst of [true, false]) {
    const [early, late] = [new MailWatch(x, id), new MailWatch(x, id, ANY, 'another')];
    early.state = { ...since, at: second, began: second };
    late.state = { ...since, at: second + 11_100, began: second + 11_100 };
    await x.clock.advance(MINUTE);
    for (const each of isFirst ? [early, late] : [late, early]) each.keep(await each.ask());
    assert.deepEqual([early.ids(), late.ids()], [[before, after], [after]], String(isFirst));
  }
});

both('source.positions: a later recovery extends the missed interval', async (o) => {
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
  assert.equal(more.length, 1, 'the second watch looked two minutes later and missed two minutes more');
  const text = notice?.body['text'] as string;
  assert.match(
    text,
    /^New mail of .* from .* to .* was not looked at by every automation that waits for it\. It is in/,
  );
  const [, to = ''] = / to (\S+ \S+) UTC/.exec(text) ?? [];
  assert.ok(Date.parse(`${to.replace(' ', 'T')}Z`) >= start + 10 * DAY - MOST_BACK_MS - MINUTE, text);
});

both(
  'source.first_look: what comes after the switching on starts work, however late the first look is',
  async ({ x, id }) => {
    const box = x.box(sam);
    x.thread();
    // As when the daemon ends right after the owner has switched it on, and is away for some days.
    const w = new MailWatch(x, id, ANY, 'fresh');
    assert.equal(w.source.nextAt?.(w.watch, w.state), 0, 'it looks at once');
    const start = x.clock.now();
    const [old, soon, late] = [-MINUTE, 6000, DAY].map((after) => box.put({ at: start + after }).id);
    await x.restart();
    await x.clock.jump(2 * DAY);
    await w.look();
    await w.look();
    assert.deepEqual([w.ids(), toldOf(x)], [[soon, late], []], `${old} was there before`);
    assert.equal(w.source.nextAt?.(w.watch, w.state), null, 'and then every minute');
  },
);

both(
  'source.first_look: a mail of the very moment starts nothing, and the owner is told of it once for each automation',
  async ({ x, id }) => {
    const box = x.box(sam);
    x.thread();
    const w = new MailWatch(x, id, ANY, 'fresh');
    const other = new MailWatch(x, id, ANY, 'another');
    const start = x.clock.now();
    // The clock of the service can be a little before ours or after it, and it writes whole seconds.
    for (const after of [-2000, 2000]) box.put({ at: start + after });
    for (const each of [w, other, w, other]) await each.look();
    assert.deepEqual([w.ids(), other.ids()], [[], []]);
    const said = toldOf(x);
    assert.equal(said.length, 2, said.join('\n'));
    for (const [n, name] of ['fresh', 'another'].entries()) {
      const text = said.find((s) =>
        s.startsWith(`“The ${name}” started nothing for 2 mails that came into `),
      );
      assert.match(
        text ?? '',
        /, the first at .* UTC\. They came at about the time .* Look at your mailbox\.$/,
        `${n}`,
      );
    }

    // One that is found after the first look has come since, or was moved here: its time says that it is older.
    const next = box.put({ at: start - 3 * MINUTE });
    await w.look();
    await other.look();
    assert.deepEqual([w.ids(), other.ids(), toldOf(x).length], [[], [], 4], `${next.id} is told of as well`);
    const news = box.put({ at: x.clock.now() });
    await w.look();
    assert.deepEqual(w.ids(), [news.id]);
  },
);

both(
  'source.first_look: one that another automation has begun its work with is told of as skipped by the new one alone',
  async ({ x, id, w }) => {
    x.thread();
    const fresh = new MailWatch(x, id, ANY, 'fresh');
    const mail = x.box(sam).put({ at: x.clock.now() + 2000 });
    for (const each of [w, fresh, w, fresh]) await each.look();
    assert.deepEqual([w.ids(), fresh.ids()], [[mail.id], []]);
    const said = toldOf(x);
    assert.equal(said.length, 1);
    assert.match(said[0] ?? '', /^“The fresh” started nothing for a mail/);
  },
);

both(
  'source.first_look: a clock that is behind, and a second that is cut off, hide nothing',
  async ({ x, id }) => {
    x.thread();
    await x.clock.advance(((400 - (x.clock.now() % 1000) + 1000) % 1000) + 1000);
    const w = new MailWatch(x, id, ANY, 'fresh');
    // It came at once after that, by a clock that is 4.6 s behind and writes seconds alone.
    x.box(sam).put({ at: x.clock.now() - 5400 });
    await w.look();
    assert.deepEqual([w.ids(), toldOf(x).length], [[], 1]);
  },
);

both(
  'source.told: a notice stands in a talk of the space of its mailbox, and waits for one',
  async ({ x, id }) => {
    const where = (code: string): unknown[] =>
      x.read((r) =>
        r
          .prepare(
            `SELECT t.space FROM cards c JOIN threads t ON t.id = c.thread_id
           WHERE c.kind = 'notice' AND json_extract(c.body, '$.code') = ? ORDER BY c.id`,
          )
          .all([code])
          .map((row) => row['space']),
      );
    x.thread('personal');
    const w = new MailWatch(x, id, ANY, 'fresh');
    x.box(sam).put({ at: x.clock.now() });
    await w.look();
    await w.look();
    assert.deepEqual(where('mail_in_doubt'), [], 'there is no talk of the space of this mailbox yet');
    const state = w.state as JsonObject & { at: number };
    w.state = { ...state, at: state.at - 9 * DAY, began: state.at - 9 * DAY };
    // Something has come since that is of no account, and what the watch knows is forgotten there.
    x.box(sam).put({ at: state.at - 20 * DAY });
    x.box(sam).knownFrom = x.box(sam).now;
    await w.look();
    assert.deepEqual(where('mail_gap'), []);

    x.thread('work');
    // The newest one is of the other space.
    x.thread('personal');
    for (let n = 0; n < 3; n += 1) await w.look();
    assert.deepEqual([where('mail_in_doubt'), where('mail_gap')], [['work'], ['work']], 'each is told once');

    // The switches end, as after another address.
    const a = x.account(id);
    x.tx((tx) => endSwitches(tx, a, 'address'));
    assert.deepEqual(where('mail_switched_off'), ['work']);
    assert.match(toldOf(x, 'mail_switched_off')[0] ?? '', /^The mail account “/);
  },
);

both('source.told: in a talk of another space no word says which mailbox it is', async ({ x, id, w }) => {
  x.thread('personal');
  await w.look();
  const a = x.account(id);
  x.tx((tx) => endSwitches(tx, a, 'person'));
  const said = toldOf(x, 'mail_switched_off');
  assert.equal(said.length, 1);
  assert.match(
    said[0] ?? '',
    /^A mail account of another space may belong to somebody else now, so new mail/,
  );
  assert.ok(!(said[0] ?? '').includes(a.label));
});

both(
  'source.switched: what the service said to one sign-in is not what the next one is told',
  async ({ x, id, w }, p) => {
    const lists = (): number => x.mails.asked.filter((q) => /history|delta/.test(q.path)).length;
    const other = new MailWatch(x, id, ANY, 'another');
    other.state = w.state;
    await x.clock.advance(MINUTE);
    const before = lists();
    await w.ask();
    const once = lists() - before;
    await other.ask();
    assert.deepEqual([once > 0, lists() - before], [true, once], 'under one sign-in it is asked once');
    await inTime(x, x.signIn(x.account(id).connection?.suite ?? '', x.auth[p], sam));
    await other.ask();
    assert.equal(lists() - before, 2 * once);
  },
);

both(
  'source.switched: a sign-in while its work waits: nothing starts until it is known whose mailbox it is',
  async ({ x, id, w }) => {
    const mail = x.box(sam).put({ at: x.clock.now() });
    await w.look();
    const keys = w.got.map((f) => f.key);
    assert.equal(keys.length, 1);
    const unread = (): void =>
      x.tx((tx) => {
        tx.prepare("UPDATE accounts SET config = json_remove(config, '$.readUnder') WHERE id = ?").run([id]);
      });
    const still = () => x.read((r) => w.source.recheck?.(r, w.watch, keys, 'start'));
    const confirm = () =>
      inTime(
        x,
        w.source.confirm?.(w.watch, keys, new AbortController().signal) ?? assert.fail('it asks nobody'),
      );
    unread();
    assert.deepEqual(still(), { keys: [], unknown: true });
    // The same mailbox: it is asked first, and the work goes on.
    assert.deepEqual([(await confirm()).keys, still()?.keys, mail.folder], [keys, keys, 'inbox']);
    const a = x.account(id);
    assert.equal(
      a.config['readUnder'],
      x.read((r) => signInOf(r, a)),
    );
    // Another one, for which nobody has switched anything on.
    unread();
    x.box(sam).address = 'office@firm.example';
    assert.deepEqual([(await confirm()).keys, still()?.keys], [[], []]);
  },
);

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
    const { isOff } = w.state as { isOff?: true };
    assert.deepEqual([w.got.length, isOff, address()], [1, true, 'office@firm.example']);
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
  assert.deepEqual([w.ids(), Object.keys(w.state ?? {})], [[], ['armed']], 'its place is forgotten');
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

both('source.gaps: both limits and overlapping recoveries keep their full extent', async ({ x, id, w }) => {
  x.thread();
  const a = x.account(id);
  const start = (w.state as JsonObject)['at'] as number;
  await x.clock.jump(10 * DAY);
  const box = x.box(sam);
  box.put({ at: start + DAY });
  box.knownFrom = box.now;
  await x.mailPort.connector.at(a, (backend) => {
    backend.inboxSince = () => Promise.resolve({ ids: [], all: false });
    return Promise.resolve();
  });
  await w.look();
  const end = (w.state as JsonObject)['at'] as number;
  const gaps = (): unknown =>
    JSON.parse(
      String(
        x.read(
          (r) =>
            r
              .prepare("SELECT position FROM cursors WHERE account_id = ? AND stream = 'mail.gaps'")
              .get([id])?.['position'],
        ),
      ),
    ) as unknown;
  const first = gaps();
  const store = x.f.store;
  assert.ok(store);
  const extension = { from: start + DAY, to: end + DAY };
  tellMissed({ clock: x.clock, store: () => store }, a, w.watch, { gap: extension, doubtful: [] });
  assert.deepEqual([first, gaps()], [[{ from: start, to: end }], [{ from: start, to: end + DAY }]]);
  tellMissed({ clock: x.clock, store: () => store }, a, w.watch, { gap: extension, doubtful: [] });
  assert.equal(toldOf(x, 'mail_gap').length, 2, 'a fully covered interval is quiet');
});

both('source.owed: another watch can pay the whole backlog under its original name', async ({ x, id, w }) => {
  const store = x.f.store;
  assert.ok(store);
  const doubtful = Array.from({ length: 1001 }, (_, n) => ({
    name: String(n),
    at: x.clock.now(),
    why: 'moved' as const,
  }));
  tellMissed({ clock: x.clock, store: () => store }, x.account(id), w.watch, { gap: null, doubtful });
  x.thread();
  const other = new MailWatch(x, id, ANY, 'other');
  await other.look();
  await other.look();
  assert.equal(toldOf(x).length, 1);
  assert.match(toldOf(x)[0] ?? '', /“The on-mail” started nothing for 1001 mails/);
});

both('source.owed: a delayed switch notice describes the past after reactivation', ({ x, id }) => {
  const a = x.account(id);
  x.tx((tx) => endSwitches(tx, a, 'person'));
  assert.deepEqual(toldOf(x, 'mail_switched_off'), []);
  x.may(id, 'starts_work');
  const threadId = x.thread();
  x.tx((tx) => {
    const thread = threadRecord(tx.prepare('SELECT * FROM threads WHERE id = ?').get([threadId]) ?? {});
    tx.append({ type: 'thread.created', threadId, payload: { thread } });
  });
  assert.deepEqual(toldOf(x, 'mail_switched_off'), [
    'We switched off automations triggered by new mail because a mail account may have changed hands.',
  ]);
  assert.ok(x.read((r) => isOn(r, id, 'starts_work')));
});

both('source.confirm: cancellation reaches the address lookup', async ({ x, id, w }) => {
  x.box(sam).put({ at: x.clock.now() });
  await w.look();
  const stop = new AbortController();
  let cancelled = false;
  await x.mailPort.connector.at(x.account(id), (backend) => {
    const profile = backend.profile.bind(backend);
    backend.profile = (credentials) => {
      stop.abort();
      cancelled = credentials.signal?.aborted === true;
      return profile(credentials);
    };
    return Promise.resolve();
  });
  x.tx((tx) =>
    tx.prepare("UPDATE accounts SET config = json_remove(config, '$.readUnder') WHERE id = ?").run([id]),
  );
  await assert.rejects(w.confirm(undefined, stop.signal));
  assert.ok(cancelled);
});
