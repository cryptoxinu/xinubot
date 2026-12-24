import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Chrome } from '../../src/browser/chrome/chrome.ts';
import type { BrowserAct } from '../../src/browser/classify.ts';
import { Tab } from '../../src/browser/page/tab.ts';
import { systemClock } from '../../src/clock.ts';
import { type ChromeLab, Ends, chromeLab, noChrome } from '../support/chrome-lab.ts';
import { page, redirect } from '../support/fixture-web.ts';
import { codeIs } from '../support/temp-store.ts';

const HOST = 'shop.example.com';

/** One Chrome for all of these, because a start takes seconds. Each test has a tab of its own. */
describe('a page in Chrome', { skip: noChrome }, () => {
  let x: ChromeLab;
  let chrome: Chrome;
  const planned = new Set<string>();
  const at = (path: string): string => x.web.url(HOST, path);
  async function tab(path: string, body?: string, why?: (u: URL) => string | null): Promise<Tab> {
    if (body !== undefined) x.web.set(path, { body });
    const t = await Tab.on(await chrome.profile.newPage(), {
      ...{ clock: systemClock, isPublic: true, rules: { why: why ?? (() => null) }, siteRule: () => null },
      isPlanned: (_, text) => planned.has(text),
      reopenWay: () => chrome.reopenWay(chrome.profile),
    });
    await t.open(at(path));
    return t;
  }
  const refOf = (t: Tab, role: string, name: string): string => {
    const [one, ...more] = t.locate({ role, name });
    assert.ok(one !== undefined && more.length === 0, `${role} ${name}: ${more.length + 1}`);
    return one.ref;
  };
  /** As the service does it: judged by the snapshot, judged again, done. */
  const act = async (t: Tab, id: string, a: BrowserAct) => {
    const judged = await t.judgedNow(id, a);
    return { class: judged.class, ...(await t.act(id, a)) };
  };
  const ends = new Ends();
  after(() => ends.run());
  before(async () => {
    x = await chromeLab(ends);
    chrome = await x.start();
  });

  test('snapshot.secrets_and_cap', async () => {
    const t = await tab(
      '/secrets',
      `<title>Sign in</title><h1>Welcome</h1><label>Name <input value="Alex Example"></label>
      <label>Password <input type=password value="hunter2-geheim"></label>
      <input aria-label="Shown password" value="hunter3-geheim"><input autocomplete=one-time-code aria-label=Code value=445566>
      <input autocomplete=cc-number aria-label=Card value="4000000000000002"><input type=password aria-label=Empty>
      <a href="/next?a=1">Next page</a>`,
    );
    const s = await t.snapshot();
    assert.ok(!/geheim|445566|40000000/.test(s.outline), s.outline);
    assert.match(s.outline, /textbox "Password" \[filled\]/);
    assert.match(s.outline, /textbox "Empty"/);
    assert.match(s.outline, /textbox "Name" .*: Alex Example/);
    assert.match(s.outline, new RegExp(`link "Next page" \\[ref=e\\d+\\] <https://${HOST}/next\\?a=1>`));
    assert.deepEqual([s.title, s.truncated], ['Sign in', false]);
    assert.equal(await t.text({ snapshotId: s.snapshotId, ref: refOf(t, 'textbox', 'Password') }), 'filled');
    await assert.rejects(
      t.act(s.snapshotId, { kind: 'type', ref: refOf(t, 'textbox', 'Password'), text: 'x' }),
      codeIs('policy_blocked'),
    );

    const long = Array.from({ length: 900 }, (_, i) => `<li><a href="/item/${i}">Item number ${i}</a></li>`);
    const l = await tab(
      '/long',
      `<h1>Many</h1><ul>${long.join('')}</ul><h2>End</h2><div id=d><p>Inside</p></div>`,
    );
    const first = await l.snapshot();
    assert.ok(first.truncated && first.outline.length <= 12_000);
    let text = first.outline;
    for (let next = first.nextOffset; next !== undefined;) {
      const more = await l.snapshot({ offset: next });
      text += `\n${more.outline}`;
      next = more.nextOffset;
    }
    for (let i = 0; i < 900; i++) assert.ok(text.includes(`"Item number ${i}"`), String(i));
    assert.ok(text.includes('heading "End"'));
  });

  test('snapshot.stale, refs.stale_at_once', async () => {
    const t = await tab(
      '/stale',
      `<button onclick="this.textContent='Done'">Go</button><button id=b onclick="document.title='pressed'">Other</button>
      <button onclick="document.getElementById('b').remove()">Remove</button><a href="/stale?2">Again</a>`,
    );
    const one = await t.snapshot();
    const [go, other, remove] = ['Go', 'Other', 'Remove'].map((n) => refOf(t, 'button', n));
    assert.equal((await act(t, one.snapshotId, { kind: 'click', ref: remove ?? '' })).outcome, 'done');
    const from = systemClock.elapsed();
    await assert.rejects(
      act(t, one.snapshotId, { kind: 'click', ref: other ?? '' }),
      codeIs('stale_reference'),
    );
    assert.ok(systemClock.elapsed() - from < 10_000);
    const two = await t.snapshot();
    await assert.rejects(act(t, one.snapshotId, { kind: 'click', ref: go ?? '' }), codeIs('stale_reference'));
    await assert.rejects(act(t, two.snapshotId, { kind: 'click', ref: 'e999' }), codeIs('stale_reference'));
    // The label changes behind the back of whoever holds the snapshot.
    await t.page.evaluate(`document.querySelector('button').textContent = 'Buy'`);
    await assert.rejects(act(t, two.snapshotId, { kind: 'click', ref: go ?? '' }), codeIs('stale_reference'));
    await t.open(at('/stale?3'));
    await assert.rejects(t.act(two.snapshotId, { kind: 'click', ref: go ?? '' }), codeIs('stale_reference'));
    assert.equal(await t.title(), '');
  });

  test('act: types, chooses, presses, scrolls and says what came of it', async () => {
    x.web.set('/found', { body: page('Found', 'Two flats') });
    const t = await tab(
      '/form',
      `<form role=search action="/found"><input aria-label=Where oninput="document.title=this.value">
      <select aria-label=Rooms><option>1<option>2</select><button>Search</button></form>
      <textarea aria-label=Note onkeydown="if(event.key==='Enter')document.title='sent'"></textarea>
      <button onclick="alert('Careful')">Ask</button><button type=button>Nothing</button><div style="height:4000px"></div>`,
    );
    const { snapshotId: id } = await t.snapshot();
    const where = refOf(t, 'textbox', 'Where');
    const typed = await act(t, id, { kind: 'type', ref: where, text: 'Zurich', replace: true });
    assert.deepEqual([typed.class, typed.outcome, await t.title()], ['read', 'done', 'Zurich']);
    await act(t, id, { kind: 'type', ref: where, text: ' West' });
    assert.equal(await t.text({ snapshotId: id, ref: where }), 'Zurich West');
    assert.equal(await t.title(), 'Zurich West');
    const rooms = await act(t, id, { kind: 'select', ref: refOf(t, 'combobox', 'Rooms'), values: ['2'] });
    assert.equal(rooms.outcome, 'done');
    // A new line in a text is a new line and not the key that sends.
    await act(t, id, { kind: 'type', ref: refOf(t, 'textbox', 'Note'), text: 'One\nTwo' });
    assert.equal(await t.title(), 'Zurich West');
    const asked = await act(t, id, { kind: 'click', ref: refOf(t, 'button', 'Ask') });
    assert.deepEqual(asked.dialog, { type: 'alert', message: 'Careful', answered: 'dismissed' });
    const nothing = await t.act(id, { kind: 'click', ref: refOf(t, 'button', 'Nothing') });
    assert.equal(nothing.outcome, 'no_change');
    assert.equal((await act(t, id, { kind: 'scroll', direction: 'down' })).outcome, 'done');
    const sent = await act(t, id, { kind: 'key', key: 'Enter', ref: where });
    assert.deepEqual([sent.class, sent.outcome], ['read', 'navigated']);
    assert.match(t.url, /\/found\?/);
  });

  test('form.planned: what was planned before a page was read makes a search of the press', async () => {
    const t = await tab(
      '/flights',
      `<form method=post action="/go"><input aria-label=From><input aria-label=To><button>Search flights</button></form>`,
    );
    const { snapshotId: id } = await t.snapshot();
    const press: BrowserAct = { kind: 'click', ref: refOf(t, 'button', 'Search flights') };
    planned.add('ZRH').add('LIS');
    await act(t, id, { kind: 'type', ref: refOf(t, 'textbox', 'From'), text: 'ZRH' });
    await act(t, id, { kind: 'type', ref: refOf(t, 'textbox', 'To'), text: 'LIS' });
    assert.equal((await t.judgedNow(id, press)).class, 'read');
    await act(t, id, { kind: 'type', ref: refOf(t, 'textbox', 'To'), text: ' and a secret' });
    await assert.rejects(
      t.judgedNow(id, press).then((j) => {
        if (j.class !== 'read') throw Object.assign(new Error('asked'), { code: 'asked' });
      }),
      /asked/,
    );
  });

  test('nav.blocked: schemes, places and redirects, by address, link, script and history', async () => {
    const why = (u: URL): string | null =>
      u.protocol !== 'https:'
        ? 'no page of the web'
        : u.pathname.startsWith('/settings')
          ? 'a control site'
          : null;
    x.web.set('/hop', redirect('/settings/keys'));
    x.web.set('/settings/keys', { body: page('Keys', 'secret') });
    const t = await tab(
      '/nav',
      `<a href="/settings/keys">Direct</a><a href="/hop">Hop</a>
      <button onclick="location='/settings/keys'">Script</button><button onclick="history.pushState({},'','/settings/keys')">Push</button>
      <button onclick="location='http://${HOST}/plain'">Plain</button>`,
      why,
    );
    for (const [role, name] of [
      ['link', 'Direct'],
      ['link', 'Hop'],
      ['button', 'Script'],
      ['button', 'Push'],
    ] as const) {
      await t.open(at('/nav'));
      const { snapshotId } = await t.snapshot();
      await assert.rejects(
        t.act(snapshotId, { kind: 'click', ref: refOf(t, role, name) }),
        codeIs('policy_blocked'),
        name,
      );
      assert.ok(!t.url.includes('settings'), name);
    }
    for (const url of [
      'file:///etc/passwd',
      'chrome://settings',
      'data:text/html,hi',
      at('/settings/keys'),
      at('/hop'),
    ])
      await assert.rejects(
        t.open(url),
        (e: unknown) => codeIs('policy_blocked')(e) || codeIs('tool_failed')(e),
        url,
      );
    assert.equal(x.web.hits('/settings/keys'), 0);
    x.web.set('/box', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' }, body: page('Box') });
    await assert.rejects(t.open(at('/box')), codeIs('unsupported'));
  });

  test('locate.by_meaning, frames, screenshot.two_frames', async () => {
    x.web.set('/inner', { body: '<button>Inner</button><p>Price 12</p>' });
    const body = (n: number): string =>
      `<main class=c${n}><div id=i${n}><button class=x${n}>Save  the   date</button></div><p>${n}</p></main>
      <iframe src="https://b.example.org/inner" title=Widget></iframe>`;
    x.web.set('/a1', { body: body(1) });
    x.web.set('/a2', { body: `<header>Hi</header>${body(2)}` });
    const t = await tab('/a1');
    for (const path of ['/a1', '/a2']) {
      await t.open(at(path));
      const s = await t.snapshot();
      assert.deepEqual(
        s.frames?.map((f) => f.origin),
        ['https://b.example.org'],
      );
      const [save] = t.locate({ role: 'button', name: 'save the date' });
      assert.equal(await t.text(save ?? { snapshotId: '', ref: '' }), 'Save the date');
      const inner = refOf(t, 'button', 'Inner');
      assert.match(inner, /^f\d+e/);
      assert.equal(
        t.judged(s.snapshotId, { kind: 'click', ref: inner }).facts?.frameOrigin,
        'https://b.example.org',
      );
      assert.equal(t.payment?.unreadable, 0);
    }
    const png = Buffer.from(await t.picture());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.ok(png.readUInt32BE(16) <= 1280);
  });

  test('challenge signs: a wall, a frame in a form, one that nobody sees, and one that is solved', async () => {
    const cf = 'https://challenges.cloudflare.com/turnstile/x';
    for (const h of ['challenges.cloudflare.com', 'www.google.com']) x.web.net.names.set(h, ['45.20.0.1']);
    x.web.set('/turnstile/x', { body: '<input type=checkbox aria-label="I am a person">' });
    x.web.set('/recaptcha/api2/anchor', { body: '<p>invisible</p>' });
    x.web.set('/wall', {
      status: 403,
      body: `<title>Just a moment...</title><h1>Checking</h1><iframe src="${cf}"></iframe>`,
    });
    const wall = await tab('/wall');
    assert.deepEqual((await wall.snapshot()).challenge?.kind, 'wall');
    const t = await tab(
      '/contact',
      `<form method=post><input aria-label=Name><iframe src="${cf}"></iframe><input type=hidden name=cf-turnstile-response><button>Send</button></form>`,
    );
    const s = await t.snapshot();
    assert.deepEqual([s.challenge?.kind, s.challenge?.solved], ['embedded', false]);
    assert.ok(!s.outline.includes('I am a person'));
    const inside = [...t.controls()].find((c) => c.known.line.name === 'I am a person');
    await assert.rejects(
      act(t, s.snapshotId, { kind: 'click', ref: inside?.ref ?? '' }),
      codeIs('challenge'),
    );
    await t.page.evaluate(`document.querySelector('[type=hidden]').value = 'token'`);
    assert.equal((await t.snapshot()).challenge?.solved, true);
    const none = await tab(
      '/quiet',
      '<input aria-label=A><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe>',
    );
    assert.equal((await none.snapshot()).challenge, undefined);
  });
});
