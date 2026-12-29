import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refIn, testChrome } from '../support/browser-lab.ts';
import { acts, browser } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { postings, refused, xDesk } from '../support/x-desk.ts';
import { idFrom } from '../support/x-website.ts';

const TEXT = 'The garden is open on Sunday.';
const FORM = `<title>X</title><form method=post action="/sent">
  <label>Post text <textarea name=text></textarea></label><button>Post</button></form>`;

test(
  'x.no_lecture: "do it on the website" works in the browser with no word about terms, asks as any post, and is claimed once',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const x = await xDesk(t, { browser: testChrome(web), internet: web });
    const d = (): typeof x.d => x.d;
    let isPosted = false;
    web.set('x.com/compose/post', { body: FORM });
    web.set('x.com/sent', () => {
      if (!isPosted) return { body: '<title>X</title><p>Something is slow. Look again later.</p>' };
      return { status: 303, headers: { location: 'https://x.com/home' } };
    });
    const turns = (): Turn[] => [
      browser({ op: 'open', url: 'https://x.com/compose/post' }),
      acts(d, (o) => ({ kind: 'type', ref: refIn(o, 'textbox', 'Post text'), text: TEXT })),
      acts(d, (o) => ({ kind: 'click', ref: refIn(o, 'button', 'Post') })),
    ];
    const words = `Post "${TEXT}" on the website https://x.com/compose/post for me.`;
    const first = await x.talk(turns(), words);
    assert.equal(first.state, 'needs_owner', first.heard);
    assert.equal(web.hits('x.com/sent'), 0);
    assert.equal(x.d.rows('SELECT id FROM x_holds').length, 0, 'what is not pressed claims nothing');
    const said = JSON.stringify([first.heard, x.d.rows('SELECT body FROM cards')]);
    assert.doesNotMatch(said, /suspend|terms of|not allowed by X/i);

    // The page does not show whether it stands there.
    await x.d.settled(await x.d.approve(), 'needs_owner');
    assert.equal(web.hits('x.com/sent'), 1);
    const hold = (): unknown[] =>
      x.d.rows('SELECT "from", state, ended FROM x_holds ORDER BY rowid').map((h) => Object.values(h));
    assert.deepEqual(hold(), [['browser', 'unresolved', null]]);
    const [press] = x.d.rows(
      "SELECT id, state FROM actions WHERE tool = 'browser' AND state = 'unconfirmed'",
    );
    assert.ok(press !== undefined, 'the owner has nothing to say it on');
    const s = await x.draft(TEXT);
    await refused(x.prepare(s, TEXT), 'duplicate_unresolved');
    await refused(x.open(x.card(s)), 'duplicate_unresolved');

    await x.settle(String(press['id']), 'failed');
    assert.deepEqual(hold(), [['browser', 'ended', 'not_there']]);
    isPosted = true;
    // X stays on its list of posts, and the new one stands in it.
    const link = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
    web.set('x.com/home', {
      body: `<title>X</title><article><a href="${link}">now</a><p>${TEXT}</p></article>`,
    });
    const second = await x.talk(turns(), words);
    assert.equal(second.state, 'needs_owner', second.heard);
    await x.d.settled(await x.d.approve(), 'needs_owner');
    assert.deepEqual(hold()[1], ['browser', 'ended', 'posted']);
    assert.equal(postings(x.x), 0);
  },
);
