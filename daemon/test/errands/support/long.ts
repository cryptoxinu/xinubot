import type { FixtureWeb } from '../../support/fixture-web.ts';
import { FREE, HOST, THANKS } from './forms.ts';

/** Where the check for people comes from, as a site takes it in from somebody else. */
export const CHECK = 'challenges.cloudflare.com';

const NAME = '<label>Full name <input name=who autocomplete=name required></label>';
const MAIL = '<label>Email <input name=mail type=email autocomplete=email required></label>';

/** Forms that are long, that end with a check for people, or that say nothing after the last press. */
export function laysLong(web: FixtureWeb): void {
  const at = (path: string, body: string): void =>
    web.set(`${HOST}${path}`, { body: `<title>Request</title><h1>Request</h1>${body}` });
  const step = (n: number, fields: string, next: string, word = 'Next'): void =>
    at(
      n === 1 ? '/programme' : `/programme/${n}`,
      `<p>Step ${n} of 4</p>${FREE}<form method=post enctype="multipart/form-data" action="${next}">${fields}<button>${word}</button></form>`,
    );
  // The name brings a question that nobody has seen, and the last page takes no file as large as we would.
  step(
    1,
    `${NAME}<script>const form = document.forms[0];
      form.who.addEventListener('input', () => { if (!form.mail) form.who.parentElement.insertAdjacentHTML('afterend', '${MAIL}') })</script>`,
    '/programme/2',
  );
  step(2, '<label>Team name <input name=team></label>', '/programme/3');
  step(3, '<label>Anything else? <textarea name=note></textarea></label>', '/programme/4');
  step(
    4,
    '<label>Deck (PDF, up to 10 MB) <input type=file name=deck accept=".pdf" required></label>',
    '/programme/sent',
    'Submit application',
  );
  web.set(`${HOST}/programme/sent`, THANKS);

  at(
    '/registry',
    `<form method=post action="/registry/sent">${FREE}${NAME}${MAIL}
      <iframe title=Check src="https://${CHECK}/turnstile/x"></iframe>
      <input type=hidden name=cf-turnstile-response><button>Request the extract</button></form>`,
  );
  web.set(`${HOST}/registry/sent`, THANKS);
  web.net.names.set(CHECK, ['45.20.0.1']);
  // Whatever touches it is told.
  web.set(`${CHECK}/turnstile/x`, {
    body: `<label><input type=checkbox> I am a person</label><script>
      for (const what of ['pointerdown', 'click', 'keydown', 'input'])
        addEventListener(what, () => { fetch('/touched', { method: 'POST' }) }, true)</script>`,
  });
  web.set(`${CHECK}/touched`, { body: 'ok' });

  at(
    '/carrier',
    `<form method=post action="/carrier/sent"><p>A complaint is free of charge.</p>${NAME}
      <label>What happened? <textarea name=what required></textarea></label><button>Submit complaint</button></form>`,
  );
  web.set(`${HOST}/carrier/sent`, { body: '' });

  at(
    '/portal',
    `<form method=post action="/portal/sent"><p>The newsletter is free of charge.</p>${MAIL}
      <label>Password <input name=word type=password autocomplete=new-password required></label>
      <label><input type=checkbox name=terms required> I accept the terms</label>
      <label><input type=checkbox name=partners checked> Send me offers of partners</label>
      <button>Create account</button></form>`,
  );
  web.set(`${HOST}/portal/sent`, { body: '<title>Welcome</title><p>Your account has been created.</p>' });
}
