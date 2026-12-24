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
    ...['Get it for 40 EUR', 'Take it, €12', 'Use Face ID'],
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

  it('refuses an action with such a label, and leaves it out the second time', () => {
    const view = {
      title: 'Trip',
      blocks: [
        { type: 'text', id: 'said', text: 'The room is free.' },
        { type: 'button', id: 'go', action: 'pay' },
      ],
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
        act('c', { step: 'plan' }),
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
});
