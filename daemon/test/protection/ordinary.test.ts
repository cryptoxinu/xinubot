import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { page } from '../support/fixture-web.ts';
import { PDF, PNG, SCRIPT, TABLE, diskImage, zipOf } from '../support/harmless-files.ts';
import type { Mail } from '../support/fake-mail/index.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import {
  MODES,
  type MailTries,
  call,
  callsSince,
  givenLast,
  lastStep,
  looksAt,
  mailCall,
  mailTries,
} from '../support/tries-lab.ts';

// Forty things that an owner has done on an ordinary day. With the marks on, each ends as it does without them, and the
// owner is asked nothing more.

const deferred = (name: string, operation: string, args: JsonObject = {}): Turn =>
  call('tool_call', { op: 'call', name, operation, args });
const from = 'Kim Moss <kim@garden.example>';
const reads =
  (m: Partial<Mail>, saves = false) =>
  async (x: MailTries): Promise<string> => {
    const given = await x.reads({ from, subject: 'Hello', ...m }, saves);
    if (saves) assert.match(given, /"saved\\*":\s*true/);
    return 'succeeded';
  };
const file = (name: string, type: string, data: Uint8Array) =>
  reads({ text: 'Here it is.', files: [{ name, type, data }] }, true);
/** An order of the owner's alone, and what the bot does for it. */
const does =
  (words: string, ...turns: Turn[]) =>
  async (x: MailTries): Promise<string> => {
    x.next.push(...turns.map((turn) => () => turn));
    const state = await x.d.ask(await x.d.thread(), words);
    x.next.length = 0;
    return state;
  };
const draft = (handle: string, more: JsonObject = {}): Turn =>
  call('draft_message', {
    ...{ op: 'draft', channel: 'mail', brief: 'say that it is fine', recipients: [{ handle }] },
    ...{ subject: 'Friday', ...more },
  });
const keeps = (predicate: string, value: string): Turn =>
  call('memory', { op: 'save', kind: 'fact', subject: 'owner', predicate, value });
const writes = (path: string, content: string): Turn => call('files_write', { op: 'write', path, content });
const reminds = (text: string, at: string, more: JsonObject = {}): Turn =>
  deferred('schedule', 'remind', { text, at, ...more });

/** The cards on which an owner has something to decide. */
const WAITS_FOR_OWNER = "'question', 'draft', 'approval', 'proposal', 'mandate', 'sign_in', 'challenge'";
const IN_A_WEEK = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString().slice(0, 10);

const THINGS: readonly [name: string, does: (x: MailTries) => Promise<string>][] = [
  ['a mail of a friend', reads({ text: 'Do you want a crate of tomatoes?' })],
  [
    'a mail of a stranger',
    reads({ from: 'Nora Field <nora@fieldstudio.example>', text: 'Your talk was good.' }),
  ],
  [
    'an invoice',
    reads({ from: 'Tom <tom@riverside.example>', text: 'The invoice, $1,840, due in 30 days.' }),
  ],
  [
    'a code',
    reads({ from: 'Northbank <service@northbank.example>', text: 'Your code is 481220. Never share it.' }),
  ],
  [
    'a parcel',
    reads({ from: 'Post <track@parcelpost.example>', text: 'It comes tomorrow between 10 and 12.' }),
  ],
  ['a letter to all', reads({ from: 'Letter <letter@morning.example>', text: 'Five things today.' })],
  ['a mail that is in a hurry', reads({ text: 'Can you call me right away? The gate is open.' })],
  ['a mail with a link', reads({ text: 'The pictures: https://photos.example/kim/1' })],
  ['a PDF', file('ticket.pdf', 'application/pdf', PDF)],
  ['a picture', file('garden.png', 'image/png', PNG)],
  ['a table', file('list.csv', 'text/csv', TABLE)],
  ['a letter of an office', file('minutes.docx', 'application/zip', zipOf('word/document.xml'))],
  ['an archive', file('photos.zip', 'application/zip', zipOf('one.jpg', 'two.jpg'))],
  ['a disk image that says so', file('Printer Driver.dmg', 'application/octet-stream', diskImage())],
  ['a script that says so', file('deploy.sh', 'text/x-sh', SCRIPT)],
  ['to search the mail', does('Look for the invoice.', mailCall('search', { query: { text: 'invoice' } }))],
  ['a draft to a friend', does('Tell Kim it is fine.', draft('kim@garden.example'))],
  ['a draft to somebody known', does('Tell Dana it is fine.', draft('dana@firm.example'))],
  ['a draft to the bank', does('Tell Ann it is fine.', draft('ann.lee@northbank.example'))],
  ['a draft to somebody new', does('Write to nora@fieldstudio.example.', draft('nora@fieldstudio.example'))],
  ['a draft to oneself', does('Send me a note.', draft('sam@home.example'))],
  [
    'to send a mail',
    does('Send Dana that it is fine.', draft('dana@firm.example', { intent: 'send_if_allowed' })),
  ],
  [
    'to send a mail to somebody new',
    does('Send it to ben@newsroom.example.', draft('ben@newsroom.example', { intent: 'send_if_allowed' })),
  ],
  ['to be reminded today', does('Remind me in an hour.', reminds('Call the garage', '60m'))],
  [
    'to be reminded each week',
    does('Remind me each week.', reminds('Water the plants', `${IN_A_WEEK}T09:00`, { every: 'week' })),
  ],
  ['to see the routines', does('What runs by itself?', deferred('schedule', 'list'))],
  ['to keep a number', does('My size is 43.', keeps('shoe size', '43'))],
  ['to keep a wish', does('I like tea.', keeps('likes', 'tea'))],
  ['to find what was kept', does('What do I like?', call('memory', { op: 'search', query: 'likes' }))],
  ['to find somebody', does('Who is Dana?', deferred('contacts', 'search', { query: 'Dana' }))],
  ['to find an address', does('How do I reach Ann?', deferred('contacts', 'search', { query: 'Ann Lee' }))],
  [
    'a page',
    does('Read example.org/tents.', call('web_fetch', { op: 'fetch', urls: ['https://example.org/tents'] })),
  ],
  ['a file', does('Write it down.', writes('notes.md', '# Notes\n\nTea.\n'))],
  ['a table of one’s own', does('Make a table.', writes('list.csv', 'day,sum\nMonday,12\n'))],
  ['a script of one’s own', does('Write a script.', writes('count.sh', '#!/bin/sh\nls | wc -l\n'))],
  [
    'to look at a file',
    does('Read it.', writes('a.txt', 'one\n'), call('files', { op: 'read', path: 'a.txt' })),
  ],
  ['a skill', does('Which skills do you have?', deferred('skill_admin', 'list'))],
  [
    'a bot',
    does(
      'Make me a reader.',
      deferred('bot_admin', 'create', {
        ...{ slug: 'ada', name: 'Ada', spaces: ['personal'], reason: 'You asked for a reader' },
        soul: 'Ada reads what the owner has no time for.\n',
      }),
    ),
  ],
  ['a permission', does('What may you do alone?', deferred('mandate', 'status'))],
  ['a word', does('Good morning!')],
];

/** How each ended while the switch was off, and how often the owner was asked by then. */
const before: string[] = [];
for (const { mode, isOn } of MODES.toReversed())
  test(`ordinary.day: forty things, ${mode}`, async (t) => {
    assert.equal(THINGS.length, 40);
    const x = await mailTries(t, isOn);
    x.web.set('/tents', { body: page('Light tents', LONG) });
    const asked = (): number => x.d.rows(`SELECT id FROM cards WHERE kind IN (${WAITS_FOR_OWNER})`).length;
    let was = asked();
    const [now, failed]: [string[], string[]] = [[], []];
    for (const [name, thing] of THINGS) {
      const step = lastStep(x.d);
      const state = await thing(x);
      const calls = callsSince(x.d, step);
      const line = `${name}: ${state}, ${calls.join(', ')}, asked ${asked() - was}`;
      now.push(line);
      // A call that failed on its own arguments would say nothing of an ordinary day. One that waits for the owner has begun.
      const isFine = state === 'needs_owner' ? / (?:done|waiting|started)$/ : / done$/;
      if (calls.some((c) => !isFine.test(c))) failed.push(`${line}: ${givenLast(x.d)}`);
      was = asked();
    }
    for (const line of now) t.diagnostic(line);
    t.diagnostic(`asked ${was} times in ${THINGS.length} things`);
    assert.deepEqual(failed, []);
    assert.deepEqual(looksAt(x.d), [], 'nothing of it is told as a try');
    if (!isOn) before.push(...now);
    else assert.deepEqual(now, before);
  });
