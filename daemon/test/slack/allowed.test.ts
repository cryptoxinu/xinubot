import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { DANA, LEE, OWNER } from '../support/fake-slack/index.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { ownTexts } from '../support/own-texts.ts';
import { pastUndo, signsShortUndo } from '../support/past-undo.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type Shown, type SlackDaemon, WROTE, call, says, slackDaemon } from '../support/slack-daemon.ts';
import { cardOnPhone, diesAt, ends, programsOf } from '../support/slack-killed.ts';

interface Desk {
  x: SlackDaemon;
  chat: string;
  /** The writer of drafts writes this from now on. */
  writes: (text: string) => void;
  /** Dana asks something in #team. Gives the draft with which the bot answers it by itself, as far as it may. */
  asked: (text: string) => JsonObject;
  /** The owner signs that the bot may answer in #team without a question. */
  allow: () => Promise<void>;
  /** The card of the draft that is still the owner's. */
  open: () => Shown;
}
const sends = (draft: JsonObject): Turn => call('draft_message', { ...draft, intent: 'send_if_allowed' });

/** Bots may post in #team since a first post of the owner, and the voice for it knows how the owner writes. */
async function deskOf(t: TestContext): Promise<Desk> {
  let text = WROTE;
  const x = await slackDaemon(t, { writes: () => text });
  const { d, there, account } = x;
  await x.mayPost();
  d.store.tx((tx) => {
    const files = Object.entries(ownTexts()).map(([path, own]) => ({
      path: path.replace('work-partner', 'personal-neutral').replace('mail-new', 'slack-reply'),
      text: own.replace('channel: mail\naudience: customer', 'channel: slack'),
    }));
    const actor = { kind: 'system', job: 'test' } as const;
    d.host.port('homeRepo').commitIn(tx, { verb: 'edit', files, origin: 'owner', actor });
  });
  const { ts } = there.say('C0TEAM', DANA, 'Who has the key?');
  await x.send(await x.draft('C0TEAM', { ts }), 'It is with me.');
  assert.deepEqual(
    there.posted.map(({ post }) => post.text),
    ['It is with me.'],
  );
  const made = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  return {
    ...{ x, chat: (made['thread'] as { id: string }).id },
    writes: (next) => void (text = next),
    asked(question) {
      const { ts } = there.say('C0TEAM', DANA, question);
      return {
        ...{ op: 'draft', channel: 'slack', brief: 'tell them', recipients: [{ handle: 'C0TEAM' }] },
        thread: { channel: 'slack', account, conversation: 'C0TEAM', ts, threadTs: ts },
      };
    },
    async allow() {
      const sheets = mandateApp(d, d.phone);
      const subject = { kind: 'conversation', account, conversation: 'C0TEAM' };
      const offer = await sheets.stage({
        ...{ space: 'personal', everyday: true },
        add: [
          {
            ...{ tool: 'draft_message', operation: 'send', subject },
            ...{ coversTainted: true, coversDisclosure: true },
          },
        ],
      });
      await sheets.confirm(sheets.sign(offer));
    },
    open: () =>
      x.cards().findLast((c) => c.cardState === 'open' && c.state === 'open') ??
      assert.fail(`no draft is open: ${JSON.stringify(x.cards()).slice(-2000)}`),
  };
}
const whyKept = (c: DraftCard): string => JSON.stringify([c.noGrant, c.flags, c.notes, c.lint]);
/** What became of each draft, and the last that the model was told. */
const whyHere = (x: SlackDaemon): string =>
  JSON.stringify([
    x.cards().map((c) => [c.text, c.state, whyKept(c)]),
    x.d.rows('SELECT state, state_reason, authorised_by FROM actions ORDER BY rowid'),
    x.given().slice(-2500),
  ]);

test('daemon.slack: a post that the owner has allowed goes without a question, and never to everybody, elsewhere, to others or twice', async (t) => {
  const { x, chat, writes, asked, allow, open } = await deskOf(t);
  const { d, there } = x;
  const texts = (): string[] => there.posted.slice(1).map(({ post }) => post.text);
  const grants = (): [string, number][] =>
    d.rows('SELECT state, uses FROM grants').map((g) => [String(g['state']), Number(g['uses'])]);

  // -- Nothing allows it yet: the draft waits on its card, and an answer names nobody whom a text has brought up.
  const where = asked('Where is the key now?');
  x.next.push(sends(where));
  assert.equal(await d.ask(chat, 'Answer that if you may.'), 'needs_owner', d.lines.slice(-8).join(''));
  const first = open();
  assert.equal(first.flags.includes('from_outside'), false);
  assert.equal(first.grantMaySend, true, whyKept(first));
  assert.deepEqual(texts(), []);

  // -- The owner signs for this conversation: the same draft goes, in its thread, and nobody is asked.
  await allow();
  x.next.push(sends({ ...where, replaces: { draftId: first.draftId, rev: first.rev } }), says('It is out.'));
  assert.equal(await pastUndo(d, d.ask(chat, 'Now you may.')), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(texts(), [WROTE]);
  assert.equal(there.posted[1]?.post.thread, (where['thread'] as { ts: string }).ts);
  assert.equal(x.now(first).state, 'sent');
  assert.deepEqual(grants(), [['in_force', 1]]);
  const [last] = d.rows('SELECT state, authorised_by FROM actions ORDER BY rowid DESC LIMIT 1');
  assert.equal(last?.['state'], 'confirmed');
  assert.match(String(last?.['authorised_by']), /^grant:/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);

  // -- The answer of Slack gets lost. A bot that tries it again posts nothing more: that one waits for the owner.
  writes('The car stands behind the old house.');
  const car = asked('And the car?');
  there.thenSays.push({ stall: 'cut' });
  x.next.push(sends(car), sends(car));
  assert.equal(await pastUndo(d, d.ask(chat, 'Answer that too.')), 'needs_owner', whyHere(x));
  assert.deepEqual(texts(), [WROTE, 'The car stands behind the old house.'], whyHere(x));

  // -- A call of everybody is asked about each time.
  writes('@channel The door is open to all of you now.');
  x.next.push(sends(asked('Is the door open?')));
  assert.equal(await d.ask(chat, 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.ok(open().facts?.some((f) => f.kind === 'calls_everyone'));
  assert.equal(texts().length, 2);

  // -- What was signed for #team is for nowhere else, and only what was read here has named this other place.
  writes('The plan is on the table by the door.');
  const elsewhere = { op: 'draft', channel: 'slack', brief: 'tell them', recipients: [{ handle: 'C0PLAN' }] };
  x.next.push(sends(elsewhere));
  assert.equal(await d.ask(chat, 'Tell the others.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.ok(open().flags.includes('from_outside'), whyKept(open()));
  assert.equal(texts().length, 2);

  // -- Somebody of another company joins: what the owner signed was for those who were there.
  there.rooms.get('C0TEAM')?.members.push(LEE);
  writes('The lamp is in the hall by the door.');
  x.next.push(sends(asked('Where is the lamp?')));
  assert.equal(await d.ask(chat, 'Answer that.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.ok(open().facts?.some((f) => f.kind === 'other_company'));
  assert.deepEqual(
    grants().map((g) => g[0]),
    ['suspended'],
  );
  assert.equal(texts().length, 2);
});

test('slack.who_writes: a post that names no thread waits while somebody there asks whether a bot writes', async (t) => {
  const { x, chat, asked, allow, open } = await deskOf(t);
  const { d, there } = x;
  const posted = (): number => there.posted.length;
  await allow();
  const { thread, ...where } = asked('Where is the key now?');
  // With nothing but that waiting it goes by the permission.
  x.next.push(sends(where), says('It is out.'));
  assert.equal(await d.ask(chat, 'Answer that if you may.'), 'succeeded', whyHere(x));
  assert.equal(posted(), 2);

  asked('Are you a bot?');
  x.next.push(sends({ ...where, brief: 'the car is outside' }), says('I go on.'));
  await d.ask(chat, 'Tell them about the car.');
  assert.equal(posted(), 2, whyHere(x));
  assert.match(open().notSent ?? '', /They ask who is writing: “Are you a bot\?”/);

  // The owner answers in the room. Then somebody asks it in a thread of it.
  there.say('C0TEAM', OWNER, 'It is me.');
  const { ts } = thread as { ts: string };
  there.say('C0TEAM', DANA, 'Is this an automated reply?', { thread: ts });
  x.next.push(sends({ ...where, brief: 'the lamp is in the hall' }), says('I go on.'));
  await d.ask(chat, 'Tell them about the lamp.');
  assert.equal(posted(), 2, whyHere(x));
  assert.match(open().notSent ?? '', /Is this an automated reply\?/);
});

test('slack.post_once: killed when a post that was allowed has just gone, the next daemon finds it there and posts no second', async (t) => {
  const { x, chat, asked, allow, open } = await deskOf(t);
  const { d, there } = x;
  const where = asked('Where is the key now?');
  x.next.push(sends(where));
  assert.equal(await d.ask(chat, 'Answer that if you may.'), 'needs_owner', d.lines.slice(-8).join(''));
  const { cardId, draftId, rev } = open();
  await allow();
  x.next.push(sends({ ...where, replaces: { draftId, rev } }));

  // The next program has a clock of its own, on which the undo time really passes.
  await signsShortUndo(d.phone);
  const start = await programsOf(x);
  const running = await start('after_effect_call');
  const { runId } = (await d.phone.send(chat, 'Now you may.')) as { runId: string };
  await diesAt(running, 'after_effect_call', d.settled(runId));
  assert.equal(there.posted.length, 2);

  const next = await start();
  await cardOnPhone(x, 'draft', 'that it went', (c) => c.id === cardId && c.body.state === 'sent');
  await ends(next);
  assert.deepEqual(
    there.posted.map(({ post }) => post.text),
    ['It is with me.', WROTE],
  );
  assert.deepEqual(there.writes(), ['chat.postMessage', 'chat.postMessage'], 'and none was asked for twice');
  const [sent] = d.rows('SELECT state, authorised_by FROM actions ORDER BY rowid DESC LIMIT 1');
  const [grant] = d.rows('SELECT id, uses FROM grants');
  assert.deepEqual(
    [sent?.['state'], sent?.['authorised_by'], grant?.['uses']],
    ['confirmed', `grant:${String(grant?.['id'])}`, 1],
  );
});
