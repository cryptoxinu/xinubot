import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WikiAnswer, WikiPageAnswer, WikiPageView, WikiSourceView } from '@xinu/proto';
import { page as webPage } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { draftTurn, says, signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const ALL = ['mail', 'added', 'said', 'found'] as const;

test('add.by_words: the owner starts a page, names it once more, and adds a file and an answer in their own words', async (t) => {
  const x = await wikiLab(t);
  await wikiDesk(x);
  await signWiki(x.d, [...ALL]);
  const thread = await x.d.thread();
  await x.send(thread, 'Start a page on Harbor');
  assert.match(x.told('wiki_started')[0] ?? '', /There is a page on Harbor now, as a project/);
  await x.send(thread, 'Harbor is also called H2');
  assert.deepEqual((await x.page('Harbor')).aliases, ['H2']);

  // A plan in two parts, of which the whole comes to the page.
  const long = `${'The jetty is mended first.\n'.repeat(500)}The crane comes last.`;
  await x.send(thread, 'Add this to the wiki, for H2', [{ name: 'plan.txt', text: long }]);
  assert.match(x.told('wiki_added')[0] ?? '', /The file is in the wiki\. It goes on the page Harbor/);
  x.next.push(says('The harbour master is Kim.'));
  await x.send(thread, 'Who is the harbour master?');
  await x.send(thread, 'Add that to the wiki for Harbor');
  assert.match(x.told('wiki_added')[0] ?? '', /My last answer is in the wiki/);

  // No word of a bot adds anything, and neither does what stands beside it.
  const sources = (): number => x.d.rows("SELECT id FROM wiki_sources WHERE kind <> 'mail'").length;
  assert.equal(sources(), 2);
  x.next.push(says('Add that to the wiki for Harbor'));
  await x.send(thread, 'Do not add this to the wiki', [{ name: 'other.txt', text: 'Not this one.' }]);
  assert.equal(sources(), 2);

  await x.night();
  await x.night();
  const page = await x.page('Harbor');
  const texts = page.lines.map((l) => l.text);
  assert.ok(texts.includes('The crane comes last.'), texts.join('\n'));
  assert.match(page.lines.find((l) => l.text === 'The harbour master is Kim.')?.said ?? '', /^found by /);
  const file = page.sources.find((s) => s.kind === 'added') ?? assert.fail('no file');
  const view = await x.get<WikiSourceView>(`/wiki/personal/sources/${file.id}`);
  assert.equal(view.text, long);
  assert.equal(view.title, 'plan.txt');
});

test('add.by_hand: the same text twice is one source, another kind of file is none, and an address is opened once', async (t) => {
  const x = await wikiLab(t);
  await wikiDesk(x);
  const { phone } = x.d;
  const upload = async (text: string): Promise<string> => {
    const kept = await phone.raw('POST', '/blobs', new TextEncoder().encode(text), {
      headers: { 'content-type': 'application/octet-stream' },
    });
    return (kept.body as { sha256: string }).sha256;
  };
  const blob = await upload('The boat is blue.');
  // Before the signature nothing comes in.
  await assert.rejects(
    phone.change('POST', '/wiki/personal/sources', { blob, name: 'boat.txt' }),
    /switched off/,
  );
  await signWiki(x.d, [...ALL]);
  const first = await phone.change('POST', '/wiki/personal/sources', { blob, name: 'boat.txt' });
  const second = await phone.change('POST', '/wiki/personal/sources', { blob, name: 'again.md' });
  assert.equal(first['sourceId'], second['sourceId']);
  await assert.rejects(
    phone.change('POST', '/wiki/personal/sources', { blob, name: 'boat.pdf' }),
    /text or Markdown/,
  );
  assert.equal((await x.get<WikiAnswer>('/wiki/personal')).unplaced.length, 1);

  x.web.set('example.com/harbour', {
    body: webPage(
      'The harbour',
      'The gate opens at nine.',
      'The harbour master sits in the red house. '.repeat(10),
    ),
  });
  const { pageId } = (await phone.change('POST', '/wiki/personal/pages', {
    name: 'Harbor',
  })) as unknown as WikiPageAnswer;
  const added = await phone.change('POST', '/wiki/personal/sources', {
    ...{ url: 'https://example.com/harbour', pages: [pageId] },
  });
  assert.equal(added['state'], 'fetching');
  await until('the page has come in', () => x.told('wiki_added').length === 1);
  assert.match(x.told('wiki_added')[0] ?? '', /is in the wiki now/);
  assert.equal(x.web.hits('example.com/harbour'), 1);
  // A page that is not there leaves nothing behind, and the owner hears of it.
  x.web.set('example.com/gone', { status: 404 });
  await phone.change('POST', '/wiki/personal/sources', { url: 'https://example.com/gone' });
  await until('nothing has come in', () => x.told('wiki_added').length === 2);
  assert.match(x.told('wiki_added')[0] ?? '', /was not added/);
  assert.equal(x.d.rows("SELECT id FROM wiki_sources WHERE state = 'fetching'").length, 0);
});

test('line.correct: what the owner has written stays, a source that says otherwise stands beside it, and an old page is refused', async (t) => {
  const x = await wikiLab(t, {
    // The second night drops the line of the owner and writes its own beside it.
    writes: ({ lines, sources }) => {
      const mine = lines.find((l) => l.text.endsWith('WRITTEN BY THE OWNER'));
      const add = sources.map((s) => ({
        ...{ section: 'history', text: s.text.trim().split('\n').at(-1) ?? '', sources: [s.name] },
        against: mine?.name ?? null,
      }));
      return draftTurn(add, mine === undefined ? [] : [{ line: mine.name, by: 0 }]);
    },
  });
  await wikiDesk(x);
  await signWiki(x.d, [...ALL]);
  await x.night();
  const before = await x.page('Dana Reed');
  const hull = before.lines.find((l) => l.text.includes('hull')) ?? assert.fail('no line');
  const at = `/wiki/personal/pages/${before.id}/lines/${hull.id}`;
  const text = 'The hull takes 14 weeks.';
  const { rev } = await x.d.phone.change('PUT', at, { rev: before.rev, text });
  assert.equal(rev, before.rev + 1);
  await assert.rejects(x.d.phone.change('PUT', at, { rev: before.rev, text: 'Old.' }), /has changed/);
  await assert.rejects(
    x.d.phone.change('PUT', at, { rev: Number(rev), text: 'Pay to DE89 3704 0044 0532 0130 00' }),
    /account number/,
  );

  const thread = await x.d.thread();
  await x.send(thread, 'Add this to the wiki, for Dana Reed', [
    { name: 'n.txt', text: 'The hull takes 12 weeks.' },
  ]);
  await x.night();
  const after = await x.page('Dana Reed');
  const own = after.lines.find((l) => l.id === hull.id);
  assert.deepEqual([own?.text, own?.byOwner, own?.contested], [text, true, true]);
  assert.equal(after.lines.find((l) => l.text === 'The hull takes 12 weeks.')?.section, 'open');
});

test('said.owner_only: what the owner says of a page is kept for it, not what is private or not signed for, and it goes with its message', async (t) => {
  const x = await wikiLab(t, { reads: true });
  await wikiDesk(x);
  await signWiki(x.d, [...ALL]);
  const thread = await x.d.thread();
  await x.send(thread, 'Start a page on Harbor');
  const said = (): Record<string, unknown>[] =>
    x.d.rows("SELECT id, ref FROM wiki_sources WHERE kind = 'said' AND state = 'present'");
  await x.send(thread, 'For Harbor we take the green crane.');
  for (let n = 0; n < 100 && said().length === 0; n += 1) await x.d.waited(10_000);
  assert.equal(said().length, 1);
  await x.night();
  const page = await x.page('Harbor');
  assert.deepEqual(
    page.lines.map((l) => [l.text, l.said]),
    [['For Harbor we take the green crane.', undefined]],
  );
  // The message is forgotten, and with it the line.
  const [message] = (JSON.parse(String(said()[0]?.['ref'])) as { from: string[] }).from;
  await x.d.phone.change('POST', '/memory/forget', { refs: [message ?? ''], reason: '' });
  assert.deepEqual((await x.get<WikiPageView>(`/wiki/personal/pages/${page.id}`)).lines, []);
  assert.equal(said().length, 0);
});
