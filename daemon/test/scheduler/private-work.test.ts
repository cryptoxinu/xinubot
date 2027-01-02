import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationPutAnswer, AutomationsAnswer, DigestCard, UpcomingAnswer } from '@xinu/proto';
import { audienceOfAutomation } from '../../src/engine/automation-visibility.ts';
import { Visibility } from '../../src/gateway/private.ts';
import { meant } from '../../src/reminders/which.ts';
import { NOBODY } from '../../src/scheduler/delivery.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import { tell } from '../../src/sheet-links/notices.ts';
import type { OpenedStore } from '../../src/store/index.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import {
  DAY,
  HOUR,
  MINUTE,
  type SchedulerLab,
  id,
  jobMandate,
  schedulerLab,
} from '../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

const LOOKS = { language: 'sh', source: 'look' } as const;
const OTHER = { language: 'sh', source: 'look elsewhere' } as const;
const GIFT = { name: 'The gift', slug: 'gift', trigger: every('0 12 * * *') };

/** A phone with a private talk and a shared one, and a Mac that sees the shared one alone. */
async function start(t: Parameters<typeof schedulerLab>[0]) {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const mac = b.device('A Mac');
  const store = (): OpenedStore => b.f.store ?? assert.fail('it has not begun');
  const talk = (privateTo: string | null): string => {
    const thread = b.thread('personal');
    b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([privateTo, thread]));
    return thread;
  };
  const [open, own] = [talk(null), talk(b.phone.deviceId)];
  const from = (threadId: string): Partial<Asked> => ({ by: 'bot', provenance: 'bot', threadId });
  const privateTo = (thread: string | null | undefined): unknown =>
    b.read((r) => r.prepare('SELECT private_to FROM threads WHERE id = ?').get([thread ?? '']))?.[
      'private_to'
    ];
  return {
    ...{ lab, b, mac, open, own, from, talk },
    audience: (slug: string) => b.read((r) => audienceOfAutomation(r, id(slug))),
    /** The devices that a card with these words is for, the oldest first. Null: all. */
    cards: (kind: string, words: string): unknown[] =>
      b
        .read((r) =>
          r
            .prepare('SELECT thread_id FROM cards WHERE kind = ? AND instr(body, ?) > 0 ORDER BY rowid')
            .all([kind, words]),
        )
        .map((c) => privateTo(String(c['thread_id']))),
    /** Every name that this device has heard of since then, in the events that it gets. */
    heard: (deviceId: string, after = 0): string =>
      JSON.stringify(
        b.read((r) => {
          const seen = new Visibility(r, deviceId);
          return store()
            .readEvents({ after, limit: 100_000 })
            .filter((e) => seen.event(e));
        }),
      ),
    head: (): number => store().readEvents({ after: 0, limit: 100_000 }).at(-1)?.seq ?? 0,
    /** Without those that the bot was shipped with. */
    listed: async (by = b.phone) =>
      (await b.route<AutomationsAnswer>('GET /automations', {}, b.context(by))).automations.filter(
        (a) => a.space === 'personal',
      ),
  };
}
const said = (lab: SchedulerLab, text = 'It is there again.'): void => {
  lab.scripts.answer = () => ({ result: 'report', text });
};

test('private.change: what a private talk makes it read is of that talk at once, with all that it tells', async (t) => {
  const { lab, b, mac, open, own, from, audience, cards, heard, head, listed } = await start(t);
  said(lab);
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(open));
  await lab.pass(DAY, HOUR);
  assert.deepEqual(cards('text', 'there again'), [null]);

  await lab.make(automation({ ...GIFT, script: LOOKS, trigger: every('0 10 * * *') }), from(own));
  assert.equal(audience('gift'), 'space', 'another time alone reads nothing else');
  assert.equal(lab.stored('gift').originThread, open);

  const before = head();
  b.tx((x) => {
    lab.versions.propose(x, automation({ ...GIFT, script: OTHER }), {
      ...{ bot: 'primary', by: 'bot', provenance: 'bot', threadId: own, labels: NO_LABELS, given: [] },
    });
    assert.deepEqual(audienceOfAutomation(x, id('gift')), { device: b.phone.deviceId }, 'in one step');
  });
  await rest();
  const { originThread, threadId } = lab.stored('gift');
  assert.deepEqual([originThread, threadId], [own, null]);
  assert.deepEqual([(await listed(mac)).length, (await listed()).length], [0, 1]);

  const moved = head();
  said(lab, 'A secret find.');
  await lab.pass(DAY, HOUR);
  assert.deepEqual(cards('text', 'secret find'), [b.phone.deviceId]);
  assert.deepEqual(cards('text', 'there again'), [null], 'what was told to all stays with all');
  assert.doesNotMatch(heard(mac.deviceId, moved), /gift|secret find/);
  assert.match(heard(b.phone.deviceId, moved), /gift/);
  assert.match(heard(mac.deviceId, before), /"slug":"gift"/, 'the Mac looks again, and it is gone');
});

test('private.opened: only the signature on a version of a shared talk opens it, and not while it works', async (t) => {
  const { lab, b, mac, open, own, from, audience, cards, listed } = await start(t);
  said(lab, 'A secret find.');
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(own));
  await lab.pass(DAY, HOUR);
  const next = automation({ ...GIFT, script: OTHER });
  const asked: Asked = { ...from(open), bot: 'primary', by: 'bot', labels: NO_LABELS, given: [] };
  assert.equal(
    b.read((r) => lab.versions.free(r, next, asked)),
    false,
  );
  b.tx((x) => lab.versions.put(x, next, asked, { by: 'free' }));
  await rest();
  assert.deepEqual(audience('gift'), { device: b.phone.deviceId }, 'no other word opens it');

  const last = automation({ ...GIFT, script: LOOKS });
  assert.throws(
    () => lab.propose(last, from(open)),
    codeIs('conflict'),
    'no bot of a shared talk changes it',
  );
  const sign = (): void => b.tx((x) => void lab.versions.put(x, last, asked, { by: 'signed' }));
  let release = (): void => undefined;
  lab.scripts.answer = () =>
    new Promise((resolve) => (release = () => resolve({ result: 'report', text: 'A secret find.' })));
  await b.route('POST /automations/{bot}/{slug}/run', {
    params: { bot: 'primary', slug: 'gift' },
    body: { clientOpId: 'op-run' },
  });
  await rest();
  assert.equal(lab.scripts.seen.length, 2, 'the script has begun');
  assert.throws(sign, codeIs('conflict'));
  release();
  await rest();
  assert.deepEqual(cards('text', 'secret find'), [b.phone.deviceId, b.phone.deviceId]);
  const newest = lab.all('gift').at(-1)?.id ?? '';
  const make = (state: string): void =>
    b.tx((x) => void x.prepare('UPDATE occurrences SET state = ? WHERE id = ?').run([state, newest]));
  make('running');
  assert.throws(sign, codeIs('conflict'), 'nor while a run is at it');
  make('done');

  sign();
  await rest();
  assert.equal(audience('gift'), 'space');
  assert.equal((await listed(mac)).length, 1);
  said(lab, 'For all of you.');
  await lab.pass(DAY, HOUR);
  assert.deepEqual(cards('text', 'For all of you'), [null]);
});

test('private.waiting: a version that waits in a private talk is on the list of no other device', async (t) => {
  const { lab, b, mac, own, audience, listed } = await start(t);
  await lab.make(automation({ ...GIFT, script: LOOKS }));
  const next = automation({ ...GIFT, name: 'The ring', prompt: 'Look for a ring.', why: WHY });
  const waits = lab.propose(next, { by: 'bot', provenance: 'bot', threadId: own });
  assert.equal(waits.free, false);
  const [seen, there] = [(await listed())[0], (await listed(mac))[0]];
  assert.match(JSON.stringify(seen?.waiting), /ring/);
  assert.equal(there?.slug, 'gift');
  assert.doesNotMatch(JSON.stringify(there), /The ring|for a ring/);
  await lab.sign(waits);
  assert.deepEqual(audience('gift'), { device: b.phone.deviceId });
  assert.deepEqual(await listed(mac), []);
});

test('private.counts: what removing a bot would leave alone counts for a device what that device sees', async (t) => {
  const { lab, b, mac, open, own, from } = await start(t);
  const counts = async (by = b.phone): Promise<{ automations: number; threads: number }> =>
    (
      await b.route<{ counts: { automations: number; threads: number } }>(
        'GET /bots/{slug}',
        { params: { slug: 'primary' } },
        b.context(by),
      )
    ).counts;
  const [mine, theirs] = [await counts(), await counts(mac)];
  assert.equal(mine.automations, theirs.automations);
  assert.equal(mine.threads, theirs.threads + 1);
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(own));
  assert.equal((await counts()).automations, mine.automations + 1);
  assert.equal((await counts(mac)).automations, theirs.automations);
  await lab.make(automation({ slug: 'tide', name: 'The tide', script: LOOKS }), from(open));
  assert.equal((await counts(mac)).automations, theirs.automations + 1);
});

test('private.notice: that it stands still is told on its device alone, wherever its talk has gone', async (t) => {
  const { lab, b, mac, own, from, cards, heard, head } = await start(t);
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(own));
  await lab.make(automation({ slug: 'tide', name: 'The tide', script: LOOKS }));
  const since = head();
  const hold = (slug: string): void => b.tx((x) => b.port('holds').add(x, id(slug), 'budget'));
  hold('gift');
  assert.deepEqual(cards('notice', 'The gift'), [b.phone.deviceId]);
  b.tx((x) => {
    b.port('holds').end(x, id('gift'), 'budget');
    x.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([own]);
  });
  hold('gift');
  assert.deepEqual(cards('notice', 'The gift'), [b.phone.deviceId, b.phone.deviceId]);
  hold('tide');
  assert.deepEqual(cards('notice', 'The tide'), [null]);
  assert.doesNotMatch(heard(mac.deviceId, since), /gift/);
  assert.match(heard(mac.deviceId, since), /tide/);
});

test('private.mandate: at the end of its mandate the shared notice does not name it, and its own talk does', async (t) => {
  const { lab, b, own, cards } = await start(t);
  const mandateId = await jobMandate(lab, 'gift', 1);
  const made = lab.propose(automation({ ...GIFT, prompt: 'Look for it.', why: WHY }), {
    by: 'bot',
    threadId: own,
  });
  const why = { by: 'mandate', mandateId, grantId: 'grn_1' } as const;
  b.tx((x) => lab.versions.install(x, id('gift'), made.version, why));
  b.clock.set(DAY);
  b.tx((x) => (b.port('mandates') as unknown as { upkeep(t: unknown): void }).upkeep(x));
  assert.equal(lab.notices('mandate_over').length, 1);
  assert.doesNotMatch(lab.notices('mandate_over').join(), /gift/);
  assert.ok(cards('notice', 'The gift').length > 0);
  assert.ok(cards('notice', 'The gift').every((to) => to === b.phone.deviceId));
});

test('private.reminder: it rings in a talk of its device, is on no other list, and no shared talk speaks of it', async (t) => {
  const { lab, b, mac, open, own, cards } = await start(t);
  const reminders = b.port('reminders');
  const make = (text: string, threadId: string): string =>
    b.tx((x) =>
      reminders.make(
        x,
        { space: 'personal', text, when: { at: '30m' } },
        { bot: 'primary', by: 'bot', provenance: 'user', labels: NO_LABELS, given: [], threadId },
      ),
    ).slug;
  const [ring, cake, milk] = [make('Buy the ring', own), make('Order the cake', own), make('Milk', open)];
  const upcoming = async (by = b.phone): Promise<string[]> =>
    (await b.route<UpcomingAnswer>('GET /reminders/upcoming', { query: {} }, b.context(by))).firings
      .map((f) => f.slug)
      .toSorted();
  assert.deepEqual(await upcoming(), [ring, cake, milk].toSorted());
  assert.deepEqual(await upcoming(mac), [milk]);
  const named = (threadId: string): number =>
    b.read(
      (r) =>
        meant(
          r,
          reminders,
          { words: ['ring'] },
          {
            ...{ threadId, bot: 'primary', space: 'personal', deviceId: b.phone.deviceId },
            ...{ now: b.clock.now(), zone: 'Europe/Berlin' },
          },
        ).length,
    );
  assert.deepEqual([named(own), named(open)], [1, 0]);

  await lab.pass(HOUR, 5 * MINUTE);
  const [phone, all] = [[b.phone.deviceId], [null]];
  assert.deepEqual([cards('reminder', 'the ring'), cards('reminder', 'the cake')], [phone, phone]);
  assert.deepEqual(cards('reminder', 'Milk'), all);
  const talks = [ring, cake, milk].map((slug) => lab.stored(slug).threadId);
  assert.equal(talks[0], talks[1], 'those of one device share a talk');
  assert.notEqual(talks[0], talks[2]);
});

test('private.morning: the morning card says neither what a private one found nor that it is missing', async (t) => {
  const { lab, b, own, from } = await start(t);
  const gather = (slug: string) =>
    automation({
      ...{ slug, name: `The ${slug}`, script: LOOKS, trigger: every('25 7 * * *') },
      delivery: { space: 'personal', notify: 'brief' },
    });
  lab.scripts.answer = (j) => ({ result: 'report', text: `Found by the ${j.input.automation}.` });
  await lab.make(gather('gift'), from(own));
  await lab.make(gather('ring'), from(own));
  await lab.make(gather('news'));
  await lab.make(
    automation({ slug: 'morning', brief: true, prompt: 'Write.', trigger: every('30 7 * * *') }),
  );
  await b.route('POST /automations/{bot}/{slug}/state', {
    params: { bot: 'primary', slug: 'ring' },
    body: { clientOpId: 'op-pause', state: 'pause' },
  });
  await lab.pass(22 * HOUR + 24 * MINUTE, 31 * MINUTE);
  await lab.pass(12 * MINUTE, MINUTE);
  const [card] = b.cards('digest');
  const words = JSON.stringify((card?.body as unknown as DigestCard | undefined)?.items);
  assert.match(words, /Found by the news/);
  assert.doesNotMatch(words, /[Tt]he (?:gift|ring)/);
});

test('private.link: what goes wrong with a sheet that a private talk follows is told there', async (t) => {
  const { b, own, open, cards } = await start(t);
  const say = (threadId: string, text: string): void =>
    b.tx((x) => {
      const link = { space: 'personal', collection: 'list', threadId };
      tell(x, link, { code: 'link_held', text, actions: ['ack'] });
    });
  say(own, 'The list of gifts is gone.');
  b.tx((x) => x.prepare('UPDATE threads SET archived_at = 1').run());
  say(own, 'The list of gifts is back.');
  assert.deepEqual(cards('notice', 'list of gifts'), [b.phone.deviceId, b.phone.deviceId]);
  b.tx((x) => x.prepare('UPDATE threads SET archived_at = NULL').run());
  say(open, 'The list of shops is gone.');
  assert.deepEqual(cards('notice', 'list of shops'), [null]);
});

test('private.name: a short name of private work is no news to another device, whose own work gets another one', async (t) => {
  const { lab, b, mac, own, from, listed } = await start(t);
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(own));
  const put = (
    by: typeof mac,
    name: string,
    more: { baseVersion?: number } = {},
  ): Promise<AutomationPutAnswer> =>
    b.route<AutomationPutAnswer>(
      'PUT /automations/{bot}/{slug}',
      {
        params: { bot: 'primary', slug: 'gift' },
        body: { clientOpId: `op-${name}`, automation: automation({ ...GIFT, name, script: OTHER }), ...more },
      },
      b.context(by),
    );
  const made = await put(mac, 'The boat', { baseVersion: 0 });
  await rest();
  assert.match(made.ref.slug, /^gift-[0-9a-f]{6}$/);
  assert.deepEqual(
    (await listed(mac)).map((a) => [a.slug, a.name]),
    [[made.ref.slug, 'The boat']],
  );
  assert.equal((await put(mac, 'The ship')).ref.slug, made.ref.slug, 'and the same one again');
  assert.equal((await listed()).find((a) => a.slug === 'gift')?.name, 'The gift');
  await assert.rejects(put(mac, 'The raft', { baseVersion: 1 }), codeIs('not_found'));
});

test('private.left: work of a device that was removed pauses, and one card says so without its name', async (t) => {
  const { lab, b, mac, own, from, talk, cards, heard, head } = await start(t);
  said(lab);
  const third = b.device('Another Mac');
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(talk(mac.deviceId)));
  await lab.make(automation({ slug: 'boat', name: 'The boat', script: LOOKS }), from(talk(third.deviceId)));
  await lab.make(automation({ slug: 'ring', name: 'The ring', script: LOOKS }), from(own));
  await lab.make(automation({ slug: 'tide', name: 'The tide', script: LOOKS }));
  const remove = async (deviceId: string): Promise<void> => {
    b.tx((x) => void x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([deviceId]));
    await b.crash();
  };
  const causes = (slug: string): string[] => lab.stored(slug).holds.map((h) => h.cause);
  const since = head();
  await remove(mac.deviceId);
  assert.deepEqual(['gift', 'boat', 'ring', 'tide'].map(causes), [['device_removed'], [], [], []]);
  assert.deepEqual(cards('notice', 'removed device'), [null]);
  assert.doesNotMatch(lab.notices('private_work_paused').join(), /gift|A Mac/i);
  assert.doesNotMatch(heard(b.phone.deviceId, since), /"gift"|The gift/);

  await b.crash();
  await remove(third.deviceId);
  assert.deepEqual(causes('boat'), ['device_removed']);
  assert.equal(lab.notices('private_work_paused').length, 1, 'one card says it for all of them');

  const before = lab.scripts.seen.length;
  await lab.pass(DAY, HOUR);
  const ran = lab.scripts.seen.slice(before).map((j) => j.input.automation);
  assert.deepEqual(ran.toSorted(), ['ring', 'tide']);
});

test('private.nobody: where the talk that asked is gone, what it finds is shown to no device', async (t) => {
  const { lab, b, mac, own, from, cards, heard, head } = await start(t);
  said(lab, 'A lost find.');
  await lab.make(automation({ ...GIFT, script: LOOKS }), from(own));
  b.tx((x) => x.prepare("UPDATE automations SET origin_thread = 'thr_gone'").run());
  const since = head();
  await lab.pass(2 * DAY, HOUR);
  const to = cards('text', 'lost find');
  assert.equal(to.length, 2);
  assert.ok(to.every((x) => x === NOBODY));
  assert.equal(
    new Set(
      b
        .read((r) => r.prepare("SELECT thread_id FROM cards WHERE kind = 'text'").all())
        .map((c) => c['thread_id']),
    ).size,
    1,
  );
  for (const device of [mac.deviceId, b.phone.deviceId])
    assert.doesNotMatch(heard(device, since), /lost find/);
});
