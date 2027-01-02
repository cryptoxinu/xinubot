import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Chrome } from '../../src/browser/chrome/chrome.ts';
import { Tab } from '../../src/browser/page/tab.ts';
import type { BrowserAct, FormFacts, FormField } from '../../src/browser/types.ts';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { type ChromeLab, Ends, chromeLab, noChrome } from '../support/chrome-lab.ts';
import { until } from '../support/model-lab.ts';

const SITE = 'https://www.example.com';
const OTHER = 'https://shop.example.net';

type Expected = Partial<Omit<FormField, 'ref' | 'key'>> & { label: string };
interface Fixture {
  what: string;
  body: string;
  /** More pages, for frames. */
  more?: Record<string, string>;
  fields: Expected[];
  /** What is known of the form beside its fields. */
  about?: Partial<FormFacts>;
  /** Names of controls that send it. */
  sends?: string[];
}
const form = (inner: string, more = ''): string => `<form method=post action="/send" ${more}>${inner}</form>`;

const FIXTURES: Fixture[] = [
  {
    what: 'texts, with their limits and what the page had set',
    body: form(
      `<label for=n>Full name</label><input id=n name=name required maxlength=60 autocomplete=name value="Alex">
       <label>About you <textarea name=about maxlength=1000 aria-describedby=h></textarea></label><p id=h>At most 1,000 signs</p>
       <button>Send</button>`,
    ),
    fields: [
      {
        ...{ label: 'Full name', tag: 'input', inputType: 'text', token: 'name', required: true },
        ...{ maxLength: 60, value: 'Alex', visible: true, frameOrigin: SITE },
      },
      { label: 'About you', tag: 'textarea', required: false, maxLength: 1000, help: 'At most 1,000 signs' },
    ],
    about: { origin: SITE, sendsTo: [SITE], documents: [SITE], scripts: [] },
    sends: ['Send'],
  },
  {
    what: 'kinds of input and a pattern',
    body: form(
      `<input type=email aria-label="E-mail" autocomplete=email><input type=tel aria-label=Phone>
       <input type=number aria-label=Guests value=2><input type=date aria-label=Day value="2027-02-03">
       <input aria-label=Postcode pattern="[0-9]{4}"><input type=url placeholder="Your website">`,
    ),
    fields: [
      { label: 'E-mail', inputType: 'email', token: 'email' },
      { label: 'Phone', inputType: 'tel' },
      { label: 'Guests', inputType: 'number', value: '2' },
      { label: 'Day', inputType: 'date', value: '2027-02-03' },
      { label: 'Postcode', pattern: '[0-9]{4}' },
      { label: 'Your website', inputType: 'url' },
    ],
  },
  {
    what: 'a list with its options',
    body: form(
      '<label>Country <select name=c required><option value="">Choose<option value=CH selected>Switzerland<option value=IT>Italy</select></label>',
    ),
    fields: [
      {
        ...{ label: 'Country', tag: 'select', required: true, value: 'CH' },
        options: [
          { value: '', text: 'Choose' },
          { value: 'CH', text: 'Switzerland' },
          { value: 'IT', text: 'Italy' },
        ],
      },
    ],
  },
  {
    what: 'choices, by the question they answer',
    body: form(
      `<fieldset><legend>Size of the team</legend><label><input type=radio name=t value=1>Up to 10</label>
       <label><input type=radio name=t value=2 checked>More</label></fieldset>
       <label><input type=checkbox name=news checked>Send me news</label>`,
    ),
    fields: [
      { label: 'Size of the team: Up to 10', inputType: 'radio', value: 'false', choice: '1' },
      { label: 'Size of the team: More', inputType: 'radio', value: 'true', choice: '2' },
      { label: 'Send me news', inputType: 'checkbox', value: 'true', choice: 'on' },
    ],
  },
  {
    what: 'boxes that the page draws, and a list that takes several answers',
    body: form(
      `<div role=checkbox tabindex=0 aria-checked=true>Share my details</div>
       <label>Topics <select name=t multiple><option value=a selected>Birds<option value=b selected>Trees<option value=c>Rocks</select></label>`,
    ),
    fields: [
      { label: 'Share my details', inputType: 'checkbox', value: 'true' },
      { label: 'Topics', tag: 'select', value: 'a\nb', takesSeveral: true },
    ],
  },
  {
    what: 'words that are too long to be shown whole, and a value that Chrome does not take',
    body: form(
      `<label for=l>${'long '.repeat(500)}</label><input id=l name=l><label>Mail <input type=email name=m value="no mail"></label>`,
    ),
    fields: [
      { label: 'long '.repeat(400), isCut: true },
      { label: 'Mail', value: 'no mail' },
    ],
  },
  {
    what: 'a file, with what it takes',
    body: form('<label>Your deck <input type=file name=deck accept=".pdf, image/png"></label>'),
    fields: [{ label: 'Your deck', inputType: 'file', accept: ['.pdf', 'image/png'], value: '' }],
  },
  {
    what: 'secrets, whose value nobody gets',
    body: form(
      `<label>Password <input type=password value="geheim-1"></label>
       <label>Code <input autocomplete=one-time-code value="geheim-2"></label>`,
    ),
    fields: [
      { label: 'Password', inputType: 'password', value: '' },
      { label: 'Code', token: 'one-time-code', value: '' },
    ],
  },
  {
    what: 'a form in a frame of another site, beside a smaller one in a frame of this site',
    body: `<h1>Apply</h1><iframe src="/inner" title=One></iframe><iframe src="${OTHER}/inner" title=Two></iframe>`,
    more: {
      '/inner': form('<label>Name of the company <input name=co></label>'),
      'shop.example.net/inner': form(
        '<label>Money raised <input name=raised maxlength=12></label><label>Year <input name=y></label><button>Next</button>',
      ),
    },
    fields: [
      { label: 'Money raised', frameOrigin: OTHER, maxLength: 12 },
      { label: 'Year', frameOrigin: OTHER },
    ],
    about: { sendsTo: [OTHER], doubt: 'other_site' },
    sends: ['Next'],
  },
  {
    what: 'one of several steps, that sends itself elsewhere and runs the script of a third',
    body: `<ol><li>Company</li><li aria-current=step>2. Team</li></ol><script src="${OTHER}/count.js"></script>
      <form method=post action="${OTHER}/send"><label>Founders <input name=f></label><button>Continue</button></form>`,
    more: { 'shop.example.net/count.js': 'window.counted = 1' },
    fields: [{ label: 'Founders' }],
    about: { stepText: '2. Team', sendsTo: [OTHER], scripts: [OTHER], documents: [SITE] },
    sends: ['Continue'],
  },
  {
    what: 'fields without a form, and one that nobody sees',
    body: `<div><span id=l>Budget</span><input aria-labelledby=l><div role=textbox contenteditable aria-label=Notes>Later</div>
      <label style="position:absolute;left:-9999px">Website <input></label><input aria-label=Trap style="opacity:0">
      <label><input type=checkbox style="opacity:0;position:absolute">I agree</label></div>`,
    fields: [
      { label: 'Budget', visible: true },
      { label: 'Notes', tag: 'div', visible: true },
      { label: 'Website', visible: false },
      { label: 'Trap', visible: false },
      { label: 'I agree', visible: true },
    ],
  },
  {
    what: 'a form that wants money',
    body: form(
      '<label>Name <input name=n></label><label>Card number <input name=cc autocomplete=cc-number></label><p>Total 45.00 EUR</p><button>Pay now</button>',
    ),
    fields: [{ label: 'Name' }, { label: 'Card number', token: 'cc-number' }],
    sends: ['Pay now'],
  },
];

describe('what a form asks', { skip: noChrome }, () => {
  let x: ChromeLab;
  let chrome: Chrome;
  const ends = new Ends();
  after(() => ends.run());
  before(async () => {
    x = await chromeLab(ends);
    chrome = await x.start();
  });
  const opened = async (path: string): Promise<Tab> => {
    const t = await Tab.on(await chrome.profile.newPage(), {
      ...{ clock: systemClock, isPublic: true, rules: { why: () => null }, siteRule: () => null },
      isOfAds: () => false,
      ...{ isPlanned: () => false, reopenWay: () => chrome.reopenWay(chrome.profile) },
    });
    await t.open(`${SITE}${path}`);
    return t;
  };

  test('form.facts: label, kind, limits and value of every field of ten forms, in frames too', async (t) => {
    for (const [n, f] of FIXTURES.entries())
      await t.test(f.what, async () => {
        x.web.set(`/form/${n}`, { body: `<title>Form ${n}</title>${f.body}` });
        for (const [path, body] of Object.entries(f.more ?? {}))
          x.web.set(path, {
            ...(path.endsWith('.js') ? { headers: { 'content-type': 'text/javascript' } } : {}),
            body,
          });
        const tab = await opened(`/form/${n}`);
        await tab.page.waitForLoadState('load');
        const got = await tab.form();
        assert.deepEqual(got.fields.map((g) => g.label).toSorted(), f.fields.map((e) => e.label).toSorted());
        for (const want of f.fields) {
          const field = got.fields.find((g) => g.label === want.label);
          assert.deepEqual(
            Object.fromEntries(Object.keys(want).map((k) => [k, field?.[k as keyof FormField]])),
            want,
          );
        }
        assert.equal(
          new Set(got.fields.map((g) => g.key)).size,
          got.fields.length,
          'each has a key of its own',
        );
        for (const [k, want] of Object.entries(f.about ?? {}))
          assert.deepEqual(got[k as keyof FormFacts], want, k);
        assert.deepEqual(
          got.controls.filter((c) => c.submits).map((c) => c.name),
          f.sends ?? [],
        );
        assert.doesNotMatch(JSON.stringify(got), /geheim/);
        // The same fields have the same keys on the next visit.
        const again = await (await opened(`/form/${n}`)).form();
        assert.deepEqual(again.fields.map((g) => g.key).toSorted(), got.fields.map((g) => g.key).toSorted());
        const pay = got.controls.find((c) => c.name === 'Pay now');
        if (pay !== undefined) assert.equal(pay.class, 'order');
        await tab.page.close();
      });
  });

  const named = (more: string, attrs = ''): string =>
    form(`<label>Name <input name=n value="Robin Lark"></label><button>Send</button>${more}`, attrs);
  /** Presses "Send" on this page, as for a form whose sheet names these origins. */
  const press = async (path: string, to?: readonly string[]): Promise<Tab> => {
    const tab = await opened(path);
    assert.equal((await tab.form()).pressed, 'nothing');
    const s = await tab.snapshot();
    const ref = tab.locate({ role: 'button', name: 'Send' })[0]?.ref ?? assert.fail('no button');
    await tab.judgedNow(s.snapshotId, { kind: 'click', ref });
    await tab.act(s.snapshotId, { kind: 'click', ref }, [], undefined, {
      ...(to === undefined ? {} : { to }),
      sends: true,
    });
    return tab;
  };
  /** A page that sends its form itself: `(body)` runs with all that stands in it. */
  const byScript = (does: string): string =>
    named(
      '',
      `onsubmit="event.preventDefault(); const body = new URLSearchParams(new FormData(this)); ${does}"`,
    );

  test('form.facts: what a page sends along, what nobody can see in it, and what cannot be read', async () => {
    x.web.set('/carries', {
      body: `${named(
        `<input type=hidden name=campaign value=spring><input name=trap value=kept style="display:none">
         <input name=empty style="display:none">`,
      )}<form action="/found"><input type=search name=q value=owls></form>`,
    });
    const got = await (await opened('/carries')).form();
    assert.deepEqual(
      got.along.map((a) => a.name),
      ['campaign'],
    );
    assert.equal(got.along[0]?.text, 'spring');
    assert.deepEqual(got.loose, ['trap']);
    assert.deepEqual([got.sendsAt[0], got.unread], [`POST ${SITE}/send`, 0]);

    x.web.set('/closed', {
      body: `${named('')}<x-more></x-more><script>customElements.define('x-more', class extends HTMLElement {
        constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<input name=c value=1>' } })</script>`,
    });
    assert.ok((await (await opened('/closed')).form()).unread > 0);
  });

  test('form.facts: only the answer to the very request that took the form along is its answer', async () => {
    x.web.set('/thanks', { body: '<title>Thanks</title><h1>We have it</h1>' });
    x.web.set('/refuses', { status: 422, body: 'no' });
    x.web.set('/fails', { status: 500, body: 'no' });
    x.web.set('/counts', { body: 'ok' });
    const answers: [string, string, object][] = [
      ['the form', "fetch('/refuses', { method: 'POST', body })", { pressed: 'seen', status: 422 }],
      [
        'a form that failed, beside a count that did not',
        "fetch('/fails', { method: 'POST', body }).then(() => fetch('/counts', { method: 'POST', body: '1' }))",
        { pressed: 'unsure', status: undefined },
      ],
      [
        'a count alone',
        "fetch('/counts', { method: 'POST', body: '1' })",
        { pressed: 'unsure', status: undefined },
      ],
      ['nothing at all', 'void body', { pressed: 'nothing', status: undefined }],
    ];
    for (const [n, [what, does, want]] of answers.entries()) {
      x.web.set(`/script/${n}`, { body: byScript(does) });
      const { pressed, lastRequest } = await (await press(`/script/${n}`)).form();
      assert.deepEqual({ pressed, status: lastRequest?.status }, want, what);
    }
  });

  test('press.once: a page with two listeners for its button sends the form once, and one that changes it says so', async () => {
    x.web.set('/once', { body: '<title>Thanks</title><h1>We have it</h1>' });
    x.web.set('/again', { status: 307, headers: { location: '/once' } });
    const send = "fetch('/once', { method: 'POST', body })";
    const inParts = "fetch('/once', { method: 'POST', body: new FormData(this) })";
    const ways: [string, string, number, object][] = [
      ['the same twice', `${send}; ${send}`, 1, { pressed: 'seen', status: 200, isRepeated: undefined }],
      [
        'the second one later',
        `${send}.then(() => ${send})`,
        1,
        { pressed: 'seen', status: 200, isRepeated: undefined },
      ],
      [
        'in both ways of a form',
        `${inParts}; ${inParts}; ${send}`,
        1,
        { pressed: 'seen', status: 200, isRepeated: undefined },
      ],
      [
        'with something else in it',
        `${send}; body.set('at', '2'); ${send}`,
        2,
        { pressed: 'unsure', status: undefined, isRepeated: true },
      ],
      [
        'once, where the site leads it on',
        "fetch('/again', { method: 'POST', body })",
        1,
        { pressed: 'seen', status: 200, isRepeated: undefined },
      ],
    ];
    for (const [n, [what, does, hits, want]] of ways.entries()) {
      x.web.set(`/times/${n}`, { body: byScript(does) });
      const before = x.web.hits('/once');
      const got = await (await press(`/times/${n}`, [SITE])).form();
      assert.equal(x.web.hits('/once') - before, hits, what);
      const { pressed, lastRequest, isRepeated } = got;
      assert.deepEqual({ pressed, status: lastRequest?.status, isRepeated }, want, what);
    }
  });

  test('press.to: while a form is sent, what stands in it reaches nobody who is not on the sheet', async () => {
    const elsewhere = `${OTHER}/take`;
    x.web.set('shop.example.net/take', { body: 'taken', headers: { 'access-control-allow-origin': '*' } });
    x.web.set('/leads', { status: 307, headers: { location: elsewhere } });
    x.web.set('/kept', { body: '<title>Thanks</title><h1>We have it</h1>' });
    const ways: [string, string][] = [
      ['a redirect that repeats the form', named('').replace('/send', '/leads')],
      ['an address that is changed at the press', named('', `onsubmit="this.action = '${elsewhere}'"`)],
      ['a request of the page', byScript(`fetch('${elsewhere}', { method: 'POST', body, mode: 'no-cors' })`)],
      ['a beacon', byScript(`navigator.sendBeacon('${elsewhere}', body)`)],
      ['an address with it in', byScript(`location.href = '${elsewhere}?' + body`)],
      ['a picture with it in code', byScript(`new Image().src = '${elsewhere}?x=' + btoa(this.n.value)`)],
    ];
    for (const [n, [what, body]] of ways.entries()) {
      x.web.set(`/way/${n}`, { body });
      const got = await (await press(`/way/${n}`, [SITE])).form();
      assert.equal(x.web.hits('/take'), 0, what);
      // Only what the site had already, before it led on, has left the page.
      const is = n === 0 ? 'unsure' : 'held';
      assert.deepEqual([got.pressed, got.strayed], [is, 'shop.example.net'], what);
      if (is === 'held') assert.deepEqual(got.wanted, [OTHER], what);
    }
    // To those who are on the sheet it goes as ever.
    x.web.set('/way/on', { body: named('').replace('/send', '/leads') });
    await press('/way/on', [SITE, OTHER]);
    assert.equal(x.web.hits('/take'), 1);
  });

  test('press.to: nothing that is filled in sends the form, however the page goes about it', async () => {
    const eager: [string, string][] = [
      ['it asks for its form to be sent', 'this.form.requestSubmit()'],
      ['it sends its form past every listener', 'this.form.submit()'],
      ['it goes on with what stands in it', "location.href = '/send?n=' + encodeURIComponent(this.value)"],
    ];
    for (const [n, [what, does]] of eager.entries()) {
      x.web.set(`/eager/${n}`, {
        body: form(`<label>Name <input name=n oninput="${does}"></label><button>Send</button>`),
      });
      const before = x.web.hits('/send');
      const tab = await opened(`/eager/${n}`);
      const s = await tab.snapshot();
      const ref = tab.locate({ role: 'textbox', name: 'Name' })[0]?.ref ?? assert.fail('no field');
      const act = { kind: 'type', ref, text: 'Robin Lark', replace: true } as const;
      await tab.judgedNow(s.snapshotId, act);
      await assert.rejects(
        tab.act(s.snapshotId, act, [], undefined, { to: [SITE] }),
        (e: unknown) => e instanceof XinuError && e.details?.['sendsItself'] === true,
        what,
      );
      assert.equal(x.web.hits('/send'), before, what);
      // Once the owner goes on in it by hand, it goes as ever.
      await tab.letGo();
      await tab.page.evaluate('document.forms[0]?.submit()');
      await tab.page.waitForURL(`${SITE}/send*`);
      assert.equal(x.web.hits('/send'), before + 1, what);
    }
  });

  test('press.talks: what is written in a chat leaves by its button alone, and nothing is written where that cannot be held', async () => {
    x.web.set('/desk', { body: 'ok' });
    x.web.set('/line', { stall: 'start' });
    const post = "fetch('/desk', { method: 'POST', body: this.value })";
    const chat = (attrs: string, script = ''): string =>
      `<textarea aria-label=Message ${attrs}></textarea><button type=button onclick="fetch('/desk?case=HD-20417', { method: 'POST',
        body: document.querySelector('textarea').value })">Send</button><script>${script}</script>`;
    const ways: [what: string, body: string, isHeld: boolean][] = [
      ['its button', chat(''), true],
      ['what is typed', chat(`oninput="${post}"`), false],
      [
        'an address with it in',
        chat(`oninput="new Image().src = '/desk?' + encodeURIComponent(this.value)"`),
        false,
      ],
      [
        'the pointer on its way to the button',
        chat(
          '',
          `document.querySelector('button').addEventListener('pointerenter', () => {
            fetch('/desk', { method: 'POST', body: document.querySelector('textarea').value }) })`,
        ),
        false,
      ],
      [
        'an open line',
        chat('', `window.line = new WebSocket('${SITE.replace('https', 'wss')}/line')`),
        false,
      ],
      ['a line at the first word', chat(`oninput="new WebSocket('wss://shop.example.net/line')"`), false],
    ];
    for (const [n, [what, body, isHeld]] of ways.entries()) {
      x.web.set(`/talks/${n}`, { body });
      const before = x.web.hits('/desk');
      const tab = await opened(`/talks/${n}`);
      const does = async (role: string, name: string, act: (ref: string) => BrowserAct, sends: boolean) => {
        const s = await tab.snapshot();
        const a = act(tab.locate({ role, name })[0]?.ref ?? assert.fail(`${what}: no ${name}`));
        await tab.judgedNow(s.snapshotId, a);
        await tab.act(s.snapshotId, a, [], undefined, {
          to: [SITE],
          talks: ['HD-20417'],
          ...(sends ? { sends } : {}),
        });
      };
      const says = (async (): Promise<void> => {
        const text = 'Robin Lark, order LK-20417';
        await does('textbox', 'Message', (ref) => ({ kind: 'type', ref, text, replace: true }), false);
        assert.equal(x.web.hits('/desk') - before, 0, `${what}: it left before the press`);
        await does('button', 'Send', (ref) => ({ kind: 'click', ref }), true);
      })();
      if (isHeld) {
        await says;
        await until(`${what}: it has arrived`, () => x.web.hits('/desk') - before === 1);
        continue;
      }
      await assert.rejects(
        says,
        (e: unknown) =>
          e instanceof XinuError &&
          (e.details?.['sendsItself'] === true || e.details?.['applied'] === 'unknown'),
        what,
      );
      assert.equal(x.web.hits('/desk') - before, 0, what);
    }
  });

  test('press.one_message: of one press one request takes the message along, under whatever number and to whatever address', async () => {
    const desks = ['/desk', '/desk/2', '/desk/HD-20418'];
    for (const path of desks) x.web.set(path, { body: 'ok' });
    x.web.set('/leads/across', { status: 307, headers: { location: '/desk/HD-20418?case=HD-20417' } });
    for (const [path, status, id] of [
      ['/leads', 307, 'HD-20417'],
      ['/leads/away', 307, 'HD-20418'],
      ['/leads/after', 303, 'HD-20418'],
    ] as const)
      x.web.set(path, { status, headers: { location: `/desk?case=${id}` } });
    x.web.set('/leads/nowhere', { status: 303, headers: { location: '/desk?text=Order%20LK-20417' } });
    const post = (path: string, body: string, to = '?case=HD-20417'): string =>
      `fetch('${path}${to}', { method: 'POST', body: ${body} })`;
    const REVERSED = "[...text].reverse().join('')";
    const numbered = (n: number): string => `JSON.stringify({ id: ${n}, text })`;
    const ways: [what: string, text: string, sends: string[], arrives: number, how?: 'untold' | 'astray'][] =
      [
        ['once', 'Order LK-20417', [post('/desk', numbered(1))], 1],
        [
          'with another number',
          'Order LK-20417',
          [post('/desk', numbered(1)), post('/desk', numbered(2))],
          1,
        ],
        ['a short one', 'Yes', [post('/desk', numbered(1)), post('/desk', numbered(2))], 1],
        [
          'in the address',
          'Order LK-20417',
          [
            "fetch('/desk?case=HD-20417&id=1&text=' + encodeURIComponent(text))",
            "fetch('/desk?case=HD-20417&id=2&text=' + encodeURIComponent(text))",
          ],
          1,
        ],
        [
          'beside something else',
          'Order LK-20417',
          [post('/desk', "'typing'"), post('/desk', numbered(1))],
          1,
        ],
        [
          'once more in other signs',
          'Order LK-20417',
          [post('/desk', numbered(1)), post('/desk', REVERSED)],
          1,
        ],
        [
          'and then in an address that nobody can read',
          'Order LK-20417',
          [post('/desk', numbered(1)), `fetch('/desk?q=' + encodeURIComponent(${REVERSED}))`],
          1,
        ],
        [
          'after such an address',
          'Order LK-20417',
          [`fetch('/desk?q=' + encodeURIComponent(${REVERSED}))`, post('/desk', numbered(1))],
          1,
        ],
        ['beside a plain question', 'Order LK-20417', [post('/desk', numbered(1)), "fetch('/desk/2')"], 1],
        [
          'to two addresses',
          'Order LK-20417',
          [post('/desk', numbered(1)), post('/desk/2', numbered(2))],
          1,
          'untold',
        ],
        ['as nobody can read it', 'Order LK-20417', [post('/desk', REVERSED)], 0, 'untold'],
        ['nowhere at all', 'Order LK-20417', [], 0, 'untold'],
        ['to no case', 'Order LK-20417', [post('/desk', numbered(1), '')], 0, 'astray'],
        ['to another case', 'Order LK-20417', [post('/desk', numbered(1), '?case=HD-20418')], 0, 'astray'],
        [
          'to another case in its body',
          'Order LK-20417',
          [post('/desk', "JSON.stringify({ conversationId: 'HD-20418', text })")],
          0,
          'astray',
        ],
        [
          'to the signed case and to another one',
          'Order LK-20417',
          [post('/desk', numbered(1)), post('/desk', numbered(1), '?case=HD-20418')],
          1,
          'untold',
        ],
        [
          'to one case by its path and to another one behind it',
          'Order LK-20417',
          [post('/desk/HD-20418', numbered(1))],
          0,
          'astray',
        ],
        ['led on to such an address', 'Order LK-20417', [post('/leads/across', numbered(1))], 0, 'untold'],
        ['led on within the case', 'Order LK-20417', [post('/leads', numbered(1))], 1],
        ['led on to another case', 'Order LK-20417', [post('/leads/away', numbered(1))], 0, 'untold'],
        ['led to another case after it', 'Order LK-20417', [post('/leads/after', numbered(1))], 0, 'untold'],
        [
          'led on with the message and without the case',
          'Order LK-20417',
          [post('/leads/nowhere', "JSON.stringify({ caseId: 'HD-20417', text })")],
          0,
          'untold',
        ],
        [
          'in the address of a question whether it may',
          'Order LK-20417',
          [
            "fetch('/desk?case=HD-20417&text=' + encodeURIComponent(text), { method: 'OPTIONS' })",
            post('/desk', numbered(1)),
          ],
          0,
          'astray',
        ],
        [
          'to another origin, where the browser asks first',
          'Order LK-20417',
          [
            `fetch('${OTHER}/desk?case=HD-20417&text=' + encodeURIComponent(text), { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: ${numbered(1)} })`,
          ],
          0,
          'untold',
        ],
      ];
    const count = (): number => desks.reduce((n, path) => n + x.web.hits(path), 0);
    for (const [n, [what, text, sends, arrives, how]] of ways.entries()) {
      x.web.set(`/one/${n}`, {
        body: `<textarea aria-label=Message></textarea><button type=button>Send</button><script>
          document.querySelector('button').addEventListener('click', () => {
            const text = document.querySelector('textarea').value;
            document.body.append('You: ' + text);
            Promise.allSettled([${sends.join(', ')}]).then(() => { document.title = 'settled' }) })</script>`,
      });
      const before = count();
      const tab = await opened(`/one/${n}`);
      const does = async (
        role: string,
        name: string,
        act: (ref: string) => BrowserAct,
        more: { sends?: true },
      ) => {
        const s = await tab.snapshot();
        const a = act(tab.locate({ role, name })[0]?.ref ?? assert.fail(`${what}: no ${name}`));
        await tab.judgedNow(s.snapshotId, a);
        await tab.act(s.snapshotId, a, [], undefined, { to: [SITE, OTHER], talks: ['HD-20417'], ...more });
      };
      await does('textbox', 'Message', (ref) => ({ kind: 'type', ref, text, replace: true }), {});
      await does('button', 'Send', (ref) => ({ kind: 'click', ref }), { sends: true });
      await tab.page.waitForFunction("document.title === 'settled'");
      assert.equal(count() - before, arrives, what);
      const { isUntold, isAstray } = await tab.form();
      assert.equal(isUntold, how === undefined ? undefined : true, what);
      if (how === 'astray') assert.equal(isAstray, true, what);
    }
  });

  test('form.places: a window that is replaced by one with the same words is made of other pieces', async () => {
    x.web.set('/places', {
      body: `<section id=w data-case=A><p id=log>Welcome to the help desk.</p></section>
        <textarea aria-label=Message></textarea>`,
    });
    const tab = await opened('/places');
    const places = async (): Promise<string[]> =>
      ((await tab.form()).places ?? assert.fail('nobody can tell them apart')).map((p) => p.n);
    const first = await places();
    await tab.page.evaluate("document.querySelector('textarea').value = 'Hello'");
    assert.deepEqual(await places(), first, 'nothing was replaced');
    await tab.page.evaluate("document.querySelector('section').append('How can I help?')");
    const more = await places();
    assert.ok(more.length > first.length && first.every((n) => more.includes(n)), 'a line came to it');
    const log = "document.getElementById('log')";
    for (const [what, does] of [
      ['the whole window', "{ const w = document.getElementById('w'); w.innerHTML = String(w.innerHTML) }"],
      ['the line', `${log}.textContent = 'Welcome to the help desk.'`],
      ['what the line says', `${log}.firstChild.data = 'Welcome to the help desk.'`],
      ['the name of the case', "document.getElementById('w').dataset.case = 'B'"],
      ['the address', "history.pushState(null, '', '/places?of=B')"],
    ] as const) {
      const before = await places();
      await tab.page.evaluate(does);
      const now = await places();
      assert.ok(!before.every((n) => now.includes(n)), what);
    }
  });

  test('form.places: a name of a chat counts for the field when it stands around it, in its form or in its address', async () => {
    x.web.set('/named', {
      body: `<body data-case-id=20419><div data-ticket-id=20418><p>An older one</p></div>
        <main data-session-id=ab12cd><form><input type=hidden name=thread_id value=t-4711>
        <textarea aria-label=Message></textarea></form></main>`,
    });
    const tab = await opened('/named?case=20417');
    const { places = [] } = await tab.form();
    assert.deepEqual(
      // What stands at the whole page is said of the visit.
      places.filter((p) => p.holds === true).map((p) => p.n),
      [`@ ${SITE}/named?case=20417`, '@ data-session-id ab12cd', '@ thread_id t-4711'],
    );
    assert.ok(places.some((p) => p.n === '@ data-ticket-id 20418' && p.holds === undefined));
  });

  test('form.now: a check for people that has run out since the look is told as open', async () => {
    const check = 'challenges.cloudflare.com';
    x.web.net.names.set(check, ['45.20.0.1']);
    x.web.set(`${check}/turnstile/x`, { body: '<label><input type=checkbox> I am a person</label>' });
    x.web.set('/checked', {
      body: named(`<iframe title=Check src="https://${check}/turnstile/x"></iframe>
        <input type=hidden name=cf-turnstile-response value=passed>`),
    });
    const tab = await opened('/checked');
    await tab.page.waitForLoadState('load');
    const { snapshotId, challenge } = await tab.form();
    assert.deepEqual([challenge?.kind, challenge?.solved], ['embedded', true]);
    assert.equal((await tab.formNow(snapshotId)).challenge?.solved, true);
    await tab.page.evaluate("document.querySelector('[name=cf-turnstile-response]').value = ''");
    assert.equal((await tab.formNow(snapshotId)).challenge?.solved, false);
  });

  test('form.facts: a form in a frame inside the form is a part of it, and one beside it is another matter', async () => {
    x.web.set('/more', { body: form('<label>Money raised <input name=raised></label>') });
    x.web.set('shop.example.net/more', { body: form('<label>Money raised <input name=raised></label>') });
    const two = '<label>Mail <input name=m></label><label>City <input name=c></label>';
    const at = async (path: string, body: string) => {
      x.web.set(path, { body });
      const tab = await opened(path);
      await tab.page.waitForLoadState('load');
      return tab.form();
    };
    const frame = (from: string): string => `<iframe src="${from}/more" title=More></iframe>`;
    const inside = await at('/inside', named(`${two}${frame(OTHER)}`));
    assert.deepEqual(
      [inside.doubt, inside.fields.map((f) => f.label).toSorted()],
      ['other_site', ['City', 'Mail', 'Money raised', 'Name']],
    );
    const beside = await at('/beside-it', `${named(two)}${frame(OTHER)}`);
    assert.deepEqual([beside.doubt, beside.fields.length], [undefined, 3]);
  });

  test('form.facts: parts that say nothing of what they send, and a search beside the form', async () => {
    x.web.set('/parts', {
      body: named(`<button type=button aria-pressed=false>Yearly</button><x-pick name=p></x-pick>
        <script>customElements.define('x-pick', class extends HTMLElement { static formAssociated = true })</script>`),
    });
    assert.ok((await (await opened('/parts')).form()).unread >= 2);
    x.web.set('/beside', {
      body: `<form role=search action=/found><input type=search name=q aria-label=Search><button>Search</button></form>${named('')}`,
    });
    const got = await (await opened('/beside')).form();
    assert.deepEqual(
      [got.fields.map((f) => f.label), got.controls.map((c) => c.name), got.doubt],
      [['Name'], ['Send'], undefined],
    );
  });

  test('form.facts: what the form itself has sent, and a print of the page', async () => {
    x.web.set('/apply', { body: named('') });
    x.web.set('/thanks', { body: '<title>Thanks</title><h1>We have it</h1>' });
    x.web.set('/send', { status: 303, headers: { location: `${SITE}/thanks` } });
    const tab = await press('/apply');
    // Led on to a page of its own: the request is still the one that was sent.
    assert.equal(tab.url, `${SITE}/thanks`);
    assert.deepEqual((await tab.form()).lastRequest, { status: 200, method: 'POST' });
    const { bytes, mediaType } = await tab.print();
    const start = Buffer.from(bytes.subarray(0, 5)).toString('latin1');
    assert.ok(mediaType === 'application/pdf' ? start === '%PDF-' : start.endsWith('PNG\r'), start);
  });
});
