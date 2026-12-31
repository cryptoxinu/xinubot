import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../src/browser/service.ts';
import { browser, cardComes, cards } from '../support/browser-turns.ts';
import { CODE, NUMBER, buys } from '../support/checkout-lab.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { SHOP, type UseLab, says, useLab } from '../support/vault-use-lab.ts';

const FRAMES = 'https://a.example.org';
const BARE = NUMBER.replaceAll(' ', '');
const FIELDS = `<label>Card number <input name=number autocomplete=cc-number></label>
  <label>Expiry (MM/YY) <input name=exp autocomplete=cc-exp></label>
  <label>Security code <input name=cvc autocomplete=cc-csc></label>`;
const BILL = `<h1>Your order</h1><table>
  <tr><td>Blue mug</td><td>€14.50</td></tr><tr><td>Shipping</td><td>€3.90</td></tr>
  <tr><td>Total</td><td id=total>€18.40</td></tr></table>`;
const shopPage = (bill = BILL, fields = FIELDS, more = ''): string => `<title>Checkout</title><main>${bill}
  <h2>Ship to</h2><p>Robin Canary</p><p>1 Sample Street</p>
  <form method=post action="/pay">${fields}
  <label><input type=checkbox name=save checked> Save this card for next time</label>
  <button>Place order</button></form></main>${more}`;
const THANKS = '<title>Thanks</title><h1>Thank you for your order.</h1><p>Order number: A-10294</p>';

/** Pays in the tab that the bot has opened last. */
const paysIn = (lab: () => UseLab, more: JsonObject = {}): Turn => ({
  get events() {
    const seen = textOf(lab().d.script.seen.at(-1)).replaceAll('\\"', '"');
    const tab = [...seen.matchAll(/"tab":"([^"]+)"/g)].at(-1)?.[1] ?? assert.fail('no tab');
    return buys({ tab, ...more }).events;
  },
});
type Turns = (lab: () => UseLab) => Turn[];
async function start(
  t: Parameters<typeof useLab>[0],
  web: FixtureWeb,
  turns: Turns,
  listed?: string[],
): Promise<UseLab> {
  let lab: UseLab | null = null;
  const its = (): UseLab => lab ?? assert.fail('it has not started');
  lab = await useLab(t, turns(its), {
    web,
    checkout: { isOpen: true, ...(listed === undefined ? {} : { listed }) },
  });
  await lab.d.phone.change('POST', '/secrets/vault', {
    item: {
      ...{ space: 'personal', kind: 'card', title: 'Travel card' },
      fields: [
        { name: 'number', value: NUMBER },
        { name: 'code', value: CODE },
        { name: 'expiry', value: '2031-04' },
      ],
    },
  });
  return lab;
}
const everywhere = ({ d }: UseLab): Map<string, Buffer | string> =>
  new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['the requests to the model', d.script.seen.map((s) => JSON.stringify(s)).join('')],
  ]);

test(
  'daemon.checkout: one yes pays once at a real page, and the receipt is a file in the chat',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const paid: URLSearchParams[] = [];
    web.set('/checkout', {
      body: shopPage()
        .replace('<button>', '<button disabled>')
        .replace(
          '<form method',
          '<form oninput="this.querySelector(\'button\').disabled = !this.elements.cvc.value" method',
        ),
    });
    web.set('/pay', (_n, r) => {
      paid.push(new URLSearchParams(r.body));
      return { body: THANKS };
    });
    const lab = await start(t, web, (x) => [
      browser({ op: 'open', url: `${SHOP}/checkout` }),
      paysIn(x),
      says('The mug is on its way.'),
    ]);
    const { d } = lab;
    const run = (await d.phone.send(await d.thread(), `Buy the mug at ${SHOP}/checkout.`))['runId'] as string;
    assert.equal(await d.settled(run), 'needs_owner', lab.heard().slice(-900));
    const { payload } = lab.card();
    for (const line of [
      /^Pay 18\.40 EUR at shop\.example\.com with /,
      /^- Blue mug: 14\.50 EUR$/m,
      /^It goes to: Robin Canary, 1 Sample Street/m,
      /^Left without a tick: “Save this card for next time”$/m,
    ])
      assert.match(payload, line);
    assert.equal(paid.length, 0, 'nothing is typed or pressed before the yes');

    await lab.allow();
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    d.script.check();
    assert.deepEqual(
      paid.map((f) => [f.get('number')?.replaceAll(' ', ''), f.get('exp'), f.get('cvc'), f.get('save')]),
      [[BARE, '04/31', CODE, null]],
    );
    assert.match(lab.heard(), /A-10294/);
    assert.equal(cards(d, 'file').length, 1, 'the page that says so');
    // canary.everywhere, however it is written.
    assert.deepEqual([...finds(NUMBER, everywhere(lab)), ...finds(BARE, everywhere(lab))], []);
    await d.stop();
    assert.deepEqual(finds(BARE, filesIn(d.root)), [], 'when all has ended');
  },
);

test('cart.stored: a shop card selected throughout never gets charged', { skip: noChrome }, async (t) => {
  const web = await startFixtureWeb(t);
  const controls =
    '<label><input type=radio name=payment_method value=pm_old checked>Visa ending 4321</label><label><input type=radio name=payment_method value=new_card>New card</label>';
  web.set('/checkout', { body: shopPage(BILL, controls + FIELDS) });
  web.set('/pay', { body: THANKS });
  const lab = await start(t, web, (x) => [
    browser({ op: 'open', url: SHOP + '/checkout' }),
    paysIn(x),
    says('I stopped.'),
  ]);
  const { d } = lab;
  assert.equal(await d.ask(await d.thread(), 'Buy the mug at ' + SHOP + '/checkout.'), 'succeeded');
  assert.match(lab.heard(), /choose New card/i);
  assert.equal(web.hits('/pay'), 0);
  assert.equal(d.mac.vault.releases.asked.length, 0);
});

test(
  'cart.method: a changed payment option stops a grouped total before submission',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const bill = BILL.replace('€14.50', '1\u202f230.60 EUR').replace('€18.40', '1\u00a0234.50 EUR');
    const controls =
      '<label><input type=radio name=method value=card checked>Card</label><label><input type=radio name=method value=other>Account</label>';
    web.set('/checkout', {
      body: shopPage(
        bill,
        controls + FIELDS,
        '<script>document.forms[0].elements.cvc.oninput=()=>{document.forms[0].elements.method.value="other"}</script>',
      ),
    });
    web.set('/pay', { body: THANKS });
    const lab = await start(t, web, (x) => [
      browser({ op: 'open', url: SHOP + '/checkout' }),
      paysIn(x),
      says('Please check the selection.'),
    ]);
    const { d } = lab;
    const run = (await d.phone.send(await d.thread(), 'Buy the mug at ' + SHOP + '/checkout.'))[
      'runId'
    ] as string;
    assert.equal(await d.settled(run), 'needs_owner');
    assert.match(lab.card().payload, /^Pay 1,234\.50 EUR/);
    await lab.allow();
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded');
    assert.equal(web.hits('/pay'), 0);
    assert.match(lab.heard(), /Nothing was paid/);
  },
);

test(
  'frame.list: the fields of a service that the build names are filled in, and those of nobody are the owner’s',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const charged: string[] = [];
    web.set('/checkout', {
      body: shopPage(
        BILL,
        `<iframe src="${FRAMES}/fields" width=500 height=200></iframe>`,
        `<script>
          document.forms[0].onsubmit = (e) => {
            e.preventDefault();
            document.querySelector('iframe').contentWindow.postMessage('pay', '*');
          };
          onmessage = () => (location.href = '/thanks');
        </script>`,
      ),
    });
    web.set('/fields', {
      body: `<title>Card</title>${FIELDS}<script>
        onmessage = async () => {
          const body = [...document.querySelectorAll('input')].map((i) => i.value).join('|');
          await fetch('/charge', { method: 'POST', body });
          parent.postMessage('done', '*');
        };
      </script>`,
    });
    web.set('/charge', (_n, r) => {
      charged.push(r.body);
      return { body: 'ok' };
    });
    web.set('/thanks', { body: THANKS });
    const turns: Turns = (x) => [
      browser({ op: 'open', url: `${SHOP}/checkout` }),
      paysIn(x),
      says('Please look at it.'),
    ];
    const text = `Buy the mug at ${SHOP}/checkout.`;

    const unknown = await start(t, web, turns);
    assert.equal(
      await unknown.d.ask(await unknown.d.thread(), text),
      'succeeded',
      unknown.heard().slice(-900),
    );
    assert.match(unknown.heard(), /a service that this build does not know/);
    await unknown.d.stop();
    assert.deepEqual(charged, []);

    const lab = await start(t, web, turns, [FRAMES]);
    const run = (await lab.d.phone.send(await lab.d.thread(), text))['runId'] as string;
    assert.equal(await lab.d.settled(run), 'needs_owner', lab.heard().slice(-900));
    await lab.allow();
    assert.equal(await lab.d.settled(run, 'needs_owner'), 'succeeded', lab.d.lines.slice(-8).join(''));
    assert.deepEqual(charged, [`${BARE}|04/31|${CODE}`]);
    assert.match(lab.heard(), /A-10294/);
  },
);

test(
  'cart.eye: where the eye may see another sum than the reader, nobody pays',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const pages: Record<string, string> = {
      covered: shopPage(
        BILL.replace(
          '<td id=total>€18.40</td>',
          '<td id=total style="position:relative">€18.40<b style="position:absolute;inset:0;background:#fff">€8.40</b></td>',
        ),
      ),
      styled: shopPage(`<style>#total::after { content: '0' }</style>${BILL}`),
      turned: shopPage(
        BILL.replace('<td id=total>', '<td id=total style="direction:rtl;unicode-bidi:bidi-override">'),
      ),
      two: shopPage(`${BILL}<p>Total to pay €28.40</p>`),
      picture: shopPage(BILL.replace('€18.40', '<img alt="" width=60 height=20>')),
    };
    for (const [name, body] of Object.entries(pages)) web.set(`/${name}`, { body });
    const lab = await start(t, web, (x) => [
      ...Object.keys(pages).flatMap((name) => [browser({ op: 'open', url: `${SHOP}/${name}` }), paysIn(x)]),
      says('I cannot read what they want.'),
    ]);
    const { d } = lab;
    assert.equal(
      await d.ask(await d.thread(), `Buy the mug at ${SHOP}.`),
      'succeeded',
      lab.heard().slice(-900),
    );
    d.script.check();
    assert.equal(cards(d, 'approval').length, 0);
    assert.equal(
      lab.heard().split('Nothing was paid').length - 1,
      Object.keys(pages).length,
      lab.heard().slice(-3000),
    );
  },
);

test(
  'bank.asks: the question of the bank goes to the owner, and then the shop is heard',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const creq = Buffer.from(
      JSON.stringify({
        messageType: 'CReq',
        messageVersion: '2.2.0',
        challengeWindowSize: '05',
        acsTransID: '10000000-0000-4000-a000-000000000000',
        threeDSServerTransID: '20000000-0000-4000-a000-000000000000',
      }),
    ).toString('base64url');
    web.set('/checkout', { body: shopPage() });
    web.set('/pay', {
      body: `<title>Bank</title><form method=post action="${FRAMES}/3ds"><input type=hidden name=creq value="${creq}"></form><script>document.forms[0].submit()</script>`,
    });
    web.set('/3ds', {
      body: '<title>Your bank</title><form method=post action="/verify"><button name=choice value=yes>Confirm at bank</button></form>',
    });
    web.set('/verify', {
      body: `<form method=post action="${SHOP}/thanks"><input type=hidden name=result value=confirmed></form><script>document.forms[0].submit()</script>`,
    });
    web.set('/thanks', { body: THANKS });
    const lab = await start(t, web, (x) => [
      browser({ op: 'open', url: `${SHOP}/checkout` }),
      paysIn(x),
      says('Paid.'),
    ]);
    const { d } = lab;
    const run = (await d.phone.send(await d.thread(), `Buy the mug at ${SHOP}/checkout.`))['runId'] as string;
    assert.equal(await d.settled(run), 'needs_owner', lab.heard().slice(-900));
    await lab.allow();
    await cardComes(d, 'challenge', () => lab.heard().slice(-400));
    const sent = web.asked.find((r) => r.path === '/3ds');
    assert.deepEqual([sent?.method, sent?.body], ['POST', 'creq=' + creq]);
    const bank = (d.host.port('browser') as Browser).tabs.all.find((o) => o.hold === 'owner_sign_in')?.page;
    assert.ok(bank);
    await bank.page.getByRole('button', { name: 'Confirm at bank' }).click({ timeout: 5000 });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.match(lab.heard(), /A-10294/);
    assert.deepEqual(
      web.asked
        .filter((r) => r.path === '/verify' || r.path === '/thanks')
        .map((r) => [r.method, r.path, r.body]),
      [
        ['POST', '/verify', 'choice=yes'],
        ['POST', '/thanks', 'result=confirmed'],
      ],
    );
    assert.equal(web.hits('/pay'), 1);
  },
);
