import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Chrome } from '../../src/browser/chrome/chrome.ts';
import { Tab } from '../../src/browser/page/tab.ts';
import type { FormFacts, FormField } from '../../src/browser/types.ts';
import { systemClock } from '../../src/clock.ts';
import { type ChromeLab, Ends, chromeLab, noChrome } from '../support/chrome-lab.ts';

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
      { label: 'Size of the team: Up to 10', inputType: 'radio', value: 'false' },
      { label: 'Size of the team: More', inputType: 'radio', value: 'true' },
      { label: 'Send me news', inputType: 'checkbox', value: 'true' },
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
    what: 'a form in a frame of the same site, and one of another',
    body: `<h1>Apply</h1><iframe src="/inner" title=One></iframe><iframe src="${OTHER}/inner" title=Two></iframe>`,
    more: {
      '/inner': form('<label>Name of the company <input name=co></label>'),
      'shop.example.net/inner': form(
        '<label>Money raised <input name=raised maxlength=12></label><button>Next</button>',
      ),
    },
    fields: [
      { label: 'Name of the company', frameOrigin: SITE },
      { label: 'Money raised', frameOrigin: OTHER, maxLength: 12 },
    ],
    about: { sendsTo: [SITE, OTHER], documents: [SITE, OTHER] },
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

  test('form.facts: what the form itself has sent, and a print of the page', async () => {
    x.web.set('/apply', { body: form('<label>Name <input name=n></label><button>Send</button>') });
    x.web.set('/thanks', { body: '<title>Thanks</title><h1>We have it</h1>' });
    x.web.set('/send', { status: 303, headers: { location: `${SITE}/thanks` } });
    x.web.set('/refuses', {
      status: 422,
      body: `<title>Again</title>${form('<label>Name <input></label>')}`,
    });
    const own = "event.preventDefault(); fetch('/refuses', { method: 'POST', body: 'x' })";
    x.web.set('/by-script', {
      body: form('<label>Name <input name=n></label><button>Send</button>', `onsubmit="${own}"`),
    });
    const press = async (path: string): Promise<Tab> => {
      const tab = await opened(path);
      assert.equal((await tab.form()).lastRequest, undefined);
      const s = await tab.snapshot();
      const ref = tab.locate({ role: 'button', name: 'Send' })[0]?.ref ?? assert.fail('no button');
      await tab.judgedNow(s.snapshotId, { kind: 'click', ref });
      await tab.act(s.snapshotId, { kind: 'click', ref });
      return tab;
    };
    assert.deepEqual((await (await press('/by-script')).form()).lastRequest, { status: 422, method: 'POST' });
    const tab = await press('/apply');
    // Led on to a page of its own: the request is still the one that was sent.
    assert.equal(tab.url, `${SITE}/thanks`);
    assert.deepEqual((await tab.form()).lastRequest, { status: 200, method: 'POST' });
    const { bytes, mediaType } = await tab.print();
    const start = Buffer.from(bytes.subarray(0, 5)).toString('latin1');
    assert.ok(mediaType === 'application/pdf' ? start === '%PDF-' : start.endsWith('PNG\r'), start);
  });
});
