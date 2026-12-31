import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { VaultEnvelope, VaultWrap } from '@xinu/proto';
import { NEW_PASSWORD } from '../../src/errands/sources.ts';
import {
  fillsForm,
  formCard,
  formState,
  goes,
  goesThrough,
  inOrder,
  lastIn,
  signsForm,
} from '../support/form-owner.ts';
import { until } from '../support/model-lab.ts';
import { FORMS, type PlayedForms, type PlayedSite, playedForms, sends } from '../support/played-forms.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere } from '../vault/catch-lab.ts';

/** An account that the owner orders is made, by one sheet and with a password that nobody but the vault has. */
const AT = `${FORMS}/join`;
const [MAIL, OWN] = ['robin@lark.example', 'the-Password-of-before-7'];
const ORDER = 'Sign me up for the museum’s newsletter account';
const JOINS: PlayedSite = {
  pages: [
    {
      text: 'Join the museum',
      fields: [
        { ref: 'e1', label: 'Email', type: 'email' },
        { ref: 'e2', label: 'Password', type: 'password', token: 'new-password' },
        { ref: 'e4', label: 'Repeat password', type: 'password', token: 'new-password' },
      ],
      controls: [sends('e3', 'Create account', '/joined')],
    },
    { text: 'Your account has been created.', fields: [], controls: [] },
  ],
  press: () => ({ page: 1, status: 200 }),
};

type Do = ReturnType<typeof goesThrough>[number];
interface Login {
  user?: string;
  password?: string;
}
/** What the vault holds of this site, as its own Mac opens it. */
const loginsIn = (d: WholeDaemon): Login[] =>
  d
    .rows('SELECT envelope, host_wrap FROM vault_versions ORDER BY rowid')
    .map((r) =>
      d.mac.vault.read(
        JSON.parse(String(r['envelope'])) as VaultEnvelope,
        JSON.parse(String(r['host_wrap'])) as VaultWrap,
      ),
    );

async function signsUp(
  t: TestContext,
  {
    site = JOINS,
    turns = goesThrough(AT),
  }: { site?: PlayedSite; turns?: ReturnType<typeof goesThrough> } = {},
): Promise<{ d: WholeDaemon; forms: PlayedForms; talk: string }> {
  const now: { d?: WholeDaemon } = {};
  const d = await wholeDaemon(
    t,
    inOrder(() => now.d ?? assert.fail('it has not started'), turns),
    { forms: true },
  );
  now.d = d;
  const forms = playedForms({ [AT]: site });
  assert.equal(await d.host.need('errands'), 'ready');
  Object.assign(d.host.port('browser'), forms.browser);
  const talk = await d.thread();
  assert.equal(await d.ask(talk, ORDER), 'needs_owner', d.lines.slice(-12).join(''));
  return { d, forms, talk };
}

test('account.made: the owner orders an account, signs one sheet, and finds its password in the vault', async (t) => {
  const { d, forms, talk } = await signsUp(t);
  // They have a login of this site already, which stays as it is.
  await d.host
    .port('newLogins')
    .keep({ space: 'personal', threadId: talk, origin: FORMS, user: MAIL, password: OWN });

  const { record, gaps } = formCard(d, talk).body;
  assert.deepEqual(
    gaps.map((g) => g.label),
    ['Email'],
    'nobody is asked for a password',
  );
  assert.deepEqual(
    record?.lines.map((l) => [l.label, l.shown, l.source.kind, l.held]),
    ['Password', 'Repeat password'].map((label) => [label, NEW_PASSWORD, 'new_password', true]),
  );
  assert.equal(record?.obligation, 'none');

  const kept: number[] = [];
  const typed: string[] = [];
  const { press } = forms.browser;
  forms.browser.press = (l, snapshotId, act, o) => {
    if (act.kind === 'type' && act.ref !== 'e1') {
      kept.push(loginsIn(d).length);
      typed.push(`${act.ref} ${act.text}`);
    }
    return press(l, snapshotId, act, o);
  };
  Object.assign(d.host.port('browser'), forms.browser);
  const id = await fillsForm(d, talk, { Email: MAIL });
  await signsForm(d, talk);
  await until('the account is made', () => formState(d, id) === 'accepted').catch((e: unknown) =>
    assert.fail(`${String(e)} it is ${formState(d, id)}\n${d.lines.slice(-14).join('')}`),
  );
  const [sent, ...more] = forms.sent;
  assert.deepEqual(more, [], 'one press');
  const [mail, password = '', again] = sent?.values ?? [];
  assert.equal(mail, MAIL);
  assert.equal(password, again);
  assert.deepEqual(typed, [`e2 ${password}`, `e4 ${password}`]);
  assert.ok(password.length >= 8 && password !== OWN);
  assert.deepEqual(kept, [2, 2], 'the vault had it before the page');
  assert.deepEqual(
    loginsIn(d).map(({ user, password: p }) => [user, p]),
    [
      [MAIL, OWN],
      [MAIL, password],
    ],
  );
  assert.deepEqual(
    d.rows('SELECT kind, version, space, places FROM vault_items').map((r) => ({ ...r })),
    [1, 1].map((version) => ({
      ...{
        kind: 'login',
        version,
        space: 'personal',
        places: JSON.stringify([{ kind: 'site', origin: FORMS }]),
      },
    })),
  );
  // What they typed is offered to them for the next form, and that is no question about this one.
  assert.deepEqual(d.rows("SELECT 1 FROM cards WHERE state = 'open' AND kind <> 'proposal'"), []);

  // It stands nowhere else: not in a row, a card, the log, or a request to a model.
  for (const [where, held] of await everywhere(d)) assert.ok(!held.includes(password), where);
  assert.ok(!JSON.stringify(d.server.calls()).includes(password));
});

test('account.no_vault: without the vault nothing is typed that nobody could find again, and nothing is sent', async (t) => {
  const { d, forms, talk } = await signsUp(t);
  const typed: string[] = [];
  const { press } = forms.browser;
  forms.browser.press = (l, snapshotId, act, o) => {
    if (act.kind === 'type') typed.push(act.ref);
    return press(l, snapshotId, act, o);
  };
  Object.assign(d.host.port('browser'), forms.browser);
  const id = await fillsForm(d, talk, { Email: MAIL });
  d.mac.vault.seal = () => {
    throw new Error('the vault is closed');
  };
  await signsForm(d, talk);
  await until('the run is over', () => d.rows("SELECT 1 FROM runs WHERE state = 'running'").length === 0);
  assert.deepEqual(
    typed.filter((ref) => ref !== 'e1'),
    [],
    'no key was pressed in a field for a password',
  );
  assert.deepEqual(forms.sent, []);
  assert.deepEqual(d.rows('SELECT 1 FROM vault_items'), []);
  assert.notEqual(formState(d, id), 'accepted');
});

const NO_THEN_YES = (): PlayedSite => {
  let n = 0;
  return { ...JOINS, press: () => (++n === 1 ? { page: 0, status: 422 } : { page: 1, status: 200 }) };
};
/** The site has said no to the first address, and the owner has signed for another one. Gives the id of the form. */
async function givesOther(d: WholeDaemon, forms: PlayedForms, talk: string, other: string): Promise<string> {
  const id = await fillsForm(d, talk, { Email: MAIL });
  await signsForm(d, talk);
  await until('the site has said no', () => formState(d, id) === 'waiting_owner' && forms.sent.length === 1);
  const { id: card, body } = formCard(d, talk);
  await d.phone.change('POST', `/cards/${card}/answer`, {
    answer: {
      ...{ kind: 'edit', rev: body.record?.rev ?? 0, submit: true },
      values: [{ field: mailField(d, talk), text: other }],
    },
  });
  await signsForm(d, talk);
  await until('the account is made', () => formState(d, id) === 'accepted').catch((e: unknown) =>
    assert.fail(`${String(e)} it is ${formState(d, id)}\n${d.lines.slice(-14).join('')}`),
  );
  return id;
}
const mailField = (d: WholeDaemon, talk: string): string =>
  formCard(d, talk).body.record?.lines.find((l) => l.label === 'Email')?.field ??
  assert.fail('it has no line');
/** Each address has a password of its own: what the site got with it, and the vault has it by that address. */
function eachItsOwn(d: WholeDaemon, forms: PlayedForms, other: string): void {
  const [first, last] = [forms.sent.at(0)?.values ?? [], forms.sent.at(-1)?.values ?? []];
  assert.deepEqual([first[0], last[0], forms.sent.length], [MAIL, other, 2]);
  assert.deepEqual([first[1], last[1]], [first[2], last[2]]);
  assert.notEqual(first[1], last[1], 'the one of the first address is not used again');
  assert.deepEqual(
    loginsIn(d).map(({ user, password }) => [user, password]),
    [
      [MAIL, first[1]],
      [other, last[1]],
    ],
  );
}

test('account.other_address: after a no of the site the owner gives another address, and the vault has the login by that one', async (t) => {
  const OTHER = 'heron@lark.example';
  const [open, ask, fill, submit, end] = goesThrough(AT) as [Do, Do, Do, Do, Do];
  const { d, forms, talk } = await signsUp(t, {
    site: NO_THEN_YES(),
    turns: [open, ask, fill, submit, ask, fill, submit, end],
  });
  await givesOther(d, forms, talk, OTHER);
  eachItsOwn(d, forms, OTHER);
});

test('account.by_hand: another address that is typed in by a gesture ends the password of the first one as well', async (t) => {
  const OTHER = 'heron@lark.example';
  const [open, ask, fill, submit, end] = goesThrough(AT) as [Do, Do, Do, Do, Do];
  const now: { d?: WholeDaemon; talk?: string } = {};
  const types: Do = goes('operate', (seen) => ({
    ...{ field: mailField(now.d ?? assert.fail(), now.talk ?? assert.fail()), gesture: 'type_line' },
    snapshotId: lastIn(seen, 'snapshotId'),
  }));
  const { d, forms, talk } = await signsUp(t, {
    site: NO_THEN_YES(),
    turns: [open, ask, fill, submit, ask, types, submit, fill, submit, end],
  });
  Object.assign(now, { d, talk });
  await givesOther(d, forms, talk, OTHER);
  assert.match(JSON.stringify(d.server.calls()), /does not hold what is on the sheet/);
  eachItsOwn(d, forms, OTHER);
});
