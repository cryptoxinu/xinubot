import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { givenParts } from '../../src/prompt/parts.ts';
import { PASSWORD, SEALED, SOUL, TELLS, chipOf, homeLab, nowhere } from '../support/home-lab.ts';
import { gitIn } from '../support/real-git.ts';
import { until } from '../support/scripted-client.ts';
import { codeIs } from '../support/temp-store.ts';

const bySettled = codeIs('invalid_argument');

for (const route of ['/home/file', '/bots/primary/files'])
  test(`home.sealed: a value in a file that the owner writes goes to the vault, ${route}`, async (t) => {
    const x = await homeLab(t);
    const { commit } = await x.phone.call('GET', `/home/file?path=${encodeURIComponent(SOUL)}`);
    await x.phone.change('POST', route, { path: SOUL, text: TELLS, baseCommit: commit as string });
    assert.equal(await x.inForce(), SEALED);
    assert.equal(x.disk(), SEALED);
    assert.deepEqual(x.values(), [{ password: PASSWORD }]);
    const [line, more] = x.lines_();
    assert.equal(more, undefined);
    assert.equal(line?.body.text, 'I moved a password from Chief of staff’s notes to the vault.');
    nowhere(x, PASSWORD);
  });

test('home.put_back: Undo brings the words back, in force and on the disk, and they stay', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  assert.equal(await x.inForce(), TELLS);
  assert.equal(x.disk(), TELLS);
  assert.equal(x.lines_()[0]?.state, 'resolved');
  assert.deepEqual(x.rows("SELECT id FROM vault_items WHERE state <> 'removed'"), []);
  // Neither the next edit of the file nor the next look takes it again; another file is another place.
  await x.edit(`${TELLS}More.\n`);
  await x.look();
  assert.equal(await x.inForce(), `${TELLS}More.\n`);
  await x.edit(TELLS, 'bots/primary/notes/one.md');
  assert.match((await x.inForce('bots/primary/notes/one.md')) ?? '', /\[vault: /);
});

test('home.put_back: after ten minutes the line says what can be done with a file', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  const [line] = x.lines_();
  assert.ok(line !== undefined);
  x.host.store.tx((t) => t.prepare('UPDATE vault_takes SET created_at = created_at - 600001').run([]));
  await assert.rejects(x.undo(line), (e: Error) => {
    assert.match(e.message, /Open the file, write the words there again, and tap Undo/);
    assert.doesNotMatch(e.message, /Send the words/);
    return true;
  });
  assert.equal(await x.inForce(), SEALED);
  // It is so: the words written again make a new line, and its Undo brings them back.
  await x.edit(TELLS);
  const again = x.lines_().at(-1);
  assert.ok(again !== undefined && again.id !== line.id);
  await x.undo(again);
  assert.equal(await x.inForce(), TELLS);
});

test('home.forget: what goes from the vault leaves its place in the file marked', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  await x.phone.change('POST', `/vault/items/${chipOf(x.lines_()[0]).item}/forget`);
  assert.equal(await x.inForce(), SEALED.replace('[vault: Wi-Fi]', '[vault: removed]'));
  assert.deepEqual(x.rows('SELECT item_id FROM vault_files'), []);
});

test('home.by_hand: a value written with an editor is sealed at the next look, and the file asks without it', async (t) => {
  const x = await homeLab(t);
  const was = await x.inForce();
  x.write(TELLS);
  await x.look();
  assert.equal(x.disk(), SEALED);
  assert.equal(await x.inForce(), was, 'an edit by hand waits for the yes');
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  assert.equal(x.lines_()[0]?.body.text, 'I moved a password from Chief of staff’s notes to the vault.');
  assert.equal((await x.waiting()).length, 1);
  nowhere(x, PASSWORD);
  await x.look();
  assert.equal(x.lines_().length, 1, 'told once');

  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  assert.equal(x.disk(), TELLS);
  await x.look();
  assert.equal(x.disk(), TELLS, 'it stays as the owner wants it');
  assert.equal((await x.waiting()).length, 1);
});

test('home.by_hand: without Xinu Host the edit waits, nobody is asked, and no prompt holds it', async (t) => {
  const x = await homeLab(t);
  x.mac.exit();
  x.write(TELLS);
  await x.look();
  assert.equal(x.disk(), TELLS);
  assert.deepEqual([await x.waiting(), x.lines_()], [[], []]);
  assert.ok(!x.lines.join('').includes(PASSWORD));
});

test('home.by_hand: what could not be sealed is sealed at the next look', async (t) => {
  const x = await homeLab(t);
  const { vault } = x.mac;
  const seal = vault.seal.bind(vault);
  vault.seal = () => {
    vault.seal = seal;
    throw new Error('not now');
  };
  x.write(TELLS);
  await x.look();
  assert.deepEqual([x.disk(), await x.waiting()], [TELLS, []]);
  await x.look();
  assert.equal(x.disk(), SEALED);
  assert.equal(x.lines_().length, 1);
  nowhere(x, PASSWORD);
});

test('home.waits: after 15 minutes one notice for each file, gone when it is sealed', async (t) => {
  const x = await homeLab(t);
  const { vault } = x.mac;
  const seal = vault.seal.bind(vault);
  vault.seal = () => {
    throw new Error('not now');
  };
  const notices = (state: string): string[] =>
    x
      .rows(
        "SELECT json_extract(body, '$.text') AS text, json_extract(body, '$.code') AS code FROM cards WHERE state = ?",
        state,
      )
      .filter((c) => c['code'] === 'vault_waits')
      .map((c) => String(c['text']));
  let later = 0;
  const now = systemClock.now.bind(systemClock);
  t.mock.method(systemClock, 'now', () => now() + later);
  const OTHER = 'owner/PROFILE.md';
  x.write(TELLS);
  await x.look();
  later = 14 * 60_000;
  await x.look();
  assert.deepEqual(notices('open'), [], 'not yet');

  // Nobody looks on any more, and the daemon goes on trying.
  x.phone.presence('idle');
  await until(() => x.host.port('presence').active().length === 0, 'nobody looks on');
  later = 16 * 60_000;
  await x.look();
  await x.look();
  const [notice, more] = notices('open');
  assert.equal(more, undefined, 'told once');
  assert.match(notice ?? '', /^bots\/primary\/SOUL\.md holds something for the vault/);
  assert.ok(!JSON.stringify(x.rows('SELECT body FROM cards')).includes(PASSWORD));

  // Another file waits its own time.
  x.write(TELLS, OTHER);
  await x.look();
  assert.equal(notices('open').length, 1);
  later = 32 * 60_000;
  await x.look();
  assert.equal(notices('open').length, 2);

  vault.seal = seal;
  await x.look();
  assert.deepEqual([x.disk(), x.disk(OTHER)], [SEALED, SEALED]);
  assert.deepEqual([notices('open').length, notices('superseded').length], [0, 2]);
  nowhere(x, PASSWORD);
});

test('home.waits: a notice that was read does not come again, and one goes with the value', async (t) => {
  const x = await homeLab(t);
  x.mac.exit();
  const waits = (): Record<string, unknown>[] =>
    x.rows("SELECT id, state FROM cards WHERE json_extract(body, '$.code') = 'vault_waits' ORDER BY id");
  let later = 0;
  const now = systemClock.now.bind(systemClock);
  t.mock.method(systemClock, 'now', () => now() + later);
  const was = x.disk();
  x.write(TELLS);
  await x.look();
  later = 16 * 60_000;
  await x.look();
  const id = String(waits()[0]?.['id']);
  x.store.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: x.phone.id }));
  await x.look();
  assert.deepEqual(
    waits().map((c) => [c['id'], c['state']]),
    [[id, 'resolved']],
  );
  // The owner takes the value out by hand, and writes another one later: that is another wait.
  x.write(was);
  await x.look();
  x.write(TELLS);
  await x.look();
  later = 32 * 60_000;
  await x.look();
  assert.deepEqual(
    waits().map((c) => c['state']),
    ['resolved', 'open'],
  );
  x.write(was);
  await x.look();
  assert.deepEqual(
    waits().map((c) => c['state']),
    ['resolved', 'superseded'],
  );
});

test('home.not_written: an error after the seal takes the item back and leaves the file as it was', async (t) => {
  const x = await homeLab(t);
  const was = await x.inForce();
  const audit = x.host.port('audit');
  const append = audit.append.bind(audit);
  audit.append = () => {
    throw new Error('no room');
  };
  await assert.rejects(x.edit(TELLS));
  audit.append = append;
  assert.equal(await x.inForce(), was);
  assert.deepEqual(x.rows('SELECT id FROM vault_items'), []);
  assert.equal(x.mac.vault.forgets.length, 1);
  nowhere(x, PASSWORD);
});

test('home.history_stays: when the history cannot be written anew, the line says so', async (t) => {
  const x = await homeLab(t);
  x.write(TELLS);
  gitIn(x.home, 'add', '--', SOUL);
  gitIn(x.home, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'mine');
  const home = x.host.port('homeRepo');
  const rebuild = home.rebuildHistory.bind(home);
  home.rebuildHistory = () => Promise.reject(new Error('no room'));
  t.after(() => void (home.rebuildHistory = rebuild));
  await x.look();
  assert.equal(
    x.lines_()[0]?.body.text,
    'I moved a password from Chief of staff’s notes to the vault. An older commit in the history of home/ still holds it.',
  );
  assert.equal(x.disk(), SEALED);
});

test('home.commit_by_hand: the history is written anew without the value', async (t) => {
  const x = await homeLab(t);
  await x.edit('Brief.\n');
  x.write(TELLS);
  gitIn(x.home, 'add', '--', SOUL);
  gitIn(x.home, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'mine');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, 'I moved a password from Chief of staff’s notes to the vault.');
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  nowhere(x, PASSWORD);
  assert.equal((await x.waiting()).length, 1);
});

test('home.proposal: what the owner changes in a proposal is sealed, and a bot proposes no value', async (t) => {
  const x = await homeLab(t);
  x.write('Brief.\nKind.\n');
  await x.look();
  const [p] = await x.waiting();
  await x.phone.change('POST', `/proposals/${p?.['id'] as string}/resolve`, {
    decision: 'accept',
    editedText: TELLS,
  });
  assert.equal(await x.inForce(), SEALED);
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  nowhere(x, PASSWORD);
});

test('home.no_value: no writer but the owner puts one into a file', async (t) => {
  const x = await homeLab(t);
  const write = () =>
    x.store.tx((tx) =>
      x.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', files: [{ path: SOUL, text: TELLS }], origin: 'owner' },
        actor: { kind: 'system' },
      } as never),
    );
  assert.throws(write, bySettled);
  assert.throws(write, (e: Error) => !e.message.includes(PASSWORD));
});

test('home.settings: a stand-in in a file of settings leaves the file whole', async (t) => {
  const x = await homeLab(t);
  const at = 'spaces/personal/trackers/club.yaml';
  const text = (option: string): string =>
    `fields:\n  - name: club\n    type: select\n    options:\n      - ${option}\nkey: [club]\nwriters: [primary]\n`;
  await x.edit(text(`the wifi password is ${PASSWORD}`), at);
  const now = (await x.inForce(at)) ?? '';
  const [option = ''] = /(?<=options:\n {6}- ).*/.exec(now) ?? [];
  assert.match(option, /^".*\[vault: Wi-Fi\]"$/);
  assert.equal(now, text(option));
  // The next edit of the owner goes the same way, and leaves the line as it is (GA-30).
  await x.edit(now.replaceAll('club', 'chess'), at);
  assert.equal(await x.inForce(at), now.replaceAll('club', 'chess'));
});

test('home.settings: the form of a tracker is no secret, whatever its fields are called, and a value in it is one', async () => {
  const { valuesIn } = await import('../../src/vault/file-text.ts');
  const read = (text: string): string[] =>
    valuesIn({ isKept: () => false }, 'spaces/personal/trackers/doors.yaml', text).map((f) =>
      text.slice(f.start, f.end),
    );
  const nested = (name: string, more: string): string =>
    `fields:\n  - name: ${name}\n    type: ${more}\n  - name: place\n    type: text\nkey:\n  - place\nwriters:\n  - primary\n`;
  const inOneLine = (name: string, more: string): string =>
    `fields:\n  - { name: ${name}, type: ${more} }\n  - { name: place, type: text }\nkey: [place]\nwriters: [primary]\n`;
  const listed = 'select\n    options:\n      - blue\n      - red';
  const plain = [
    ...['order_no', 'code', 'pin', 'login', 'password', 'wifi_password', 'account'].flatMap((name) => [
      nested(name, 'text'),
      inOneLine(name, 'text'),
    ]),
    ...['order_no', 'code', 'pin', 'login'].flatMap((name) => [
      nested(name, listed),
      inOneLine(name, 'select, options: [blue, red]'),
    ]),
  ];
  assert.deepEqual(
    plain.flatMap((text) => (read(text).length === 0 ? [] : [[text, read(text)]])),
    [],
  );
  for (const text of [nested('note', listed), inOneLine('note', 'text')])
    assert.deepEqual(read(`${text}# The wifi password is ${PASSWORD}\n`), [PASSWORD]);
  // What is offered as a password in the list of a field of passwords may well be one.
  assert.deepEqual(read(nested('password', listed.replace('blue', PASSWORD))), [PASSWORD]);
});

test('home.settings: the sign-in of a model is no secret in the file of a bot, and a value beside it is one', async () => {
  const { valuesIn } = await import('../../src/vault/file-text.ts');
  const signIn = `acc_${'0'.repeat(25)}B`;
  const read = (model: string, end = ''): string[] => {
    const text = `name: Ada\nmodel:\n${model}\nspaces: [work]\n${end}`;
    return valuesIn({ isKept: () => false }, 'bots/ada/BOT.yaml', text).map((f) =>
      text.slice(f.start, f.end),
    );
  };
  for (const model of [
    `  primary: other/plain-1#${signIn}`,
    `  only: other/plain-1#${signIn}`,
    `  only: ${signIn}`,
    `  fallback: [other/plain-1#${signIn}, cloud/big-5.6#${signIn}]`,
  ]) {
    assert.deepEqual(read(model), [], model);
    assert.ok(read(model, `# The wifi password is ${PASSWORD}\n`).includes(PASSWORD), model);
  }
  const listed = `  fallback:\n    - "other/plain-1#${signIn}"\n    - 'cloud/big-5.6#${signIn}'`;
  assert.deepEqual(read(listed), []);
  // What only looks like it, a word longer than an id or behind no model, is read like all else.
  assert.notDeepEqual(read(`  # The password is other/plain-1#${signIn}${PASSWORD}`), []);
  assert.notDeepEqual(read(`  # The password is ${PASSWORD}#${signIn}`), []);
});

test('home.settings: what has the form of a model with its sign-in is read wherever no model is named', async () => {
  const { valuesIn } = await import('../../src/vault/file-text.ts');
  const model = `other/plain-1#acc_${'0'.repeat(25)}B`;
  const read = (text: string): string[] =>
    valuesIn({ isKept: () => false }, 'bots/ada/BOT.yaml', text).map((f) => text.slice(f.start, f.end));
  const file = (o: { name?: string; above?: string; model?: string; end?: string }): string =>
    `${o.above ?? ''}name: ${o.name ?? 'Ada'}\nmodel:\n${o.model ?? `  primary: ${model}`}\n${o.end ?? ''}`;
  const said = `the wifi password is ${model}`;
  assert.deepEqual(read(file({})), [], 'the field itself');
  for (const text of [
    file({ above: `# ${said}\n` }),
    file({ end: `# ${said}\n` }),
    file({ model: `  primary: ${model} # ${said}` }),
    file({ model: `  # ${said}\n  only: ${model}` }),
    file({ name: `"Ada, ${said}"` }),
    file({ end: `role: ${said}\n` }),
    file({ end: `role: |\n  She helps.\n  ${said}\n` }),
    // A field of a model that holds more than one, and fields of that name that stand elsewhere.
    file({ model: `  primary: ${said}` }),
    file({ end: `voice:\n  only: ${said}\n` }),
    // A file that is no plain data names no model at all.
    file({ end: `role: [${said}\n` }),
  ])
    assert.ok(
      read(text).some((found) => found.includes('#acc_')),
      text,
    );
});

test('home.settings: a line with a stand-in goes into quotes once, with its name before them (GA-30)', async () => {
  const { quoted } = await import('../../src/vault/file-text.ts');
  for (const [line, once] of [
    ['note: the code is [vault: Shed]', 'note: "the code is [vault: Shed]"'],
    ['  - code: [vault: Shed]', '  - code: "[vault: Shed]"'],
    ['- the code is [vault: Shed]', '- "the code is [vault: Shed]"'],
    ['the code is [vault: Shed]', '"the code is [vault: Shed]"'],
    ['Front door: ask for [vault: Shed]', 'Front door: "ask for [vault: Shed]"'],
    ['"front door": ask for [vault: Shed]', '"front door": "ask for [vault: Shed]"'],
    ["note: 'the code is [vault: Shed]'", "note: 'the code is [vault: Shed]'"],
    ['note: he said "[vault: Shed]"', 'note: "he said \\"[vault: Shed]\\""'],
  ] as const) {
    assert.equal(quoted('a.yaml', line), once);
    assert.equal(quoted('a.yaml', once), once);
  }
});

test('home.start: what the owner put back is known after a new start', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  const { keptInFiles } = await import('../../src/vault/files.ts');
  const { PatternRedactor } = await import('../../src/redact/pattern-redactor.ts');
  const fresh = new PatternRedactor();
  for (const words of x.store.readTx((r) => keptInFiles(r))) fresh.keep(words);
  const { valuesIn } = await import('../../src/vault/file-text.ts');
  assert.deepEqual(valuesIn(fresh, SOUL, TELLS), []);
  assert.equal(valuesIn(fresh, 'bots/primary/notes/one.md', TELLS).length, 1);
});

test('home.prompt: a prompt names a value and does not say it', async (t) => {
  const x = await homeLab(t);
  const { masked } = await import('../../src/vault/file-text.ts');
  const none = { isKept: () => false };
  assert.equal(masked(none, SOUL, TELLS), TELLS.replace(PASSWORD, 'a password'));
  await x.edit(TELLS);
  const soul = givenParts.get('bot.soul') as (...a: string[]) => Promise<{ soul?: string }>;
  assert.ok(JSON.stringify(await soul('primary', 'personal')).includes('[vault: Wi-Fi]'));
});

const JOB = 'bots/primary/automations/homecoming/AUTOMATION.md';
/** A program beside a word for a secret, which nobody may take for the owner's words. */
const PROGRAM = '# Coming home\n\n```\nalarm code 200 means ok\n```\n\nThe alarm code 4040 is asked again.\n';
for (const how of ['route', 'hand'] as const)
  test(`home.automation: lines that the owner adds are read like a message, the rest as a program, by ${how}`, async (t) => {
    const x = await homeLab(t);
    const files = [{ path: JOB, text: PROGRAM }];
    const [actor, origin] = [{ kind: 'system', job: 'copy' }, 'system'] as const;
    await x.host.port('homeRepo').commit({ verb: 'edit', files, actor, origin });
    const mine = 'The alarm code is 4471.';
    const sealed = 'The alarm code is [vault: Alarm code].';
    if (how === 'route') {
      await x.edit(`${PROGRAM}\n${mine}\n`, JOB);
      assert.equal(await x.inForce(JOB), `${PROGRAM}\n${sealed}\n`);
    } else {
      x.write(`${PROGRAM}\n${mine}\n`, JOB);
      await x.look();
    }
    assert.equal(x.disk(JOB), `${PROGRAM}\n${sealed}\n`);
    assert.deepEqual(x.values(), [{ code: '4471' }]);
  });
