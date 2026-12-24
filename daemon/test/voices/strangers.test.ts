import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calledIn } from '../../src/voices/relations.ts';
import { voicesStart } from '../support/voices-start.ts';
import { SHIPPED } from '../support/voices-lab.ts';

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
