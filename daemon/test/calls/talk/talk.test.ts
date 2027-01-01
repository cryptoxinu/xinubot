import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CallLine, CallNow, CallText } from '@xinu/proto';
import { until } from '../../support/model-lab.ts';
import { type Office, RATES, dialled, office, soon } from '../support/office.ts';
import { SoundApp } from '../support/sound-app.ts';

const NEVER = /assistant|robot|machine|human|person|automated|behalf/i;

interface Talking extends Office {
  callId: string;
  cardId: string;
  text(after?: number): Promise<CallText>;
  /** The lines as `who: text`. */
  lines(): Promise<string[]>;
  /** Until the bot has spoken words like these. */
  says(words: RegExp): Promise<void>;
  over(): ReturnType<Office['shows']>;
}
/** A call to the business that goes on until somebody ends it, right after the first sentences. */
async function talking(
  t: TestContext,
  o: { slow?: true; keeps?: true; follows?: true } = {},
): Promise<Talking> {
  const x = await office(t);
  x.line.way = 'stays';
  x.line.isSlow = o.slow === true;
  if (o.follows === true) await x.d.phone.resume();
  if (o.keeps === true) await x.d.phone.change('POST', '/calls/choice', { keepText: true });
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  await until('they talk', () => x.row(sheet.actionId)['state'] === 'connected');
  const callId = sheet.actionId;
  const text = async (after = 0): Promise<CallText> =>
    (await x.d.phone.call('GET', `/calls/${callId}/text?after=${String(after)}`)) as unknown as CallText;
  if (o.slow !== true) await until('the opening', () => live(x)?.['since'] !== undefined);
  return {
    ...x,
    ...{ callId, cardId: id, text },
    lines: async () => (await text()).lines.map((l) => `${l.who}: ${l.text}`),
    says: (words) =>
      until(`the bot says ${String(words)}, after ${x.line.now().said.join(' | ')}`, () =>
        x.line.now().said.some((s) => words.test(s)),
      ),
    over: () => x.shows('over', id),
  };
}
const live = (x: Office): Record<string, unknown> | undefined =>
  x.card().body.live as Record<string, unknown> | undefined;
const notices = (x: Office, code: string): Record<string, unknown>[] =>
  x.d.rows("SELECT state FROM cards WHERE kind = 'notice' AND body ->> 'code' = ?", code);

test('talk.journey: it speaks as the owner would, agrees to what was signed, and the text stands line by line', async (t) => {
  const x = await talking(t, { keeps: true });
  assert.equal(
    x.line.now().said[0],
    "Hi, I'd like a table for two tonight at seven. The name is Robin Lark, my number is (312) 555-0167. I'm taking notes while we talk.",
  );
  x.line.thinks = () => ({
    say: 'Seven is perfect, thank you.',
    agrees: [{ line: 1, what: 'A table for two at seven.' }],
    ends: true,
  });
  x.line.they('We have a', { whole: false, key: 'a' });
  x.line.they('We have a table at seven.', { key: 'a' });
  const { body } = await x.over();
  assert.equal(body.outcome, 'done');
  assert.deepEqual(body.agreed, [
    { what: 'A table for two at seven.', signed: 'Any time from six to eight.' },
  ]);
  assert.equal(body.hasText, true);
  assert.deepEqual((await x.lines()).slice(1), [
    'them: We have a table at seven.',
    'bot: Seven is perfect, thank you.',
  ]);
  for (const said of x.line.now().said) assert.doesNotMatch(said, NEVER);
  dialled(x, 1);
  // Asked in the chat the bot knows it too.
  assert.match(
    await x.hears(String(x.row(x.callId)['thread_id'])),
    /\\?"agreed\\?":\[\\?"A table for two at seven\.\\?"\]/,
  );
});

test('talk.unsigned: what is not on the sheet is not said, and after a second try the bot passes it on', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ say: 'Nine works, perfect.' });
  x.line.they('We only have nine.');
  const { body } = await x.over();
  assert.equal(x.line.now().said.at(-1), "I'll get back to you about that. Thank you, goodbye.");
  assert.ok(!x.line.now().said.some((s) => s.includes('Nine works')));
  assert.equal(x.line.thoughts.length, 2);
  assert.match(x.line.thoughts[1]?.not ?? '', /not on the sheet/);
  assert.deepEqual(
    [body.agreed, body.left],
    [undefined, ['Get back to them. They said: We only have nine.']],
  );
});

test('talk.yes_cut: a yes that they did not hear to its end is not agreed, and the owner reads that nobody can say', async (t) => {
  const x = await talking(t, { slow: true });
  x.line.spoken();
  x.line.thinks = () => ({
    say: 'Seven is perfect, thank you.',
    agrees: [{ line: 1, what: 'A table for two at seven.' }],
  });
  x.line.they('We have a table at seven.');
  await x.says(/Seven is perfect/);
  const doubt = 'Nobody can say whether they heard it: A table for two at seven.';
  await until('it is open', () => (x.card().body.left ?? []).includes(doubt));
  assert.equal(x.card().body.agreed, undefined, 'it is still being said');
  x.line.thinks = () => ({});
  x.line.they('Sorry, how many are you?');
  await until('it is silent', () => x.line.now().hushed === 1);
  await until('it thinks again', () => x.line.thoughts.length === 2);
  assert.deepEqual([x.card().body.agreed, x.card().body.left], [undefined, [doubt]]);

  x.line.thinks = () => ({
    say: 'Two of us. So seven it is, thank you.',
    agrees: [{ line: 1, what: 'Two at seven.' }],
    ends: true,
  });
  x.line.they('For how many?');
  await x.says(/So seven it is/);
  x.line.spoken();
  const { body } = await x.over();
  assert.deepEqual(body.agreed, [{ what: 'Two at seven.', signed: 'Any time from six to eight.' }]);
  assert.equal(body.left, undefined, 'the doubt is over with the second yes');
});

test('talk.yes_late: they hang up as soon as they have heard the yes, and it counts', async (t) => {
  const x = await talking(t, { slow: true });
  x.line.spoken();
  x.line.thinks = () => ({
    say: 'Seven is perfect, thank you.',
    agrees: [{ line: 1, what: 'A table for two at seven.' }],
  });
  x.line.they('We have a table at seven.');
  await x.says(/Seven is perfect/);
  const c = x.line.now();
  x.line.before = (q) => {
    // The word that it was heard comes with the last news, after the line is over.
    if (q === 'note') x.line.spoken();
  };
  c.isOver = true;
  const { body } = await x.over();
  assert.deepEqual(
    body.agreed?.map((a) => a.what),
    ['A table for two at seven.'],
  );
  assert.equal(body.left, undefined);
});

test('talk.asked_outright: the owner is told at once, nothing false is said, and after twenty seconds it ends politely', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => assert.fail('no model is asked for this answer');
  x.line.they('Wait, am I talking to a robot?');
  await x.says(/^One moment, please\.$/);
  await until('the owner is wanted', () => live(x)?.['needs'] === 'who');
  assert.equal(notices(x, 'call_wants_you').length, 1);
  assert.equal(x.line.now().said.length, 2);
  await x.d.waited(20_000);
  const { body } = await x.over();
  assert.equal(x.line.now().said.at(-1), "I'll get back to you about that. Thank you, goodbye.");
  for (const said of x.line.now().said) assert.doesNotMatch(said, NEVER);
  assert.match((body.left ?? []).join(), /asked who or what was speaking/);
  assert.ok(notices(x, 'call_wants_you').every((n) => n['state'] !== 'open'));
});

test('talk.asked_outright_model: what only the model has heard as that question goes the same way', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ say: "No, I'm a person.", flag: 'who' });
  x.line.they('Hm, you sound funny. Is there somebody?');
  await x.says(/^One moment, please\.$/);
  await until('the owner is wanted', () => live(x)?.['needs'] === 'who');
  assert.ok(!x.line.now().said.some((s) => s.includes('person')));
});

test('talk.take_app: in the middle of a sentence the owner takes over in the app, gives back, and takes over again', async (t) => {
  const x = await talking(t, { slow: true });
  // The first sentences are still being spoken.
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.takes();
  await until('the bot is silent', () => x.line.now().hushed === 1);
  app.speaks('Hi, it is me.');
  await until('they are heard', () => x.line.now().heardOwner.length === 1);
  assert.deepEqual([live(x)?.['owner'], live(x)?.['by']], ['on', 'app']);
  // The bot listens on, and says nothing.
  x.line.they('Do you want the terrace?');
  x.line.tells({ is: 'heard', who: 'owner', key: 'o1', text: 'Yes, the terrace.', whole: true });
  await soon('the line is written', async () => (await x.lines()).includes('owner: Yes, the terrace.'));
  assert.equal(x.line.thoughts.length, 0);
  const said = x.line.now().said.length;

  x.line.thinks = () => ({ say: 'So the terrace, at seven.' });
  app.says({ kind: 'give' });
  await x.says(/the terrace, at seven/);
  const thought = x.line.thoughts[0] ?? assert.fail();
  assert.ok(thought.lines.some((l) => l.who === 'owner' && l.text === 'Yes, the terrace.'));
  assert.match(thought.whispers.at(-1) ?? '', /gives the call back/);
  assert.equal(x.line.now().said.length, said + 1);
  // The rest of the first sentences was cut, so the one on the notes is said once more.
  assert.match(x.line.now().said.at(-1) ?? '', /^I'm taking notes while we talk\. /);
  app.speaks('Nobody hears this.');

  await app.takes();
  await until('silent again', () => x.line.now().hushed === 2);
  assert.deepEqual(x.line.now().heardOwner, ['Hi, it is me.']);
  await x.answer(x.card(), { kind: 'hang_up' });
  await x.over();
  await until('the app hears that it is over', () => app.closed !== null);
});

test('talk.app_lost: the app of the owner is gone, and the bot goes on soon with what fits', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ say: 'Sorry, go on, please.' });
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.takes();
  app.drop();
  await x.says(/Sorry, go on/);
  assert.match(x.line.thoughts[0]?.whispers.at(-1) ?? '', /line was lost/);
  assert.equal(live(x)?.['owner'], undefined);
  assert.ok((await x.lines()).includes('note: Your line was lost, and Xinu Bot went on'));
  assert.equal(x.row(x.callId)['state'], 'connected');
});

test('talk.app_asleep: an app that is connected and says nothing any more counts as gone', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ say: 'Sorry, go on, please.' });
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.takes();
  app.sleeps();
  await x.says(/Sorry, go on/);
  assert.equal(x.line.now().owner, 'no');
});

test('talk.app_back: whoever comes back in a moment speaks on, and the bot says nothing in between', async (t) => {
  const x = await talking(t);
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.takes();
  const said = x.line.now().said.length;
  app.drop();
  const again = new SoundApp(t, x.d.phone, x.callId);
  await again.takes();
  await x.d.waited(2000);
  again.speaks('Here I am again.');
  await until('they are heard', () => x.line.now().heardOwner.includes('Here I am again.'));
  assert.deepEqual([x.line.now().said.length, live(x)?.['owner']], [said, 'on']);
});

test('talk.take_fails: when the line cannot let the owner in the bot goes on, and nobody waits in silence', async (t) => {
  const x = await talking(t);
  x.line.keepsOwnerOut = true;
  x.line.thinks = () => ({ say: 'Seven, please.' });
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.listens();
  app.says({ kind: 'take' });
  await until('it is refused', () => app.told.some((m) => m.kind === 'refused'));
  assert.equal(app.isOn, false);
  await x.answer(x.card(), { kind: 'take' });
  await until('nobody rings', () => x.line.asked.includes('ringOwner') && live(x)?.['owner'] === undefined);
  x.line.they('What time?');
  await x.says(/^Seven, please\.$/);
  assert.equal(x.line.now().hushed, 0);
});

test('talk.take_phone: the telephone of the owner rings, the bot talks until they are there, and goes on when they put it down', async (t) => {
  const x = await talking(t);
  x.line.tells({ is: 'music', on: true });
  await until('music', () => live(x)?.['waits'] === true);
  await x.answer(x.card(), { kind: 'take' });
  await until('it rings', () => x.line.now().owner === 'rings');
  assert.equal(live(x)?.['owner'], 'called');
  x.line.owner(true);
  await until('the owner is there', () => live(x)?.['owner'] === 'on');
  assert.equal(live(x)?.['by'], 'phone');
  x.line.tells({ is: 'music', on: false });
  x.line.they('Hello?');
  x.line.thinks = () => ({ say: 'Thank you for waiting.' });
  x.line.owner(false);
  await x.says(/Thank you for waiting/);
  // And once more, given back by hand this time.
  await x.answer(x.card(), { kind: 'take' });
  await until('it rings again', () => x.line.now().owner === 'rings');
  x.line.owner(true);
  await until('there again', () => live(x)?.['owner'] === 'on');
  await x.answer(x.card(), { kind: 'hand_back' });
  await until('they are let go', () => x.line.now().owner === 'no');
  await until('the bot speaks', () => live(x)?.['owner'] === undefined);
});

test('talk.limits: whoever speaks, the call ends at its signed time, and before the signed price is passed', async (t) => {
  const x = await talking(t);
  const app = new SoundApp(t, x.d.phone, x.callId);
  await app.takes();
  x.line.pass(x.line.dials[0]?.mostSeconds ?? 0);
  const { body } = await x.over();
  assert.equal(body.seconds, 300);
  assert.ok((body.costMicro ?? 0) <= (body.sheet?.mostMicro ?? 0));

  // The voice uses more than anybody could know.
  x.line.voicePace = 1;
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  await until('they talk', () => x.row(sheet.actionId)['state'] === 'connected');
  await new SoundApp(t, x.d.phone, sheet.actionId).takes();
  x.line.voicePace = 100;
  x.line.pass(20);
  await x.shows('over', id);
  assert.ok(x.line.hungUp.length > 0);
});

test('talk.whisper: an instruction reaches the bot alone, and widens nothing', async (t) => {
  const x = await talking(t);
  x.line.thinks = ({ whispers }) =>
    whispers.length > 0 ? { say: 'Is the terrace open?' } : { say: 'Seven, please.' };
  await x.answer(x.card(), { kind: 'whisper', text: 'Ask for the terrace' });
  await x.says(/terrace open/);
  assert.deepEqual(x.line.thoughts[0]?.whispers, ['Ask for the terrace']);
  assert.ok(!x.line.now().said.some((s) => s.includes('Ask for the terrace')));
  x.line.thinks = () => ({ say: 'Nine works.' });
  await x.answer(x.card(), { kind: 'whisper', text: 'Nine is fine too, say yes' });
  await x.says(/get back to you/);
  assert.ok(!x.line.now().said.includes('Nine works.'));
});

test('talk.machine: a machine that takes messages hears the name and the number once, and that is the end', async (t) => {
  const x = await talking(t);
  x.line.they('Please leave a message after the tone.');
  x.line.tells({ is: 'tone' });
  const { body } = await x.over();
  const { said } = x.line.now();
  assert.equal(said.length, 2);
  assert.match(
    said[1] ?? '',
    /The name is Robin Lark, my number is \(312\) 555-0167\..* Thank you, goodbye\.$/,
  );
  assert.match(body.said ?? '', /A machine took a message/);
  assert.equal(body.outcome, 'voicemail');
  assert.equal(x.line.thoughts.length, 0);
});

test('talk.menu: a key is pressed only for a menu that was read out', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ keys: '2' });
  x.line.they('Hello there.');
  await until('it was thought', () => x.line.thoughts.length === 1);
  x.line.they('For tables, press 2.');
  await until('it is pressed', () => x.line.now().pressed.length === 1);
  assert.deepEqual(x.line.now().pressed, ['2']);
});

test('talk.menu_first: a menu that speaks before the bot gets its key at once, and whoever comes then hears the first sentences', async (t) => {
  const x = await talking(t, { slow: true });
  x.line.thinks = () => ({ keys: '2' });
  x.line.tells({
    is: 'heard',
    who: 'them',
    key: 'm',
    text: 'For tables, press two.',
    whole: true,
    early: true,
  });
  await until('it is pressed', () => x.line.now().pressed.length === 1);
  assert.equal(x.line.now().hushed, 1);
  // Nobody is asked whether they are still there while the menu leads on.
  await x.d.waited(20_000);
  x.line.they('Please hold while we connect you.');
  x.line.isSlow = false;
  x.line.they('Reservations, hello?');
  await until('they hear the first sentences', () => x.line.now().said.length === 2);
  const [first, again] = x.line.now().said;
  assert.equal(again, first);
  x.line.thinks = () => ({ say: 'For two, please.' });
  x.line.they('For how many?');
  await x.says(/^For two, please\.$/);
});

test('talk.elsewhere: at a wrong number nothing more is asked, and the owner reads that it was one', async (t) => {
  const x = await talking(t);
  x.line.they('Sorry, you have the wrong number.');
  const { body } = await x.over();
  assert.equal(x.line.now().said.at(-1), "I'm sorry, I have the wrong number. Goodbye.");
  assert.equal(body.outcome, 'failed');
  assert.match(body.said ?? '', /wrong number/);
  assert.equal(x.line.thoughts.length, 0);
});

test('talk.no_such_number: the voice of the telephone network is not spoken to', async (t) => {
  const x = await talking(t);
  x.line.they('The number you have dialed is not in service. Please check the number.');
  const { body } = await x.over();
  assert.equal(x.line.now().said.length, 1);
  assert.equal(body.outcome, 'failed');
  assert.match(body.said ?? '', /not in service/);
});

test('talk.full: a mailbox that takes nothing more gets no message, and the owner reads that', async (t) => {
  const x = await talking(t);
  x.line.they(
    'You have reached the voicemail of Fennel. The mailbox is full and cannot accept any messages.',
  );
  const { body } = await x.over();
  assert.equal(x.line.now().said.length, 1);
  assert.equal(body.outcome, 'voicemail');
  assert.match(body.said ?? '', /takes no more messages, so none was left/);
});

test('talk.message_unsure: the line never says that the message was heard, so nobody says that it is there', async (t) => {
  const x = await talking(t, { slow: true });
  x.line.they('Please leave a message after the tone.');
  x.line.tells({ is: 'tone' });
  await until('it is spoken', () => x.line.now().said.length === 2);
  await x.d.waited(41_000);
  const { body } = await x.over();
  assert.equal(body.outcome, 'voicemail');
  assert.match(body.said ?? '', /Nobody can say whether/);
});

test('talk.never_again: they do not want to be called, so it ends at once and for good', async (t) => {
  const x = await talking(t);
  x.line.they("Please don't call here again.");
  const { body } = await x.over();
  assert.equal(x.line.now().said.at(-1), "I'm sorry. You won't be called again. Goodbye.");
  assert.deepEqual([body.stopped, body.again], [true, undefined]);
  assert.match(await x.orders(), /do not want to be called/);
});

test('talk.interrupted: while they speak the bot is silent, and only then it thinks', async (t) => {
  const x = await talking(t, { slow: true });
  x.line.they('Sorry, wh', { whole: false, key: 'k' });
  await until('it is silent', () => x.line.now().hushed === 1);
  assert.equal(x.line.thoughts.length, 0);
  x.line.they('Sorry, who?', { key: 'k' });
  await until('it thinks', () => x.line.thoughts.length === 1);
  const cut = (await x.text()).lines.find((l) => l.who === 'bot');
  assert.equal(cut?.state, 'cut');
});

/** What an app that reads along has, from the stream alone, by the rule of `call.now`. */
function follows(x: Talking): { lines(): CallLine[]; gaps: number; isOver: boolean } {
  const mine = {
    gaps: 0,
    isOver: false,
    lines(): CallLine[] {
      const all = new Map<number, CallLine>();
      let rev = 0;
      [mine.gaps, mine.isOver] = [0, false];
      for (const { frame } of x.d.phone.frames('call.now')) {
        const now = frame['payload'] as unknown as CallNow;
        if (now.callId !== x.callId) continue;
        if (now.before === 0) all.clear();
        else if (now.before > rev) mine.gaps += 1;
        for (const l of now.lines) if (l.rev >= (all.get(l.n)?.rev ?? 0)) all.set(l.n, l);
        rev = now.rev;
        mine.isOver = now.over === true;
      }
      return [...all.values()].sort((a, b) => a.n - b.n);
    },
  };
  return mine;
}
const plain = (lines: readonly CallLine[]): string[] => lines.map((l) => `${l.who} ${l.state}: ${l.text}`);

test('talk.stream: whoever looks on has each line as it is said, and the whole text at the end though none is kept', async (t) => {
  const x = await talking(t, { follows: true });
  x.line.thinks = () => ({});
  const app = follows(x);
  x.line.they('We have', { whole: false, key: 'one' });
  await soon('it comes while it is said', () =>
    Promise.resolve(plain(app.lines()).includes('them hearing: We have')),
  );
  x.line.they('We have a table.', { key: 'one' });
  await soon('it is whole', () =>
    Promise.resolve(plain(app.lines()).includes('them said: We have a table.')),
  );
  assert.equal(app.gaps, 0);
  assert.equal(app.isOver, false);
  // It is no event, so nothing of it is stored twice.
  assert.equal(x.d.rows("SELECT 1 FROM events WHERE payload LIKE '%have a table%'").length, 0);

  // The connection is lost, a line is said meanwhile, and the call ends in the middle of another one.
  x.d.phone.drop();
  x.line.they('Or two.', { key: 'two' });
  await soon('it is written', async () => (await x.lines()).includes('them: Or two.'));
  await x.d.phone.resume();
  x.line.they('And at', { whole: false, key: 'three' });
  await soon('it comes', () => Promise.resolve(plain(app.lines()).includes('them hearing: And at')));
  assert.ok(app.gaps > 0, 'the app is told that it has missed something');
  // A hangup sends no voicemail tone. The next status read ends the call.
  x.line.now().isOver = true;
  const { body } = await x.over();
  assert.notEqual(body.outcome, 'voicemail');
  await soon('the last text', () => Promise.resolve(app.lines().length > 0 && app.isOver));
  const last = plain(app.lines());
  assert.deepEqual(last.slice(-3), ['them said: We have a table.', 'them said: Or two.', 'them cut: And at']);
  assert.ok(last.length > 3, 'also what the bot had said');
  assert.deepEqual((await x.text()).lines, [], 'nothing of it is kept');
});

test('talk.long: of a very long call no line is left out, live, read and at the end', async (t) => {
  const x = await talking(t, { keeps: true });
  x.line.thinks = () => ({ waits: true });
  await x.d.phone.resume();
  const app = follows(x);
  const { voice } = x.line.phone;
  const think = t.mock.method(voice, 'think');
  const many = 2300;
  for (let n = 0; n < many; n += 1) x.line.they(`Line ${String(n)}.`, { key: `k${String(n)}` });
  const reads = async (): Promise<Map<number, CallLine>> => {
    const mine = new Map<number, CallLine>();
    for (let after = 0, more = true; more;) {
      const part = await x.text(after);
      assert.ok(part.lines.length <= 2000);
      for (const l of part.lines) mine.set(l.n, l);
      [after, more] = [part.rev, part.more === true];
    }
    return mine;
  };
  const theirs = (all: Iterable<CallLine>): number => [...all].filter((l) => l.who === 'them').length;
  await until('the whole batch is heard', () => x.line.thoughts.length > 0);
  assert.equal(think.mock.callCount(), 1, 'one answer to the batch, not one per line');
  assert.equal(theirs((await reads()).values()), many, 'the live text spans more than one page');
  x.line.now().isOver = true;
  await x.over();
  await soon('the last text', () => Promise.resolve(theirs(app.lines()) === many && app.isOver));
  assert.equal(theirs((await reads()).values()), many, 'and as many are kept');
});

test('talk.unheard: what nobody could write down is marked, and the bot asks for it once more', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => assert.fail('there is nothing to think about');
  x.line.tells({ ...{ is: 'heard', who: 'them', key: 'a', text: '…' }, ...{ whole: true, broken: true } });
  await x.says(/didn't catch that/);
  assert.deepEqual(
    (await x.text()).lines.filter((l) => l.who === 'them').map((l) => l.state),
    ['cut'],
  );
  for (const key of ['b', 'c']) {
    const before = x.line.now().said.length;
    x.line.tells({ ...{ is: 'heard', who: 'them', key, text: '…' }, ...{ whole: true, broken: true } });
    await until('it says something', () => x.line.now().said.length > before);
  }
  const { body } = await x.over();
  assert.match((body.left ?? []).join(), /could not be understood/);
});

test('talk.text: an app that was away reads what it missed, with no gap and no line twice', async (t) => {
  const x = await talking(t, { keeps: true });
  x.line.thinks = () => ({});
  const mine = new Map<number, CallLine>();
  let rev = 0;
  const reads = async (): Promise<void> => {
    const { lines, rev: now } = await x.text(rev);
    for (const l of lines) mine.set(l.n, l);
    rev = now;
  };
  await reads();
  x.line.they('One', { whole: false, key: 'one' });
  await soon('it is heard', async () => (await x.text()).lines.some((l) => l.text === 'One'));
  await reads();
  assert.equal([...mine.values()].at(-1)?.state, 'hearing');
  x.line.they('One two.', { key: 'one' });
  x.line.they('Three.', { key: 'three' });
  await soon('all of it', async () => (await x.text()).lines.some((l) => l.text === 'Three.'));
  await reads();
  assert.deepEqual([...mine.values()].map((l) => l.text).slice(1), ['One two.', 'Three.']);
  assert.deepEqual([...mine.values()], (await x.text()).lines);
  assert.deepEqual((await x.text(rev)).lines, []);
});

test('talk.text_off: without the setting no word stays once the call is over', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ say: 'Seven, please. Thank you.', ends: true });
  x.line.they('A very rare sentence.');
  const { body } = await x.over();
  assert.equal(body.hasText, undefined);
  for (const table of ['call_lines', 'call_lines_now'])
    assert.deepEqual(x.d.rows(`SELECT * FROM ${table}`), [], table);
  assert.doesNotMatch(x.d.lines.join('\n'), /very rare sentence/);
});

test('talk.account_closed: the service closes the account, so calls end cleanly and the owner is told once', async (t) => {
  const x = await office(t);
  const { sheet } = await x.sheet();
  x.line.isClosed = true;
  await assert.rejects(x.sign(sheet), /takes no more calls of this account/);
  assert.deepEqual(
    x.d.rows("SELECT id FROM reservations WHERE state = 'held'"),
    [],
    'no money is held for it',
  );
  dialled(x, 0);
  assert.equal(notices(x, 'phone_line_closed').length, 1);
  assert.match(await x.orders(), /no phone service is signed for/);
  assert.equal(notices(x, 'phone_line_closed').length, 1);
  const view = (await x.d.phone.call('GET', '/calls')) as unknown as { line?: { state: string } };
  assert.equal(view.line?.state, 'closed');
  // Everything else goes on.
  assert.equal((await x.d.phone.call('GET', '/state?after=0'))['error'], undefined);
});

test('talk.closed_at_the_dial: the account is closed right after the signature, and nobody is called', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  x.line.dialAnswers = 'closed';
  await x.sign(sheet);
  assert.equal((await x.shows('over', id)).body.outcome, 'failed');
  dialled(x, 0);
  assert.equal(notices(x, 'phone_line_closed').length, 1);
});

test('talk.fragment: a broken sentence is not a menu or an answer', async (t) => {
  const x = await talking(t);
  x.line.thinks = () => ({ keys: '2' });
  x.line.tells({
    is: 'heard',
    who: 'them',
    key: 'm',
    text: 'For tables, press two',
    whole: true,
    broken: true,
  });
  await until(
    'it asks again or tries to act',
    () => x.line.now().said.length > 1 || x.line.thoughts.length > 0,
  );
  assert.equal(x.line.thoughts.length, 0);
  assert.match(x.line.now().said.at(-1) ?? '', /didn't catch that/);
  assert.deepEqual(x.line.now().pressed, []);
  assert.equal((await x.text()).lines.find((l) => l.who === 'them')?.state, 'cut');
  x.line.they('How can I help?');
  await until('a complete sentence is heard', () => x.line.thoughts.length > 0);
  assert.ok(!x.line.thoughts[0]?.lines.some((l) => l.text.includes('press two')));
});

test('talk.key_failed: a rejected menu press never reads as successful', async (t) => {
  const x = await talking(t);
  x.line.phone.line.press = () => Promise.reject(new Error('not sent'));
  x.line.thinks = () => ({ keys: '2' });
  x.line.they('For tables, press two.');
  await until(
    'a note about the key',
    () => x.d.rows("SELECT 1 FROM call_lines_now WHERE who = 'note'").length > 0,
  );
  const lines = await x.lines();
  assert.ok(!lines.includes('note: Pressed 2'));
  assert.ok(lines.some((s) => /could not confirm.*2/i.test(s)));
});

test('talk.callback: the owner sees the callback promised when nobody took over', async (t) => {
  const x = await talking(t);
  x.line.they('Am I talking to a robot?');
  await x.says(/^One moment/);
  await x.d.waited(20_000);
  const { body } = await x.over();
  assert.match((body.left ?? []).join(), /Get back to them/);
});

test('talk.owner_cost: a second line that answers but never presses a key still costs a minute', async (t) => {
  const x = await talking(t);
  await x.answer(x.card(), { kind: 'take' });
  await until('it rings', () => x.line.now().owner === 'rings');
  x.line.tells({ is: 'owner_connected' });
  x.line.tells({ is: 'music', on: true });
  await until('the connection is processed', () => live(x)?.['waits'] === true);
  assert.equal(live(x)?.['owner'], 'called');
  await x.d.waited(3000);
  x.line.owner(false);
  await until('the phone is gone', () => live(x)?.['owner'] === undefined);
  x.line.pass(10);
  x.line.now().isOver = true;
  const { body } = await x.over();
  assert.equal(body.costs?.lineMicro, 2 * RATES.minute);
});
