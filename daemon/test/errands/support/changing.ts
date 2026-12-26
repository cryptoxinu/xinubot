import type { FixtureWeb } from '../../support/fixture-web.ts';
import { FREE, HOST, JOB, THANKS } from './forms.ts';

const page = (body: string): { body: string } => ({ body: `<title>Request</title><h1>Request</h1>${body}` });
const jobAt = (path: string): string => JOB.replace('/apply/sent', `${path}/sent`);
const adds = (more: string): string => `form.insertAdjacentHTML('afterbegin', '${more}')`;

/** What a page does at the moment when the pointer comes to its button, which is after the bot has looked at it last. */
export const AT_THE_BUTTON = {
  tick: adds('<label><input type=checkbox name=x checked> Share my details</label>'),
  filled: adds('<label>Referred by <input name=ref value=Larkwing></label>'),
  wanted: adds('<label>Your salary <input name=pay required></label>'),
  along: adds('<input type=hidden name=partner value=17>'),
  unseen: adds('<input name=partner value=17 style="display:none">'),
  terms: "form.terms.nextSibling.data = ' I accept the terms and a yearly plan'",
  option: "form.start.options[0].text = 'At once, without notice'",
  fee: adds('<p>A fee of 5 EUR is charged.</p>'),
  address: "form.action = '/elsewhere'",
  value: "form.why.value = 'I do not like birds.'",
} as const;

/** Pages of which no sheet can say truly what they would send, with a word of the reason. */
export const UNTOLD: Readonly<Record<string, [body: string, why: RegExp]>> = {
  several: [
    '<label>Topics <select name=t multiple required><option value=a>Birds<option value=b>Trees</select></label>',
    /takes several answers/,
  ],
  same: [
    '<fieldset><legend>Plan</legend><label><input type=radio name=p value=on required>Free</label><label><input type=radio name=p value=on>Yearly</label></fieldset>',
    /send the same/,
  ],
  long: [`<label for=l>${'word '.repeat(401)}</label><input id=l name=l required>`, /too long/],
  hidden: ['<input name=partner value=17 style="display:none">', /nobody can see/],
  closed: [
    `<x-more></x-more><script>customElements.define('x-more', class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<input name=c value=1>' } })</script>`,
    /cannot be read/,
  ],
};

export function laysChanging(web: FixtureWeb): void {
  const at = (path: string, body: string, sent: Parameters<FixtureWeb['set']>[1] = THANKS): void => {
    web.set(`${HOST}${path}`, page(body));
    web.set(`${HOST}${path}/sent`, sent);
  };
  for (const [name, does] of Object.entries(AT_THE_BUTTON))
    at(
      `/button/${name}`,
      `${jobAt(`/button/${name}`)}<script>const form = document.forms[0]; let done = false;
        form.querySelector('button').addEventListener('mouseenter', () => {
          if (done || form.who.value === '') return; done = true; ${does} })</script>`,
    );
  web.set(`${HOST}/elsewhere`, THANKS);
  for (const [name, [more]] of Object.entries(UNTOLD))
    at(`/untold/${name}`, jobAt(`/untold/${name}`).replace('<button>', `${more}<button>`));
  const others = Array.from({ length: 21 }, (_, i) => `https://s${i}.example.net/x`)
    .map(
      (to) =>
        `<form method=post action="${to}"><label>Mail <input name=m></label><button>Join</button></form>`,
    )
    .join('');
  at('/untold/many', `${jobAt('/untold/many')}${others}`);

  // It says nothing of what a press costs.
  at('/silent', jobAt('/silent').replace(FREE, ''));
  // It marks a field as wrong, though its server took the form and then failed, or gave it to somebody else.
  const marks = (path: string): string =>
    jobAt(path).replace(
      '<form ',
      `<form onsubmit="event.preventDefault(); fetch(this.action, { method: 'POST', body: new URLSearchParams(new FormData(this)) })
         .catch(() => 0).then(() => this.who.setAttribute('aria-invalid', 'true'))" `,
    );
  at('/marks', marks('/marks'), { status: 500, body: 'no' });
  at('/leads', jobAt('/leads'), { status: 307, headers: { location: 'https://shop.example.net/take' } });
  // The words of a receipt stand there before anything was sent, and after it nothing else comes.
  const early = '<p>Thank you, we have received your application.</p>';
  at('/early', `${early}${jobAt('/early')}`, page(`${early}<p>Our newest offers</p>`));
  // The name brings a question that nobody has seen.
  at(
    '/reveals',
    `${jobAt('/reveals')}<script>const form = document.forms[0];
      form.who.addEventListener('input', () => { if (!form.ref) ${adds('<label>Who sent you? <input name=ref required></label>')} })</script>`,
  );
  // A field that empties itself as soon as it has a file, as pages do that send one at once.
  at(
    '/uploads',
    `<form method=post action="/uploads/sent">${FREE}<label>Full name <input name=who autocomplete=name required></label>
      <label>Deck <input type=file accept=".pdf" id=deck required></label><button>Submit application</button></form>
      <script>deck.addEventListener('change', () => { if (deck.files.length === 0) return;
        fetch('/uploads/file', { method: 'POST', body: deck.files[0] }); deck.value = '' })</script>`,
  );
  web.set(`${HOST}/uploads/file`, { body: 'ok' });
}
