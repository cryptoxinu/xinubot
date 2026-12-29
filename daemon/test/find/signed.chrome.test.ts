import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FilesCard } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { type Bot, errandDay, says } from '../errands/support/day.ts';
import { SITE } from '../errands/support/forms.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { connectSheets, sheetsWorld } from '../support/sheets-daemon.ts';

test(
  'daemon.find.signed: a run without the owner has a file that they once chose only when the sheet that they sign names it',
  { skip: noChrome },
  async (t) => {
    let pickId = '';
    const heard = (n: number): string => textOf(d.script.seen.at(n)).replaceAll('\\', '');
    const late = (make: () => Turn): Turn => ({
      get events() {
        return make().events;
      },
    });
    const look = calls('files', { op: 'list', path: 'in' });
    const turns = (bot: Bot): Turn[] => [
      calls('find_file', { op: 'search', query: { words: ['harbour', 'deck'] }, for: { kind: 'work' } }),
      late(() => {
        pickId = /"pickId":"([^"]+)"/.exec(heard(-1))?.[1] ?? '';
        return calls('find_file', { op: 'hand_over', pickId });
      }),
      says('I have it.'),
      // The same talk goes on, and nobody is there.
      late(() => {
        d.store.tx((tx) =>
          tx.prepare("UPDATE runs SET attended = 0 WHERE state = 'running' AND parent_id IS NULL").run(),
        );
        return look;
      }),
      late(() => calls('files', { op: 'read', path: blob() })),
      bot.open(`${SITE}/deck`),
      bot.ask(),
      look,
      says('That is all.'),
    ];
    const d = await errandDay(t, turns, undefined, mayConnect);
    const blob = (): string =>
      String(
        d.rows("SELECT picked ->> 'blob' AS blob FROM find_picks WHERE used_at IS NOT NULL")[0]?.['blob'],
      );
    const world = sheetsWorld(d.web);
    const body = Buffer.from('%PDF-1.4 an invented deck');
    world.drive.add({ id: 'deck', name: 'Harbour deck.pdf', body });
    await connectSheets(d, world);

    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'Get the harbour deck.'), 'needs_owner', d.story());
    const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'files'");
    const { candidates } = JSON.parse(String(row?.['body'])) as FilesCard;
    await d.phone.answer(String(row?.['id']), { action: 'pick', candidate: candidates[0]?.id ?? '' });
    assert.equal(await d.ends(d.run()), 'succeeded', d.story());

    assert.equal(await d.ask(thread, `Hand the deck in at ${SITE}/deck tonight`), 'needs_owner', d.story());
    const run = d.run();
    const [listed, read] = d.script.seen.slice(-3, -1).map((s) => textOf(s).replaceAll('\\', ''));
    const news = (all = '', before = ''): string => all.slice(before.length);
    assert.doesNotMatch(
      news(listed, heard(-4)),
      /Harbour deck-[0-9a-f]{6}\.pdf/,
      'a stored choice was enough',
    );
    assert.match(news(read, listed), /not_found: there is no such file in this conversation/);

    await d.fills({ 'Full name': { text: 'Robin Lark' }, Deck: { file: blob() } }, true);
    assert.match(
      JSON.stringify(d.card().record?.lines),
      /"name":"Harbour deck\.pdf"/,
      'the sheet names no file',
    );
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.equal(d.rows('SELECT attended FROM runs WHERE id = ?', run)[0]?.['attended'], 0);
    assert.match(news(heard(-1), heard(-2)), /Harbour deck-[0-9a-f]{6}\.pdf/, d.story());
  },
);
