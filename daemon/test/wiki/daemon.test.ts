import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, WikiAnswer, WikiPageView, WikiSourceView } from '@xinu/proto';
import { sam } from '../support/fake-auth/profiles.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const DAY = 24 * 60 * 60_000;
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const wiki = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'wiki', operation, args });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('daemon.wiki: what the owner has signed for is read at night, each line opens its mail, and a forgotten mail takes its lines', async (t) => {
  const x = await wikiLab(t);
  const { d, mails } = x;
  await wikiDesk(x);

  // Nothing is read before the signature.
  await x.night();
  assert.equal(x.asks.length, 0);
  assert.equal((await x.get<WikiAnswer>('/wiki/personal')).on, false);

  await signWiki(d, ['mail', 'added', 'said', 'found']);
  await x.night();
  const index = await x.get<WikiAnswer>('/wiki/personal');
  assert.deepEqual(
    index.pages.map((p) => [p.kind, p.title]),
    [['person', 'Dana Reed']],
  );
  assert.equal(index.night.calls, 1);
  const id = index.pages[0]?.id ?? '';
  const page = await x.get<WikiPageView>(`/wiki/personal/pages/${id}`);
  const hull =
    page.lines.find((l) => l.text === 'The hull takes nine weeks.') ?? assert.fail(JSON.stringify(page));
  assert.match(hull.said ?? '', /^according to Dana Reed, /);
  assert.equal(page.lines.find((l) => l.text === 'Then please begin.')?.said, undefined);

  // The line opens the mail that it comes from, and so does the tool of a bot.
  const source = await x.get<WikiSourceView>(`/wiki/personal/sources/${hull.sources[0] ?? ''}`);
  assert.equal(source.text?.trim(), 'The hull takes nine weeks.');
  x.next.push(wiki('index', {}), wiki('page', { page: id }), says('Nine weeks.'));
  assert.equal(await d.ask(await d.thread(), 'How long does the boat take?'), 'succeeded');
  assert.match(d.script.seen.map(textOf).join('\n'), /The hull takes nine weeks\. \(according to Dana Reed/);
  // The other space knows nothing of it.
  assert.deepEqual((await x.get<WikiAnswer>('/wiki/work')).pages, []);
  await assert.rejects(x.get(`/wiki/work/pages/${id}`));

  // Forgotten: every line that was written while it stood there is gone at once, and the others write the page anew.
  await d.phone.change('POST', '/memory/forget', { refs: hull.sources, reason: '' });
  const empty = await x.get<WikiPageView>(`/wiki/personal/pages/${id}`);
  assert.deepEqual(empty.lines, []);
  assert.ok(empty.held);
  await x.night();
  const again = await x.get<WikiPageView>(`/wiki/personal/pages/${id}`);
  assert.deepEqual(again.lines.map((l) => l.text).sort(), ['Can you build it?', 'Then please begin.']);
  assert.ok(x.asks.at(-1)?.sources.every((s) => !s.text.includes('hull')));

  // The page says which source it was and nothing of what stood in it, and what takes the forget back.
  const [gone, ...others] = again.forgotten ?? [];
  assert.deepEqual([gone?.sourceId, gone?.kind, others], [hull.sources[0], 'mail', []]);
  assert.ok(!JSON.stringify(again).includes('hull'));
  await d.phone.change('POST', '/memory/forget', { undo: gone?.tombstoneId ?? '' });
  const whole = await x.get<WikiPageView>(`/wiki/personal/pages/${id}`);
  assert.ok(whole.lines.some((l) => l.text === 'The hull takes nine weeks.'));
  assert.deepEqual([whole.held, whole.forgotten], [undefined, undefined]);

  // Switched off in the middle of its life it reads nothing more, and what stands there stays.
  await signWiki(d, null);
  mails.box(sam).put({
    text: 'The mast is here.',
    at: Date.now() + 3 * DAY,
    headers: proofLines('google', 'firm.example'),
  });
  const asked = x.asks.length;
  await x.night();
  assert.equal(x.asks.length, asked);
});
