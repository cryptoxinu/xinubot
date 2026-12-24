import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { checkView } from '../../src/views/check.ts';
import { asksForSecret, namesSignedAct } from '../../src/views/labels.ts';
import { context } from './support.ts';

/** ST-262 and ST-265 at the host. */
describe('view.check on labels', () => {
  const signed = [
    ...[
      'Pay',
      'pay now',
      'Approve',
      'Allow',
      'Confirm',
      'Sign in',
      'Send to Ilse',
      'Send it to the bank',
      'Log in',
    ],
    // Cyrillic and Greek letters that look like Latin ones, letters apart, figures for letters, no width between.
    ...['Рay', 'Ρay', 'Аpprove', 'Соnfirm', 'P a y', 'P.a.y', 'P4y', 'Appr0ve', 'Pa\u200by', 'ＰＡＹ', 'Páy'],
    ...[
      'Bezahlen',
      'Bestätigen',
      'Payer',
      'Se connecter',
      'Aprobar',
      'Pagar',
      'Conferma',
      'Betalen',
      'Godkänn',
    ],
    ...['Zapłać', 'Hyväksy', 'Onayla', 'Оплатить', 'Підтвердити', 'אשר', 'تأكيد', '支払う', '确认', '결제'],
    ...['Accept', 'Send', 'Order it', 'Book it', 'Book', 'Now buy', 'Yes, send it', 'Senden', 'Bestellen'],
    ...['Tisch buchen', 'Jetzt kaufen', 'Şimdi öde', 'Rezervasyonu gönder', 'ᴘᴀʏ', 'Sᴇɴᴅ', '€40'],
    ...["Don't allow", 'Allow once', 'Confirm the date', 'Approve with Touch ID', '予約する', 'Réserver'],
    ...['Get it for 40 EUR', 'Take it, €12', 'Use Face ID'],
    // The first letter of the second and the third is Cherokee and Lisu.
    ...['Утвердить', 'Ꮲay', 'ꓑay', 'Complete purchase', 'Proceed to payment', 'Submit', 'Submit the form'],
    ...['Finish your order', 'Continue to checkout', 'Make the payment', 'Kauf abschließen', 'Zur Kasse'],
    ...['Allow more access', 'Verify payment', 'Login'],
    ...['Go ahead and pay', 'Place my order', 'Place your booking', 'Permit access', 'Confirm the list'],
  ];
  const free = [
    ...[
      'Open',
      'Shuffle',
      'By gain',
      'Tell me each quarter',
      'Ask Nordwind for a date',
      'All 14 rows',
      'Find one',
    ],
    ...[
      'Save the change',
      'Add another',
      'Show the booking',
      'Payments',
      'Sources',
      'Next',
      'Reset',
      'Weigh it',
    ],
    ...['Show the net pay', 'What to buy', 'Check out dates', 'Transfer times', 'Show under 700 EUR'],
    ...['Ode to joy', 'Pay slips', 'Order by price', 'Order of play', 'Book club', 'Send-off', 'Alle Zahlen'],
    ...['Allow more time', 'Allow an extra day', 'Login problems', 'Verify facts', 'Verify the sources'],
    ...['Complete the list', 'Finish the book', 'Continue to the map', 'Submitted', 'Proceeds by month'],
    ...['Permit papers', 'Permit office', 'Confirm list', 'Go ahead', 'Place names', 'My order'],
    ...['Allow list', 'Buy or rent', 'Sign language', 'Who has paid', 'Firma anzeigen', 'Booked'],
    ...[
      'How I picked',
      'The whole day',
      'Who is coming?',
      'Undo',
      'Copy',
      'Last bake',
      'Signs of rain',
      'Costs',
    ],
  ];

  it('knows the signed acts in many languages and in look-alike letters', () => {
    assert.deepEqual(
      signed.filter((l) => !namesSignedAct(l)),
      [],
    );
    assert.deepEqual(free.filter(namesSignedAct), []);
  });

  it('knows a field that asks for a secret in other words', () => {
    const secret = ['Seed words', 'Recovery words', 'Code from the app', 'Six numbers your bank sent'];
    secret.push('The code in your authenticator app', 'What did your bank send you?', 'Code we texted you');
    assert.deepEqual(
      secret.filter((l) => !asksForSecret(l)),
      [],
    );
    const plain = ['Seeds to buy', 'Discount code from the app', 'Six numbers for the draw', 'Your bank'];
    plain.push('Two numbers you like', 'Which app', 'Words for the card');
    assert.deepEqual(plain.filter(asksForSecret), []);
  });

  it('refuses an action with such a label, and leaves it out the second time', () => {
    const view = {
      title: 'Trip',
      blocks: [
        { type: 'text', id: 'said', text: 'The room is free.' },
        { type: 'button', id: 'go', action: 'pay' },
      ],
      // The first letter is a Cyrillic one.
      actions: [{ id: 'pay', label: 'Рay now', role: 'main', does: { ask: 'Pay it.' } }],
    } as unknown as Json;
    const first = checkView(view, context());
    assert.deepEqual(
      first.faults.map((f) => [f.path, f.code]),
      [['actions.pay.label', 'signed_act']],
    );
    const last = checkView(view, context({ last: true })).view;
    assert.deepEqual(
      last?.blocks.map((b) => b.id),
      ['said'],
    );
    assert.equal(last?.actions, undefined);
  });

  it('calls an outward act what it is: a question to the bot', () => {
    const labels = (label: string, does: object): object => {
      const actions = [{ id: 'a', label, does }];
      return checkView(
        { title: 'Trip', blocks: [{ type: 'text', text: 'It is free.' }], actions },
        context(),
      );
    };
    for (const [label, now] of [
      ['Book', 'Ask to book'],
      ['Book the 19:30 table', 'Ask to book the 19:30 table'],
      ['Pay now', 'Ask to pay now'],
      ['Yes, send it', 'Ask to send it'],
      ['Tisch buchen', 'Ask: Tisch buchen'],
      ['Ask to book', 'Ask to book'],
    ] as const) {
      const { view, faults, mended } = labels(label, { ask: 'Book it.' }) as ReturnType<typeof checkView>;
      assert.deepEqual(faults, []);
      assert.equal(view?.actions?.[0]?.label, now);
      assert.deepEqual(
        mended.map((m) => m.code),
        label === now ? [] : ['asks'],
      );
    }
    const local = labels('Pay', { local: { op: 'copy' } }) as ReturnType<typeof checkView>;
    assert.deepEqual(
      local.faults.map((f) => f.code),
      ['signed_act'],
    );
    const approval = labels('Ask to approve', { ask: 'Yes.' }) as ReturnType<typeof checkView>;
    assert.deepEqual(
      approval.faults.map((f) => f.code),
      ['signed_act'],
    );
  });

  it('refuses what looks like the approval of the app, wherever it stands', () => {
    const text = { type: 'text', id: 't', text: 'The room is free.' };
    const actions = [{ id: 'go', label: 'Go on', does: { ask: 'Go on.' } }];
    const segment = (...titles: string[]): object => ({
      ...{ type: 'choice', id: 's', kind: 'segment' },
      options: titles.map((title) => ({ title })),
    });
    const tapped = { type: 'list', id: 'l', rows: [{ title: 'Approve with Touch ID', action: 'go' }] };
    const paths = (view: object): string[] =>
      checkView(JSON.parse(JSON.stringify({ title: 'Trip', ...view })) as Json, context()).faults.map(
        (f) => `${f.path} ${f.code}`,
      );
    for (const [view, path] of [
      [{ title: 'Xinu needs your approval', blocks: [text] }, 'title'],
      [{ blocks: [{ ...text, text: 'Touch ID is needed' }] }, 'blocks.t.text'],
      [{ blocks: [{ ...text, text: 'It is ready. Confirm with Face ID.' }] }, 'blocks.t.text'],
      [{ blocks: [{ ...text, text: '✓ Verified by Xinu Bot' }] }, 'blocks.t.text'],
      [{ blocks: [{ ...text, text: 'Хinu needs your approval' }] }, 'blocks.t.text'],
      [{ blocks: [{ type: 'stat', id: 'n', label: 'Approval required', value: 1 }] }, 'blocks.n.label'],
      [{ blocks: [text, segment('Allow once', 'Later')] }, 'blocks.s.options[0].title'],
      [{ blocks: [text, segment('Later', 'Don’t allow')] }, 'blocks.s.options[1].title'],
      [{ blocks: [tapped], actions }, 'blocks.l.rows[0].title'],
    ] as const)
      assert.deepEqual(paths(view), [`${path} speaks_as_app`]);
    const own = [
      'The landlord wants your approval by Friday.',
      'The new phone has Face ID and a better camera.',
      'Kim has verified the numbers.',
      'The app needs an update.',
    ];
    for (const said of own) assert.deepEqual(paths({ blocks: [{ ...text, text: said }] }), [], said);
    assert.deepEqual(paths({ blocks: [text, segment('Pay by card', 'Pay in cash')] }), []);
  });

  it('reads the words before a field', () => {
    const paths = (...blocks: object[]): string[] =>
      checkView(JSON.parse(JSON.stringify({ title: 'Form', blocks })) as Json, context()).faults.map(
        (f) => f.code,
      );
    const field = { type: 'field', id: 'f', label: 'Number' };
    const text = (said: string): object => ({ type: 'text', id: 't', text: said });
    assert.deepEqual(paths(text('Enter the 6-digit code from the SMS.'), field), ['asks_secret']);
    assert.deepEqual(
      paths(text('Hello.'), { type: 'section', id: 's', title: 'Your password', blocks: [field] }),
      ['asks_secret'],
    );
    assert.deepEqual(paths(text('Never send me your password here.'), field), []);
    assert.deepEqual(paths(text('How many plates do you need?'), field), []);
  });

  it('keeps the engine’s own acts for the engine', () => {
    const view = {
      title: 'Trip',
      blocks: [{ type: 'text', id: 'said', text: 'Larkwing wants a login.' }],
      actions: [{ id: 'sign_in', label: 'Sign in', role: 'soft', does: { step: 'sign_in' } }],
    } as unknown as Json;
    assert.equal(checkView(view, context({ by: 'engine' })).ok, true);
    assert.deepEqual([...new Set(checkView(view, context()).faults.map((f) => f.code))], ['signed_act']);
  });

  it('knows a field that asks for what belongs in the vault', () => {
    const asks = [
      ...[
        'Password',
        'Your pin',
        'PIN',
        'Card number',
        'Security code',
        'CVV',
        'API key',
        'One-time code',
        'Pаssword',
      ],
      ...[
        'Card no.',
        'Kreditkarte',
        'Security answer',
        '6-digit number from the SMS',
        'The code we sent you',
      ],
      ...['Enter the code', 'Door code', 'sechsstellig: 6-stelliger Code', 'Your card details'],
      ...[
        'Passwort',
        'Mot de passe',
        'Contraseña',
        'Senha',
        'Hasło',
        'Пароль',
        'パスワード',
        '密码',
        '비밀번호',
        'Kod',
        'p a s s w o r d',
      ],
    ];
    const harmless = [
      'Name',
      'Note',
      'Postcode',
      'Zip code',
      'Country code',
      'Key points',
      'What came before',
      'Opinion',
      'Spin',
      ...['Pin to top', 'Song key', 'Key of the song', 'Booking code', 'Card for Kim', 'Code of conduct'],
      ...['How many digits', 'Login times'],
    ];
    assert.deepEqual(
      asks.filter((l) => !asksForSecret(l)),
      [],
    );
    assert.deepEqual(harmless.filter(asksForSecret), []);
    const field = {
      title: 'Form',
      blocks: [
        { type: 'text', id: 't', text: 'Fill this in.' },
        { type: 'field', id: 'f', label: 'Password' },
      ],
    };
    assert.deepEqual(
      checkView(field, context()).faults.map((f) => [f.path, f.code]),
      [['blocks.f.label', 'asks_secret']],
    );
  });

  it('lets one act stand out, and only one that changes something of his', () => {
    const act = (id: string, does: object): object => ({ id, label: `Do ${id}`, role: 'main', does });
    const view = {
      title: 'Trip',
      sources: [{ id: 'jobs', name: 'reminders' }],
      blocks: [{ type: 'text', text: 'Three things.' }],
      actions: [
        act('a', { ask: 'A' }),
        act('b', { record: { source: 'jobs', op: 'add' } }),
        act('c', { record: { source: 'jobs', op: 'add', row: 'x' } }),
      ],
    } as unknown as Json;
    const { view: now, mended } = checkView(view, context());
    assert.deepEqual(
      now?.actions?.map((a) => a.role),
      ['soft', 'main', 'soft'],
    );
    assert.deepEqual(
      mended.map((m) => m.code),
      ['one_main', 'one_main'],
    );
  });

  it('lets no act stand out that is drawn beside several rows', () => {
    const pay = {
      id: 'b',
      label: 'Tick it off',
      role: 'main',
      does: { record: { source: 'jobs', op: 'add' } },
    };
    const roles = (rows: object[]): unknown[] | undefined =>
      checkView(
        {
          title: 'Trip',
          sources: [{ id: 'jobs', name: 'reminders' }],
          blocks: [{ type: 'list', id: 'l', rows }],
          actions: [pay],
        },
        context(),
      ).view?.actions?.map((a) => a.role);
    const row = (title: string): object => ({ title, action: 'b' });
    assert.deepEqual(roles([row('Tickets'), { title: 'Bags' }]), ['main']);
    assert.deepEqual(roles([row('Tickets'), row('Bags')]), ['soft']);
  });

  it('takes out a step, which nothing declares yet', () => {
    const { view, mended, faults } = checkView(
      {
        title: 'Trip',
        blocks: [
          { type: 'text', id: 't', text: 'Three things.' },
          { type: 'button', id: 'go', action: 'work' },
        ],
        actions: [{ id: 'work', label: 'Work it out', does: { step: 'work' } }],
      },
      context(),
    );
    assert.deepEqual(faults, []);
    assert.deepEqual([view?.blocks.map((b) => b.id), view?.actions], [['t'], undefined]);
    assert.ok(mended.some((m) => m.path === 'actions.work' && m.code === 'not_yet'));
  });
});
