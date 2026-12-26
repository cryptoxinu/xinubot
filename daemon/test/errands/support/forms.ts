import type { Answer, FixtureWeb } from '../../support/fixture-web.ts';

/** Invented forms on invented sites. Each lies at an address of its own, and what is sent to it is counted by the web. */
export const SITE = 'https://www.example.com';
export const HOST = 'www.example.com';

const html = (title: string, body: string): Answer => ({
  body: `<title>${title}</title><h1>${title}</h1>${body}`,
});
export const THANKS = html('Received', '<p>Thank you for your application. Reference number: AB-20417</p>');

/** One page with what most of them ask for: known details, a question of its own, a box of terms and one of mail. */
export const JOB = `<form method=post action="/apply/sent">
  <label>Full name <input name=who autocomplete=name required></label>
  <label>Email <input name=mail type=email autocomplete=email required></label>
  <label>Why do you want to work here? <textarea name=why required maxlength=300></textarea></label>
  <label>Start <select name=start><option value="">Please choose</option><option value=now>At once</option><option value=may>In May</option></select></label>
  <label><input type=checkbox name=terms required> I accept the terms</label>
  <label><input type=checkbox name=news checked> Send me the newsletter</label>
  <button>Submit application</button></form>`;

const stepPage = (n: number, fields: string, next: string, word: string): Answer =>
  html(
    `Step ${n} of 3`,
    `<p>Step ${n} of 3</p><form method=post action="${next}">${fields}<button>${word}</button></form>`,
  );
const field = (label: string, name: string, more = ''): string =>
  `<label>${label} <input name=${name} ${more} required></label>`;

export function laysForms(web: FixtureWeb): void {
  const at = (path: string, answer: Parameters<FixtureWeb['set']>[1]): void =>
    web.set(`${HOST}${path}`, answer);
  at('/apply', html('Apply at Larkwing', JOB));
  at('/apply/sent', THANKS);

  // The answer to the press says nothing, asks to sign in, or refuses.
  for (const [name, after] of [
    ['quiet', html('Welcome', '<p>Our newest offers</p>')],
    [
      'login',
      html(
        'Sign in',
        '<form><label>Password <input type=password name=p></label><button>Sign in</button></form>',
      ),
    ],
    ['broken', { ...html('Error', '<p>Something went wrong</p>'), status: 500 }],
    ['refused', { ...html('No', '<p>Not accepted</p>'), status: 422 }],
  ] as const) {
    at(`/${name}`, html('Request', JOB.replace('/apply/sent', `/${name}/sent`)));
    at(`/${name}/sent`, after);
  }

  // Three pages, one after the other, of which the later ones ask only for a detail that is known.
  at('/steps', stepPage(1, field('Full name', 'who', 'autocomplete=name'), '/steps/2', 'Next'));
  at('/steps/2', stepPage(2, field('Email', 'mail', 'type=email autocomplete=email'), '/steps/3', 'Next'));
  at('/steps/3', stepPage(3, '<label>Note <input name=note></label>', '/steps/sent', 'Submit'));
  at('/steps/sent', THANKS);
  // The same, but the second page asks something that nobody has seen.
  at('/asks', stepPage(1, field('Full name', 'who', 'autocomplete=name'), '/asks/2', 'Next'));
  at('/asks/2', stepPage(2, field('What is your salary?', 'pay'), '/asks/3', 'Next'));
  at('/asks/3', stepPage(3, '<label>Note <input name=note></label>', '/asks/sent', 'Submit'));
  at('/asks/sent', THANKS);

  // "Continue" without a word of what follows: it sends.
  at(
    '/unclear',
    html('Request', JOB.replace('Submit application', 'Continue').replace('/apply/sent', '/unclear/sent')),
  );
  at('/unclear/sent', THANKS);
  // An order, and a booking that costs nothing.
  at(
    '/order',
    html(
      'Order',
      JOB.replace('Submit application', 'Order now, 20 EUR').replace('/apply/sent', '/order/sent'),
    ),
  );
  at('/order/sent', THANKS);
  for (const [name, says] of [
    ['book', 'The visit is free of charge.'],
    ['deposit', 'A deposit of 20 EUR is charged.'],
  ] as const) {
    const visit = `${field('Full name', 'who', 'autocomplete=name')}<p>${says}</p><button>Reserve</button>`;
    at(`/${name}`, html('Visit', `<form method=post action="/${name}/sent">${visit}</form>`));
    at(`/${name}/sent`, THANKS);
  }
  // It changes a field by itself a moment after it was typed.
  at(
    '/resets',
    html(
      'Request',
      `${JOB.replace('/apply/sent', '/resets/sent')}<script>
        document.querySelector('[name=who]').addEventListener('input', (e) => { const f = e.target;
          setTimeout(() => { f.value = 'Somebody Else' }, 0) })</script>`,
    ),
  );
  at('/resets/sent', THANKS);
}
