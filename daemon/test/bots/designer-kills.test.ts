import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const FIRST = 'I plan your trips. When is the next one?';
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const FILE = 'drafts/trips.xinu-recipe.json';
const DRAFT = {
  schemaVersion: 1,
  profile: { name: 'Trips', soul: 'Trips plans what the owner travels.\n' },
  memory: { core: '', notes: [] },
  ...{ skills: [], automations: [], plugins: [], tools: ['memory'] },
  gettingStarted: 'Ask for the next date.',
};
const blobIn = (text: string): string =>
  [...text.replaceAll('\\"', '"').matchAll(/"blob":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? '';

/** Killed here, the bot was not made yet. An effect is never tried again by itself (rule 15 of the engine): it is asked anew. */
const ASKED_ANEW = ['after_dispatch_commit', 'before_effect_call', 'home_objects', 'home_recorded'];

test('opening-run-once: a kill at any step from the signature on leaves one bot, one chat and one first message', async (t) => {
  for (const point of [
    ...[
      'before_dispatch_commit',
      'after_dispatch_commit',
      'before_effect_call',
      'home_objects',
      'home_recorded',
    ],
    ...['home_files', 'after_effect_call', 'before_receipt_commit', 'after_receipt_commit'],
    ...['before_lease_commit', 'after_lease_commit'],
  ])
    await t.test(point, async (t) => {
      // It is asked anew after each kill, so what it says goes by what it has read and not by how often it was asked.
      const d = await wholeDaemon(t, (seen) => {
        const text = textOf(seen);
        if (seen.head.some((h) => h.body.includes('Trips plans what the owner travels.')))
          return text.includes('"cardId') || text.includes('cardId\\"')
            ? says('')
            : call('send_card', { op: 'text', markdown: FIRST });
        if (text.includes('"status') && text.includes('created')) return says('Trips is there.');
        const blob = blobIn(text);
        if (blob !== '')
          return call('tool_call', {
            ...{ op: 'call', name: 'bot_admin', operation: 'create' },
            args: { slug: 'trips', recipeBlob: blob, reason: 'You asked for it' },
          });
        return text.includes(FILE)
          ? call('send_card', { op: 'file', path: FILE })
          : call('files_write', { op: 'write', path: FILE, content: JSON.stringify(DRAFT) });
      });
      assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
      assert.equal(await d.ask(await d.thread(), 'Make me a bot for trips.'), 'needs_owner');
      await d.phone.sync();
      const sheets = () =>
        d.phone
          .applied()
          .flatMap((e) =>
            e.type === 'card.created' && e.payload.card.kind === 'approval' ? [e.payload.card.body] : [],
          );
      const [sheet] = sheets();
      assert.ok(sheet !== undefined);
      d.phone.drop();
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      await d.approve(sheet).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      d.phone.drop();
      const second = await d.asProcess();
      // The phone may have had no answer to its tap. Once it was taken, a second one is refused.
      await d.approve(sheet).catch(() => undefined);
      const said = (): number =>
        d.phone.applied().filter((e) => e.type === 'card.created' && e.payload.card.kind === 'text').length;
      const end = performance.now() + 60_000;
      let anew = 0;
      while (said() === 0 && performance.now() < end) {
        await d.phone.sync();
        const next = sheets().find((s) => s.actionId !== sheet.actionId);
        if (next === undefined || anew > 0) continue;
        anew++;
        await d.approve(next);
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      const n = (sql: string): number => d.rows(sql).length;
      assert.deepEqual(
        {
          anew,
          commits: n("SELECT n FROM home_paths WHERE path = 'bots/trips/BOT.yaml'"),
          chats: n("SELECT id FROM threads WHERE bot = 'trips'"),
          runs: n("SELECT id FROM runs WHERE bot = 'trips'"),
          messages: n("SELECT id FROM cards WHERE kind = 'text'"),
        },
        { anew: ASKED_ANEW.includes(point) ? 1 : 0, commits: 1, chats: 1, runs: 1, messages: 1 },
        second
          .lines()
          .filter((line) => !line.includes('GET /sync'))
          .slice(-12)
          .join('\n'),
      );
    });
});
