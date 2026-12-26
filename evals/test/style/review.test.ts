import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Seen } from '../../../daemon/test/support/scripted-provider/script.ts';
import { tempRoot } from '../../../daemon/test/support/temp-store.ts';
import {
  type Desk,
  KINDS,
  REQUESTS,
  type Request,
  type Shown,
  openDesk,
  resultOf,
} from '../../style/desk.ts';
import { pageOf, servePage } from '../../style/page.ts';

const folderOf = (t: TestContext): string => dirname(tempRoot(t));
const only = (...ids: string[]): Request[] => REQUESTS.filter((q) => ids.includes(q.id));
const one = (desk: Desk, id: string): Shown => {
  const s = desk.shown().find((x) => x.id === id);
  assert.ok(s !== undefined);
  return s;
};
const asked = (desk: Desk): string[] =>
  desk.daemon.script.seen
    .map((s: Seen) => s.blocks.map((b) => b.text ?? '').join('\n'))
    .filter((text) => /^BRIEF /m.test(text));

test('review.requests: thirty that differ in people, channel, language and length', () => {
  assert.equal(REQUESTS.length, 30);
  assert.equal(new Set(REQUESTS.map((q) => q.id)).size, 30);
  for (const kind of Object.keys(KINDS))
    assert.equal(REQUESTS.filter((q) => q.kind === kind).length, 5, kind);
  assert.deepEqual([...new Set(REQUESTS.map((q) => q.via))].sort(), ['mail', 'slack', 'text']);
  const words = REQUESTS.map((q) => q.says.split(/\s+/).length);
  assert.ok(Math.min(...words) <= 10 && Math.max(...words) >= 100);
  const inOther = REQUESTS.filter((q) => /write it in (?:German|French|Spanish)/.test(q.brief));
  assert.ok(inOther.length >= 5);
  assert.ok(REQUESTS.filter((q) => q.thread !== undefined).length >= 5);
  assert.equal(new Set(REQUESTS.map((q) => q.brief)).size, 30);
});

test('review.all: the daemon that ships writes all thirty, each in the voice of that person, and says which are rough', async (t) => {
  // For one the connection breaks before its better text, and that comes all the same. For another it breaks twice.
  const desk = await openDesk(t, { folder: folderOf(t), breaks: { bakery: 1, plumber: 2 } });
  const shown = desk.shown();
  assert.deepEqual(
    shown.flatMap((s) => (s.text === null ? [s.id] : [])),
    [],
    desk.daemon.lines.slice(-8).join(''),
  );
  assert.equal(shown.length, 30);
  assert.deepEqual(
    shown
      .filter((s) => s.rough !== null)
      .map((s) => s.id)
      .sort(),
    ['plumber', ...REQUESTS.filter((q) => q.fails === true).map((q) => q.id)].sort(),
  );
  const VOICES = {
    ...{ investor: 'work-investor', colleague: 'work-team', cold_outreach: 'work-partner' },
    ...{ friend: 'personal-friend', family: 'personal-family', logistics: 'personal-logistics' },
  };
  const voices = desk.daemon.rows('SELECT c.body FROM drafts d JOIN cards c ON c.id = d.card_id');
  const byName = new Map(
    voices.map((r) => {
      const card = JSON.parse(String(r['body'])) as { voice: string; recipients: { handle: string }[] };
      return [card.recipients[0]?.handle, card.voice];
    }),
  );
  for (const q of REQUESTS) assert.equal(byName.get(q.to.handle), VOICES[q.kind], q.id);
  // No two of a kind follow each other all the way, and no text sounds like a machine.
  assert.ok(new Set(shown.slice(0, 6).map((s) => s.kind)).size >= 3);
  const text = shown.map((s) => s.text).join('\n');
  assert.doesNotMatch(text, /finds you well|reach(?:ing)? out|touch base|circle back|worth noting|\u2014/i);
});

test('review.marks: what the owner marks is a correction, and the next round has learned from it', async (t) => {
  const folder = folderOf(t);
  const requests = only('late', 'climbing', 'exam', 'churn');
  const first = await openDesk(t, { folder, requests });
  const events = (d: Desk) =>
    d.daemon.rows(
      'SELECT kind, voice, final_blob IS NOT NULL AS has_final, diff FROM style_events ORDER BY id',
    );
  assert.deepEqual(events(first), []);

  await first.mark('late', { mark: 'not_me', text: '20 min late sorry, order without me', why: 'too long' });
  await first.mark('climbing', { mark: 'wrong', why: 'I have no rope' });
  await first.mark('exam', { mark: 'not_me', text: one(first, 'exam').text ?? '' });
  await first.mark('churn', { mark: 'not_me', text: 'Something else.' });
  await first.mark('churn', { mark: 'good', text: 'Something else.' });
  const said = events(first).map((e) => [e['kind'], e['voice'], e['has_final'], String(e['diff'])]);
  assert.deepEqual(
    said.map(([kind, voice, has]) => [kind, voice, has]).sort(),
    [
      ['accepted', 'work-investor', 0],
      [one(first, 'late').mine === null ? '' : said.find((s) => s[2] === 1)?.[0], 'personal-friend', 1],
      ['rewritten', 'personal-friend', 0],
      ['rewritten', 'personal-friend', 0],
    ].sort(),
  );
  assert.ok(
    !said.some((s) => String(s[3]).includes('rope')),
    'what is wrong in a message is no lesson in style',
  );
  assert.equal(one(first, 'late').mine, '20 min late sorry, order without me');
  assert.deepEqual([one(first, 'churn').mark, one(first, 'churn').mine], ['good', null]);
  assert.match(resultOf(first.shown()).at(-1) ?? '', /^All 4 are marked: not yet$/);
  await first.daemon.stop();

  const next = await openDesk(t, { folder, requests });
  assert.equal(next.round, 2);
  const friend = asked(next).filter((text) => /^BRIEF twenty minutes late/m.test(text));
  assert.match(friend[0] ?? '', /<corrected>[\s\S]*20 min late sorry, order without me/);
  assert.match(friend[0] ?? '', /Of a draft the owner said: "It does not sound like me: too long"/);
  // What was said about a message stays with the people that it was for, and an answer to a stranger's text with nobody.
  assert.doesNotMatch(asked(next).join('\n'), /no rope/);
  // Nothing of it goes where it does not belong.
  const investor = asked(next).filter((text) => /^BRIEF churn/m.test(text));
  assert.ok(investor.length > 0);
  assert.doesNotMatch(investor.join('\n'), /<corrected>|rope|20 min/);
});

test('review.goes_on: a review that is not finished goes on where it was, and pays for nothing twice', async (t) => {
  const folder = folderOf(t);
  const requests = only('late', 'room');
  const first = await openDesk(t, { folder, requests });
  await first.mark('late', { mark: 'not_me', text: 'late, order without me', why: 'shorter' });
  const before = first.shown();
  await first.daemon.stop();
  const again = await openDesk(t, { folder, requests });
  assert.deepEqual([again.round, again.shown()], [1, before]);
  assert.equal(again.daemon.script.seen.length, 0);
  assert.doesNotMatch(readFileSync(join(folder, 'review.json'), 'utf8'), /order without/);
});

test('review.writer: another model writes when one is given, and the script never writes in its place', async (t) => {
  const folder = folderOf(t);
  const requests = only('late');
  const writer = { slug: 'other', wire: 'openai' as const, model: 'strong', key: 'k', capMicro: 1_000_000 };
  const desk = await openDesk(t, { folder, requests, writer });
  assert.equal(desk.model, 'strong');
  // The writer of this test is the script behind another address, which refuses to write for the owner to read.
  assert.equal(one(desk, 'late').text, null);
  const used = desk.daemon.script.seen.filter((s) => s.model === 'strong');
  assert.ok(used.length > 0);
  await desk.daemon.stop();
  await assert.rejects(
    openDesk(t, { folder, requests, writer: { ...writer, model: 'weak' } }),
    /its own folder/,
  );
});

test('review.page: one page that saves by itself, for this computer alone', async (t) => {
  const marks: unknown[] = [];
  const shown: Shown[] = [
    {
      ...{ id: 'late', kind: 'friend', to: '<b>Nora</b>', via: 'text', ask: 'Text "her" & go', theirs: null },
      ...{
        subject: null,
        text: 'late </div><script>alert(1)</script>',
        mine: null,
        rough: null,
        mark: null,
        why: '"',
      },
    },
    {
      ...{ id: 'gone', kind: 'friend', to: 'Ben', via: 'mail', ask: 'x', theirs: 'when?', subject: null },
      ...{ text: null, mine: null, rough: null, mark: null, why: '' },
    },
  ];
  const desk = {
    model: null,
    shown: () => shown,
    mark: (id: string, m: object) => {
      if (id !== 'late') return Promise.reject(new Error('there is no such draft'));
      marks.push({ id, ...m });
      return Promise.resolve();
    },
  };
  const page = await servePage(desk, resultOf);
  t.after(() => page.close());
  const { origin, port, pathname } = new URL(page.url);
  const got = await fetch(page.url);
  const html = await got.text();
  assert.equal(got.status, 200);
  assert.doesNotMatch(html, /<b>Nora|<script>alert|https?:/);
  assert.match(html, /No text came for this one/);
  const policy = got.headers.get('content-security-policy') ?? '';
  assert.match(policy, /^default-src 'none'; style-src 'nonce-[^']+'; script-src 'nonce-/);
  assert.equal(pageOf(shown, [], { nonce: 'n', isScripted: true }).match(/<button/g)?.length, 3);

  const post = (o: { body?: object; headers?: Record<string, string>; path?: string } = {}) =>
    fetch(`${origin}${o.path ?? `${pathname}mark`}`, {
      ...{ method: 'POST', headers: { 'content-type': 'application/json', origin, ...o.headers } },
      body: JSON.stringify(o.body ?? { id: 'late', mark: 'not_me', text: 'late', why: 'short' }),
    });
  const saved = await post();
  assert.equal(saved.status, 200);
  assert.deepEqual(marks, [{ id: 'late', mark: 'not_me', text: 'late', why: 'short' }]);
  assert.deepEqual(
    [
      (await post({ headers: { origin: 'http://evil.example' } })).status,
      (await post({ headers: { 'content-type': 'text/plain' } })).status,
      (await post({ path: '/guess/mark' })).status,
      (await post({ body: { id: 'late', mark: 'great' } })).status,
      (await post({ body: { id: 'late', mark: 'good', text: 'x'.repeat(70_000) } })).status,
      (await post({ body: { id: 'gone', mark: 'good' } })).status,
      (await fetch(`${origin}/`)).status,
      (await fetch(`http://localhost:${port}${pathname}`).catch(() => ({ status: 404 }))).status,
    ],
    [403, 403, 404, 400, 400, 500, 404, 404],
  );
  assert.equal(marks.length, 1);
});
