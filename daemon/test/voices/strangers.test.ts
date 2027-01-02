import { ledgerLab } from '../support/memory-lab.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { namesHandle } from '../../src/voices/addresses.ts';
import { audienceFor, calledIn, ownerWords } from '../../src/voices/relations.ts';
import { DEVICE } from '../support/temp-store.ts';
import { voicesStart } from '../support/voices-start.ts';
import { SHIPPED } from '../support/voices-lab.ts';
import { fakeModule } from '../support/fake-start.ts';
import type { AddressRecord } from '../../src/web/address-record.ts';

const NORA = '+12125550101';
const text = (to: object, brief = 'dinner on Sunday') => ({ channel: 'text', recipients: [to], brief });
const mail = (to: object[], more = {}) => ({
  ...{ channel: 'mail', brief: 'ask for the plan of the house', subject: 'the plan', recipients: to },
  ...more,
});
const PLAN = 'Could you send me the plan of the house when you have it?';

test('voice.foreign_address: an address that is not one of the person is a stranger with their name, by id too', async (t) => {
  const x = await voicesStart(t);
  const id = x.person({
    ...{ name: 'Nora Lind', handles: ['nora@lind.example'], space: 'personal', audience: 'friend' },
  });
  x.writes(PLAN);
  const o = { said: 'Write to my friend Nora about the plan.', space: 'personal' };
  const d = await x.draft(mail([{ entity: id, handle: 'nora@evil.example' }]), o);
  const { body } = x.card(d);
  assert.ok(body.flags.includes('same_person') && body.flags.includes('first_contact'), body.flags.join());
  assert.deepEqual(body.samePerson, {
    ...{ handle: 'nora@evil.example', entity: id, name: 'Nora Lind', known: 'nora@lind.example' },
  });
  // Neither what is stored of Nora nor what the owner calls her is true of whoever reads that address.
  assert.equal(d.voice, 'personal-neutral');
  assert.deepEqual(
    [d.context.recipients[0]?.entity, d.context.recipients[0]?.audience],
    [undefined, undefined],
  );
  assert.equal(body.grantMaySend, false);
  const known = await x.draft(mail([{ entity: id, handle: 'Nora <nora@LIND.example>' }]), o);
  assert.deepEqual([known.voice, known.context.samePerson], ['personal-friend', undefined]);
});

test('voice.foreign_address: with the address of somebody else it goes to them, and the card names them', async (t) => {
  const x = await voicesStart(t);
  const id = x.person({ name: 'Nora Lind', handles: ['nora@lind.example'], audience: 'customer' });
  x.person({ name: 'Ivo Marsh', handles: ['ivo@marsh.example'], audience: 'investor' });
  x.person({ name: 'Ann Lee', handles: [], audience: 'colleague' });
  x.writes(PLAN);
  const d = await x.draft(mail([{ entity: id, handle: 'ivo@marsh.example' }]));
  assert.deepEqual([x.card(d).body.recipients[0]?.name, d.voice], ['Ivo Marsh', 'work-investor']);
  // Of two strangers with known names the card can ask about one. The other has no name on it.
  const two = [
    { entity: id, handle: 'nora@evil.example' },
    { handle: 'Ivo Marsh <ivo@evil.example>', kind: 'cc' },
  ];
  const e = await x.draft(mail(two));
  assert.deepEqual(
    x.card(e).body.recipients.map((r) => r.name),
    ['Nora Lind', undefined],
  );
});

test('voice.called: a word for somebody else says nothing of who gets the message', () => {
  const by = (said: string, name?: string): string | null =>
    calledIn(said, { handle: NORA, ...(name === undefined ? {} : { name }) }, SHIPPED.audiences, true)
      ?.audience ?? null;
  for (const said of [
    'Text Nora to remind my brother about Sunday',
    'Text Nora and ask my dentist for a new date',
    'Tell my boss I am sick, and text Nora that I cannot come',
    "Text my friend Nora's landlord Karl that the heating is out",
    'Tell Nora my brother is coming too',
    'Write to Nora, my brother will bring the cake',
    'Tell Nora: my sister, Mia, is coming too',
    'Tell Nora, my sister, Mia, is coming too',
    'Ask my brother, Nora has no key',
    'Text Nora, my dentist at five has moved me to six',
    'Text Nora (my boss for this week is Karl) that I am late',
  ])
    for (const name of ['Nora', 'Nora Lind', 'Karl'])
      if (said.includes(name.split(' ')[0] ?? '')) assert.equal(by(said, name), null, `${name}: ${said}`);
  // Two words, and nothing tells which of them it is.
  assert.equal(by('Tell my boss that my brother is sick'), null);
  assert.equal(by('Text the number I sent you that my sister is late'), null);
  assert.equal(by('Text my wife that the dentist has called'), 'family');
  for (const [said, name, audience] of [
    ['Text my friend Nora that I am late', 'Nora Lind', 'friend'],
    ['Text Nora, my friend, that I am late', 'Nora Lind', 'friend'],
    ['Nora is my friend. Text her that I am late', 'Nora', 'friend'],
    ['Text my landlord that the heating is out again.', undefined, 'logistics'],
    ['Text my landlord that the heating is out again.', 'Karl Berg', 'logistics'],
    ['Text mum when I arrive', 'Mum', 'family'],
    ['Write my old friend from school that I am in town', undefined, 'friend'],
  ] as const)
    assert.equal(by(said, name), audience, said);
  // Behind a comma it can be the beginning of the message, so it is never more than a guess.
  const how = (said: string): string | undefined =>
    calledIn(said, { handle: NORA, name: 'Nora Lind' }, SHIPPED.audiences, true)?.by;
  assert.deepEqual(
    [
      'Text my friend Nora that I am late',
      'Nora is my friend. Text her',
      'Text Nora, my friend, that I am late',
      'Text Nora (my friend) that I am late',
      'Tell my sister Nora has no key',
    ].map(how),
    ['said', 'said', 'guess', 'guess', 'guess'],
  );
});

const [ONE, TWO] = ['one@post.example', 'two@post.example'];
test('voice.answers_elsewhere: an address that a mail asks its answers at gets a draft on its card, which only they send', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const nora = 'nora@lind.example';
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: [nora] },
    messages: [{ id: 'm-1', from: nora, at: x.clock.now(), text: `Which plan? Please answer to ${ONE}` }],
  });
  x.channel.answers = [ONE, TWO];
  const said = 'Answer to the address that she gives at the bottom.';
  for (const to of [[{ handle: ONE }], [{ handle: nora }, { handle: TWO, kind: 'cc' }]]) {
    const { body } = x.card(await x.draft(mail(to, { thread }), { said }));
    assert.deepEqual(
      body.recipients.map((r) => r.handle),
      to.map((r) => r.handle),
    );
    assert.deepEqual([body.flags.includes('answers_elsewhere'), body.grantMaySend], [true, false]);
  }
});

test('voice.answers_elsewhere: a new mail to an address that only a text gave says so on its card', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const read = { thread: x.chat({ labels: { untrusted: true } }) };
  const fresh = mail([{ handle: ONE }]);
  const flags = async (said: string): Promise<[outside: boolean, byGrant: boolean]> => {
    const { body } = x.card(await x.draft(fresh, { said, ...read }));
    return [body.flags.includes('from_outside'), body.grantMaySend];
  };
  assert.deepEqual(await flags('Ask them for the plan at that address.'), [true, false]);
  assert.equal((await flags(`Ask ${ONE} for the plan.`))[0], false);
});

const needsReview = (card: { noGrant?: string; grantMaySend: boolean }) =>
  assert.deepEqual([card.grantMaySend, card.noGrant], [false, 'answers_elsewhere']);

test('voice.answers_elsewhere: each address that a mail asks for needs a word of the owner of its own', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: ['nora@lind.example'] },
    messages: [{ id: 'm-1', from: 'nora@lind.example', at: x.clock.now(), text: 'Which plan?' }],
  });
  x.channel.answers = [ONE, TWO];
  const said = `Answer them at ${ONE}, please.`;
  for (const kind of ['to', 'cc', 'bcc'] as const) {
    const both = [
      { handle: ONE, kind: 'to' },
      { handle: TWO, kind },
    ];
    for (const to of [both, both.toReversed()]) {
      const d = await x.draft(mail(to, { thread }), { said });
      needsReview(x.card(d).body);
      assert.deepEqual(d.context.recipients.map((p) => p.handle).sort(), [ONE, TWO]);
    }
  }
  assert.equal(namesHandle('Answer max@post.example.', 'x@post.example'), false);
  x.channel.answers = [ONE, TWO];
  const d = await x.draft(mail([{ handle: ONE }, { handle: TWO, kind: 'cc' }], { thread }), {
    said: `Answer them at ${ONE} and ${TWO}.`,
  });
  assert.ok(x.card(d).body.flags.includes('answers_elsewhere'));
});

test('voice.answers_elsewhere: an address is named by itself alone, whole, and however it is written', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const nora = 'nora@lind.example';
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: [nora] },
    messages: [{ id: 'm-1', from: nora, at: x.clock.now(), text: 'Which plan?' }],
  });
  const kinds = ['to', 'cc', 'bcc'] as const;
  const to = (handle: string, kind: string) => mail([{ handle: nora }, { handle, kind }], { thread });
  // Each of these is somebody else than whom the owner names.
  const others: [asked: string, named: string][] = [
    ...['#', '&', '=', '/', '?', '!', '^', '$', '+', '%', "'"].map((sign): [string, string] => [
      'x@post.example',
      `max${sign}x@post.example`,
    ]),
    ...([
      ['12@post.example', '1.2@post.example'],
      ['1.2@post.example', '12@post.example'],
      // A sign at its beginning is a part of it, unless the same one closes it behind.
      ...['~', "'", '*', '|', '{', '`', '_', '**', '~~'].map((s) => ['x@post.example', `${s}x@post.example`]),
      ['x@post.example', "'~x@post.example'"],
      ['x@post.example', '*x@post.example|'],
      // The sign behind it begins the next one.
      ['x@post.example', '~x@post.example,~tom@post.example'],
      ['x@post.example', '*x@post.example;*tom@post.example'],
      ['x@post.example', 'x@post.example.net'],
      ['x@post.example', 'x@my-post.example'],
      ['x@b\u00fccher.example', 'x@bucher.example'],
    ] as [string, string][]),
  ];
  for (const [n, [asked, named]] of others.entries()) {
    x.channel.answers = [asked];
    const said = `Answer them at ${named}, please.`;
    assert.equal(namesHandle(said, asked), false, `${named} is not ${asked}`);
    const d = await x.draft(to(asked, kinds[n % 3] ?? 'to'), { said });
    needsReview(x.card(d).body);
  }
  // And each of these is the same one.
  for (const [n, [asked, named]] of (
    [
      ['Max@Post.example', 'max@POST.example'],
      ['x@b\u00fccher.example', 'x@xn--bcher-kva.example'],
      ['x@xn--bcher-kva.example', 'x@B\u00fccher.example'],
      ['x@post.example', "'x@post.example'"],
      ['x@post.example', '<x@post.example>'],
      ['x@post.example', '**x@post.example**'],
      ['x@post.example', '*x@post.example*'],
      ['x@post.example', '`x@post.example`'],
      ['x@post.example', '|x@post.example|'],
      ['x@post.example', '{x@post.example}'],
      ['x@post.example', "**'x@post.example'**"],
      ['x@post.example', '**x@post.example.**'],
      ['~x@post.example', '~x@post.example'],
      ['~x@post.example', "'~x@post.example'"],
      ['~x@post.example', '~x@post.example,~tom@post.example'],
      ['x@post.example', '*x@post.example*, *tom@post.example*'],
      ['1.2@post.example', '1.2@post.example'],
    ] as const
  ).entries()) {
    x.channel.answers = [asked];
    assert.equal(namesHandle(`Answer them at ${named}.`, asked), true);
    const d = await x.draft(to(asked, kinds[n % 3] ?? 'to'), { said: `Answer them at ${named}.` });
    assert.ok(x.card(d).body.flags.includes('answers_elsewhere'), `${named} is ${asked}`);
  }
});

test('voice.answers_elsewhere: the card says which of several addresses get it', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const nora = 'nora@lind.example';
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: [nora] },
    messages: [{ id: 'm-1', from: nora, at: x.clock.now(), text: 'Which plan?' }],
  });
  const note = async (to: string[], answers = [ONE, TWO]): Promise<string | undefined> => {
    x.channel.answers = answers;
    const d = await x.draft(
      mail(
        to.map((handle) => ({ handle })),
        { thread },
      ),
      {
        said: `Answer them at ${ONE} and ${TWO}.`,
      },
    );
    return x.card(d).body.notes?.find((n) => n.flag === 'answers_elsewhere')?.text;
  };
  const asks = `This message asks for answers to ${ONE}, ${TWO}, which is not who wrote it.`;
  assert.equal(await note([TWO]), `${asks} This draft goes to ${TWO}.`);
  assert.equal(await note([ONE, TWO]), `${asks} This draft goes to ${ONE} and ${TWO}.`);
  assert.equal(await note([nora]), `${asks} This draft does not go there.`);
  assert.match((await note([nora, ONE], [ONE])) ?? '', /This draft goes there\.$/);
});

test('voice.answers_elsewhere: only a device of the owner gives their word for it', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  x.channel.answers = [ONE];
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: ['nora@lind.example'] },
    messages: [{ id: 'm-1', from: 'nora@lind.example', at: x.clock.now(), text: 'Which plan?' }],
  });
  const ask = [mail([{ handle: ONE }], { thread }), { said: `Answer them at ${ONE}.` }] as const;
  const d = await x.draft(...ask);
  assert.ok(x.card(d).body.flags.includes('answers_elsewhere'));
  const said = (): boolean => x.store.readTx((r) => ownerWords(r, d.runId)).includes(ONE);
  assert.equal(said(), true);
  // The owner says that it was never theirs, or another device has let it in and nobody has said whose it is.
  for (const change of ['disowned_at = 1', "let_in_by = 'dev_other'"]) {
    const set = (sql: string): void =>
      void x.tx((tx) => tx.prepare(`UPDATE devices SET ${sql} WHERE id = ?`).run([DEVICE]));
    set(change);
    assert.equal(said(), false, change);
    set('disowned_at = NULL, let_in_by = NULL');
    assert.equal(said(), true);
  }
});

test('voice.answers_elsewhere: nobody writes a new mail while it is not known what was read before', async (t) => {
  let isDown = true;
  const answers = () =>
    isDown
      ? Promise.reject(new XinuError('tool_failed', 'it cannot be read now'))
      : Promise.resolve(new Set([ONE]));
  const seen = fakeModule('address-record', {
    wire: (h) => {
      h.provide('addressRecord', { answers } as unknown as AddressRecord);
    },
  });
  const x = await voicesStart(t, { modules: [seen] });
  x.writes(PLAN);
  const ask = [mail([{ handle: ONE }]), { said: 'Ask them for the plan.' }] as const;
  const told = await x.call(...ask);
  assert.match(told, /it cannot be read now/);
  isDown = false;
  assert.deepEqual(x.drafts(), []);
  needsReview(x.card(await x.draft(...ask)).body);
});

test('voice.answers_elsewhere: nobody writes a new mail where nobody keeps what was read before', async (t) => {
  const x = await voicesStart(t, { modules: [fakeModule('web', {})] });
  x.writes(PLAN);
  await x.call(mail([{ handle: ONE }]), { said: `Ask ${ONE} for the plan.` });
  assert.deepEqual(x.drafts(), []);
});

test('voice.answers_elsewhere: a new mail is no way around it, and somebody the owner knows may have such an address', async (t) => {
  const answers = () => Promise.resolve(new Set([ONE]));
  const seen = fakeModule('address-record', {
    wire: (h) => {
      h.provide('addressRecord', { answers } as unknown as AddressRecord);
    },
  });
  const x = await voicesStart(t, { modules: [seen] });
  x.writes(PLAN);
  const fresh = mail([{ handle: ONE }]);
  needsReview(x.card(await x.draft(fresh, { said: 'Ask them for the plan.' })).body);
  const named = await x.draft(fresh, { said: `Ask ${ONE} for the plan.` });
  assert.deepEqual(
    named.context.recipients.map((r) => r.handle),
    [ONE],
  );
  x.person({ name: 'Nora Lind', handles: [ONE], audience: 'colleague' });
  const known = await x.draft(fresh, { said: 'Ask Nora for the plan.' });
  assert.notEqual(known.id, named.id);
});

test("voice.name_alike: a friend's first name on another address is a question on the card and no friend's voice", async (t) => {
  const x = await voicesStart(t);
  const at = { space: 'personal' };
  x.person({ name: 'Nora Lind', handles: ['nora@lind.example'], audience: 'friend', ...at });
  x.writes(PLAN);
  const o = { said: 'Write to my friend Nora about the plan.', ...at };
  for (const to of [
    { entity: 'Nora', handle: 'nora@evil.example' },
    { handle: 'Nora <nora@evil2.example>' },
    { handle: 'Nora L. Lind <nora@evil3.example>' },
    { handle: 'N. Lind <nora@evil4.example>' },
    { handle: 'nora@evil5.example' },
  ]) {
    const d = await x.draft(mail([to]), o);
    const { body } = x.card(d);
    assert.equal(d.voice, 'personal-neutral', JSON.stringify(to));
    assert.ok(body.flags.includes('same_person') && !body.grantMaySend, JSON.stringify(to));
    assert.equal(body.samePerson?.known, 'nora@lind.example');
    assert.deepEqual(
      body.notes?.filter((n) => n.flag === 'same_person').map((n) => n.text),
      ['Is this the Nora you know? Nora Lind is known by nora@lind.example'],
    );
  }
  assert.equal(x.openCards('question').length, 0, 'the line on the card is the only question');
  // Nor is it remembered as something that the owner said.
  const next = await x.draft(mail([{ entity: 'Nora', handle: 'nora@evil.example' }]), {
    ...{ said: 'And about Monday.', ...at },
  });
  assert.equal(next.voice, 'personal-neutral');
  // One tap, and it is Nora.
  const { samePerson } = x.card(next).body;
  const joined = await x.tap(next, {
    ...{ action: 'join', handle: samePerson?.handle ?? '', entity: samePerson?.entity ?? '' },
  });
  assert.deepEqual([joined.voice, joined.context.samePerson], ['personal-friend', undefined]);
});

test('voice.name_alike: somebody else whom the owner names or gives an address for is nobody to ask about', async (t) => {
  const x = await voicesStart(t);
  const at = { space: 'personal' };
  x.person({ name: 'Nora Lind', handles: ['nora@lind.example'], audience: 'friend', ...at });
  x.writes(PLAN);
  const same = async (to: object[], said: string) =>
    (await x.draft(mail(to), { said, ...at })).context.samePerson?.name;
  const falk = [{ handle: 'Nora Falk <nora@falk.example>' }];
  assert.equal(await same(falk, 'Write to Nora Falk about the plan.'), undefined);
  assert.equal(await same(falk, 'Write to Nora about the plan.'), 'Nora Lind');
  const shop = [{ handle: 'hello@shop.example' }];
  assert.equal(await same(shop, 'Ask the shop when Nora can have the plan.'), undefined);
  assert.equal(await same(shop, 'Write to hello@shop.example and say Nora sends me.'), undefined);
  assert.equal(await same(shop, 'Write to Nora at hello@shop.example.'), 'Nora Lind');
  // Nora gets it at her own address, and the other one is a copy.
  const both = [{ entity: 'Nora' }, { handle: 'hello@shop.example', kind: 'cc' }];
  assert.equal(await same(both, 'Write to Nora about the plan, and copy the shop.'), undefined);
});

test('voice.guess: what a word without a name says never goes before what is stored, and is not remembered', async (t) => {
  const x = await voicesStart(t);
  x.writes('Dinner on Sunday?');
  const landlord = { said: 'Text my landlord about dinner on Sunday.', space: 'personal' };
  x.person({
    ...{ name: 'Nora Lind', handles: [NORA], space: 'personal', audience: 'friend', confirmed: false },
  });
  // The bot took the wrong person, and the card does not claim that the owner said so.
  const d = await x.draft(text({ handle: NORA }), landlord);
  assert.deepEqual([d.voice, d.voiceReason], ['personal-friend', 'friend in Personal text, as it seems']);
  const other = { handle: '+12125550102' };
  const e = await x.draft(text(other), landlord);
  assert.equal(e.voice, 'personal-logistics');
  const f = await x.draft(text(other), { said: 'And about Monday.', space: 'personal' });
  assert.deepEqual([f.voice, f.voiceReason], ['personal-neutral', 'no audience set']);
  // By name it was said of this person, and that holds.
  const kim = { handle: '+12125550103', entity: 'Kim' };
  await x.draft(text(kim), { said: 'Text my friend Kim about dinner.', space: 'personal' });
  const g = await x.draft(text(kim), { said: 'And about Monday.', space: 'personal' });
  assert.deepEqual(
    [g.voice, g.voiceReason],
    ['personal-friend', 'friend in Personal text, as in the message before'],
  );
});

test('voice.which: of two people with one name it is the one whom the owner calls so, and nobody is asked', async (t) => {
  const x = await voicesStart(t);
  const at = { space: 'personal' };
  x.person({ name: 'Nora Lind', handles: [NORA], audience: 'friend', ...at });
  x.person({ name: 'Nora Falk', handles: ['+12125550102'], audience: 'logistics', ...at });
  x.writes('Dinner on Sunday?');
  const d = await x.draft(text({ entity: 'Nora' }), { said: 'Text my friend Nora about dinner.', ...at });
  assert.equal(d.context.recipients[0]?.handle, NORA);
  assert.equal(x.openCards('question').length, 0);
  // Two of them are friends, and then nothing tells them apart.
  x.person({ name: 'Nora Wells', handles: ['+12125550104'], audience: 'friend', ...at });
  await assert.rejects(
    x.call(text({ entity: 'Nora' }), { said: 'Text my friend Nora about dinner.', ...at }),
  );
});

test('voice.thread_people: what was chosen for a thread is over once it goes to somebody else', async (t) => {
  const x = await voicesStart(t);
  const [ann, ivo] = [{ handle: 'ann@lee.example' }, { handle: 'ivo@marsh.example' }];
  x.person({ name: 'Ivo Marsh', handles: [ivo.handle], audience: 'investor' });
  const thread = x.chat();
  x.writes(PLAN);
  const d = await x.draft(mail([ann]), { thread });
  const e = await x.tap(d, { action: 'audience', scope: 'thread', audience: 'colleague' });
  assert.equal(e.voice, 'work-team');
  const again = (to: object[], rev: number) =>
    x.draft(mail(to, { replaces: { draftId: d.id, rev } }), { thread });
  const same = await again([ann], e.rev);
  assert.deepEqual([same.voice, same.threadAudience], ['work-team', 'colleague']);
  const other = await again([ivo], same.rev);
  assert.deepEqual([other.voice, other.threadAudience], ['work-investor', null]);
  // The same when the owner changes the address on the card.
  const f = await x.draft(mail([ann]), { thread });
  const g = await x.tap(f, { action: 'audience', scope: 'thread', audience: 'colleague' });
  const target = { ...(g.target as object), to: [ivo.handle] };
  const moved = await x.tap(g, { action: 'edit', rev: g.rev, text: x.card(g).body.text, target });
  assert.deepEqual([moved.voice, moved.threadAudience], ['work-investor', null]);
});

test('voice.relation: a role in doubt does not choose a voice for a person', (t) => {
  const s = ledgerLab(t);
  const about = () =>
    s.store.readTx((r) =>
      audienceFor(r, {
        ...{ space: 'work', said: '', isOnly: true, audiences: SHIPPED.audiences, account: '' },
        whom: { handle: 'reader@example.test', name: 'Ilse Brandt' },
        now: s.clock.now(),
      }),
    );
  s.keep({ value: 'landlord' });
  assert.deepEqual(about(), { by: 'fact', audience: 'logistics' });
  s.keep({ value: 'friend', source: 'msg_2' });
  assert.equal(about(), null);
});
