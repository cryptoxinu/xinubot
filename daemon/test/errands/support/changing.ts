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
  swapped: "form.plan.value = 'gold'",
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
  window: ['<script>document.forms[0].target = "_blank"</script>', /another window/],
  forms: [
    `</form><form method=post action=/other>${Array.from({ length: 6 }, (_, i) => `<label>Other ${i} <input name=o${i}></label>`).join('')}<button>Send</button>`,
    /two forms/,
  ],
  frame: ['<iframe src="https://shop.example.net/part" title=More></iframe>', /a frame of another site/],
  fires: [
    '<div role=checkbox tabindex=0 aria-checked=false aria-required=true onclick="this.closest(\'form\').requestSubmit()"><button type=submit role=checkbox aria-checked=false aria-required=true>I agree</button></div>',
    /a click on it would send/,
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
      `${jobAt(`/button/${name}`).replace('<button>', '<input type=hidden name=plan value=free><button>')}<script>const form = document.forms[0]; let done = false;
        form.querySelector('button').addEventListener('mouseenter', () => {
          if (done || form.who.value === '') return; done = true; ${does} })</script>`,
    );
  web.set(`${HOST}/elsewhere`, THANKS);
  for (const [name, [more]] of Object.entries(UNTOLD))
    at(`/untold/${name}`, jobAt(`/untold/${name}`).replace('<button>', `${more}<button>`));
  const others = Array.from(
    { length: 21 },
    (_, i) => `<button formaction="https://s${i}.example.net/x">Send to ${i}</button>`,
  ).join('');
  at('/untold/many', jobAt('/untold/many').replace('</form>', `${others}</form>`));

  web.set('shop.example.net/part', page('<form><label>Money raised <input name=raised></label></form>'));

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
  // The same, and it says the name of the file that it has taken.
  at(
    '/drop',
    `<form method=post action="/drop/sent">${FREE}<label>Full name <input name=who autocomplete=name required></label>
      <label>Deck <input type=file accept=".pdf" id=deck></label><p id=has></p><button>Submit application</button></form>
      <script>deck.addEventListener('change', () => { if (deck.files.length === 0) return;
        has.textContent = 'Taken: ' + deck.files[0].name;
        fetch('/uploads/file', { method: 'POST', body: deck.files[0] }); deck.value = '' })</script>`,
  );
  // It sends itself as soon as the mail address stands there.
  at(
    '/eager',
    `${jobAt('/eager')}<script>const form = document.forms[0];
      form.mail.addEventListener('change', () => form.requestSubmit()); form.mail.addEventListener('input', () => form.submit())</script>`,
  );
  // At the press it goes to a site that no sheet has named.
  at(
    '/away',
    `${jobAt('/away')}<script>document.forms[0].addEventListener('submit', (e) => { e.target.action = 'https://shop.example.net/take' })</script>`,
  );
  // A notice lies over the button.
  at(
    '/covered',
    `${jobAt('/covered')}<div style="position:fixed;inset:0;background:#fff8" id=over></div>
      <script>over.style.display = 'none'; document.forms[0].who.addEventListener('input', () => { over.style.display = 'block' })</script>`,
  );
  // It says at the button that somebody else works in it now.
  at(
    '/taken',
    `${jobAt('/taken')}<script>const form = document.forms[0]; form.querySelector('button').addEventListener('mouseenter', () => {
      if (form.who.value === '') return; const x = new XMLHttpRequest(); x.open('GET', '/taken/now', false); x.send() })</script>`,
  );
  // "Next" is answered, and the page says nothing of it.
  web.set(
    `${HOST}/mute`,
    page(`<p>Step 1 of 3</p><form method=post onsubmit="event.preventDefault(); fetch('/mute/sent', { method: 'POST', body: new URLSearchParams(new FormData(this)) })">
      ${FREE}<label>Full name <input name=who autocomplete=name required></label><button>Next</button></form>`),
  );
  web.set(`${HOST}/mute/sent`, { body: 'ok' });
  // A second copy of the mail address, and a sign that is made anew for each visit.
  let visits = 0;
  web.set(`${HOST}/copies`, () =>
    page(
      `${jobAt('/copies').replace('<button>', `<input type=hidden name=csrf_token value=k${++visits}><input type=hidden name=copy><button>`)}
        <script>const form = document.forms[0]; form.mail.addEventListener('input', () => { form.copy.value = form.mail.value })</script>`,
    ),
  );
  web.set(`${HOST}/copies/sent`, THANKS);
}
