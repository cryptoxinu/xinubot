import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { PROTOCOL, helloText } from '@xinu/proto/wire';
import { idMaker } from '../../../daemon/src/ids.ts';
import { stop } from '../../src/commands/system.ts';
import { Output, plain } from '../../src/io.ts';
import { mount } from '../../../daemon/src/routes.ts';
import { digest, putAction, putCard, question } from '../../../daemon/test/support/cards.ts';
import {
  type FakeGateway,
  type GatewayOptions,
  fakeGateway,
} from '../../../daemon/test/support/fake-gateway.ts';
import { letIn } from '../../../daemon/test/support/newcomers.ts';
import { paired } from '../../../daemon/test/support/paired.ts';
import { freePort } from '../../../daemon/test/support/program.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { type Ended, type Running, Xinu } from '../support/xinu.ts';

async function started(t: TestContext, o?: GatewayOptions): Promise<{ g: FakeGateway; xinu: Xinu }> {
  const g = await fakeGateway(t, o);
  return { g, xinu: new Xinu(t, { now: g.clock.now() }) };
}
/** The end of a program that should end by itself, with this as all of its input. One that does not is killed. */
async function ends(r: Running, input?: string): Promise<Ended> {
  if (input !== undefined) r.process.stdin?.end(input);
  const late = setTimeout(() => r.process.kill('SIGKILL'), 15_000);
  try {
    return await r.ended;
  } finally {
    clearTimeout(late);
  }
}
const qr = (g: FakeGateway): string => g.host.port('pairing').begin().qr;

test('cli.commands: pairs, and keeps its key where nobody else can read it', async (t) => {
  const { g, xinu } = await started(t);
  const before = await xinu.run(['threads']);
  assert.equal(before.exit, 1);
  assert.match(before.err, /not paired/);

  const { exit, out, err } = await xinu.run(['pair'], `${qr(g)}\nyes\n`);
  assert.equal(exit, 0, err);
  assert.ok(out.includes(g.mac.asked[0]?.sixDigits ?? 'none'), 'the digits that the Mac shows');
  const [row] = g.rows('SELECT id, kind, state FROM devices');
  assert.deepEqual([row?.['kind'], row?.['state']], ['cli', 'enrolled']);
  const file = join(xinu.folder, 'device.json');
  assert.deepEqual([statSync(xinu.folder).mode & 0o777, statSync(file).mode & 0o777], [0o700, 0o600]);
  const { key } = JSON.parse(readFileSync(file, 'utf8')) as { key: string };
  assert.ok(!`${out}${err}${g.f.lines.join('')}`.includes(key));

  chmodSync(file, 0o644);
  const open = await xinu.run(['threads']);
  assert.equal(open.exit, 1);
  assert.match(open.err, /others can open/);
});

test('cli.commands: a no, another text and a wrong code pair nothing', async (t) => {
  const { g, xinu } = await started(t);
  const no = await xinu.run(['pair'], `${qr(g)}\nno\n`);
  assert.deepEqual([no.exit, no.err], [1, 'xinu: not paired\n']);
  const nothing = await xinu.run(['pair'], qr(g));
  assert.equal(nothing.exit, 2, 'no terminal to answer at');
  assert.equal((await xinu.run(['pair'], 'hello\n')).exit, 2);
  const wrong = JSON.stringify({ ...(JSON.parse(qr(g)) as object), code: 'AAAAAAAAAAAAAAAA' });
  assert.equal((await xinu.run(['pair'], `${wrong}\nyes\n`)).exit, 1);
  // The owner says no at the Mac.
  g.mac.owner = 'no';
  const declined = await xinu.run(['pair'], `${qr(g)}\nyes\n`);
  assert.equal(declined.exit, 1);
  assert.match(declined.err, /declined/);
  assert.deepEqual(g.rows('SELECT id FROM devices'), []);
  assert.ok(!existsSync(join(xinu.folder, 'device.json')));
});

test('cli.commands: threads and messages, each change once', async (t) => {
  const { g, xinu } = await started(t);
  await xinu.pair(qr(g));
  const made = await xinu.run(['new', 'primary', 'work']);
  const thread = made.out.trim();
  assert.match(thread, /^thr_/);
  assert.ok((await xinu.run(['threads'])).out.includes(`${thread}  primary/work`));

  const first = await xinu.run(['send', thread, '--op', 'op-1', '--json'], 'two\nlines\n');
  assert.equal(first.exit, 0, first.out);
  const again = await xinu.run(['send', thread, '--op', 'op-1', '--json'], 'two\nlines\n');
  assert.deepEqual(again.json, first.json);
  assert.equal(g.rows('SELECT id FROM messages').length, 1);
  const other = await xinu.run(['send', thread, '--op', 'op-1', '--json'], 'another text');
  assert.equal(other.exit, 1);
  assert.equal((other.json[0]?.['error'] as { code: string }).code, 'conflict');

  for (let i = 0; i < 120; i++) {
    g.host.store.tx((tx) =>
      tx.putMessage({
        ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: [{ type: 'text', text: `answer ${i}\u001b[31m` }],
      }),
    );
  }
  const read = await xinu.run(['read', thread]);
  const lines = read.out.trim().split('\n');
  assert.equal(lines.length, 122);
  assert.match(lines[0] ?? '', /you: two$/);
  assert.match(lines.at(-1) ?? '', /bot: answer 119\[31m$/, 'and no escape sign');

  const runId = String(first.json[0]?.['runId']);
  assert.equal((await xinu.run(['cancel', runId])).exit, 0);
  assert.deepEqual(g.rows('SELECT state FROM runs'), [{ state: 'cancelled' }]);
  assert.equal((await xinu.run(['read', 'thr_none'])).exit, 1);
});

test('cli.commands: what waits, an answer and a denial', async (t) => {
  const { g, xinu } = await started(t);
  const id = await xinu.pair(qr(g));
  const thread = g.thread();
  const card = putCard(g, thread, question());
  const { json } = await xinu.run(['send', thread, '--json'], 'go');
  const { actionId, cardId } = putAction(g, thread, String(json[0]?.['runId']));
  const { out } = await xinu.run(['inbox']);
  assert.ok(out.includes(card) && out.includes('Which one?') && out.includes('the blue one'));
  assert.ok(out.includes(`${cardId}  approval, action ${actionId}: answer it in the app`), out);

  assert.equal((await xinu.run(['answer', card], 'the red one\n')).exit, 0);
  assert.equal(g.rows('SELECT resolved_by FROM cards WHERE id = ?', card)[0]?.['resolved_by'], id);
  const late = await xinu.run(['answer', card], 'the blue one\n');
  assert.equal(late.exit, 1);
  assert.ok(late.err.includes(id), 'who answered it');
  assert.equal((await xinu.run(['answer', putCard(g, thread, digest('a'))], 'yes')).exit, 1);
  assert.equal((await xinu.run(['deny', actionId])).exit, 0);
  assert.deepEqual(g.decisions.taken, [{ actionId, decision: 'deny' }]);
});

test('cli.commands: pause, devices, diagnose, usage and the end of its own trust', async (t) => {
  const { g, xinu } = await started(t);
  const id = await xinu.pair(qr(g));
  assert.equal((await xinu.run(['pause'])).exit, 0);
  assert.deepEqual(g.switch.writes, [{ on: true, barrier: true }]);
  assert.ok((await xinu.run(['devices'])).out.includes(`${id}  cli  enrolled`));
  const { exit, json } = await xinu.run(['diagnose', '--json']);
  assert.equal(exit, 0);
  assert.deepEqual(
    [...new Set(json.map((o) => Object.keys(o)[0]))],
    ['link', 'component', 'device', 'audit'],
  );
  const costs = await xinu.run(['usage', '--json']);
  assert.equal(costs.exit, 1);
  assert.equal((costs.json[0]?.['error'] as { code: string }).code, 'unsupported');

  assert.equal((await xinu.run(['revoke', id])).exit, 0);
  const after = await xinu.run(['threads']);
  assert.equal(after.exit, 1);
  assert.match(after.err, /was revoked/);
  assert.ok(!existsSync(join(xinu.folder, 'device.json')), 'the key is gone');
});

test('cli.commands: the last phone goes at once, and who is left in question is named', async (t) => {
  const p = await paired(t);
  const xinu = new Xinu(t, { now: p.g.clock.now() });
  await xinu.pair(qr(p.g));
  const next = await letIn(p, p.phone, 'phone', 'New phone');
  const { exit, out } = await xinu.run(['revoke', p.phone.id]);
  assert.equal(exit, 0);
  assert.equal(
    out,
    `revoked ${p.phone.id}\nNobody is left to say that ${next.id} “New phone” is yours. Pair it again at Xinu Host.\n`,
  );
});

test('cli.commands: a lost phone goes, what it began is named, and one more command stops that', async (t) => {
  const p = await paired(t);
  const xinu = new Xinu(t, { now: p.g.clock.now() });
  await xinu.pair(qr(p.g));
  const lost = await letIn(p, p.phone, 'phone', 'Lost phone');
  const thread = p.g.thread({ title: '' });
  await lost.send(thread, 'Tell the club\nof the party');
  const early = await xinu.run(['devices', 'stop', lost.id]);
  assert.deepEqual([early.exit, early.err.includes('remove the device first')], [1, true], early.err);
  const { exit, out } = await xinu.run(['revoke', lost.id]);
  assert.equal(exit, 0);
  assert.equal(
    out,
    [
      `revoked ${lost.id}`,
      'What it began goes on, but asks you from now on, also under “run everything” and full access:',
      '  primary  Tell the club of the party',
      `To stop that as well: xinu devices stop ${lost.id}`,
      '',
    ].join('\n'),
  );
  assert.equal((await xinu.run(['devices', 'stop', lost.id])).exit, 0);
  assert.ok(p.g.engine.told.some((line) => line.startsWith('stop runs ')));
});

test('cli.commands: approve, resume and policy are not offered, and a wrong use ends with 2', async (t) => {
  const xinu = new Xinu(t);
  for (const name of ['approve', 'resume', 'policy']) {
    const r = await xinu.run([name, 'x']);
    assert.deepEqual([r.exit, r.err], [1, 'xinu: use the app\n']);
  }
  const { exit, out } = await xinu.run(['--help']);
  assert.equal(exit, 0);
  assert.ok(!/^ {2}(approve|resume|policy)/m.test(out));
  const steps = readFileSync(join(import.meta.dirname, '../../../relay/README.md'), 'utf8');
  for (const [, name = ''] of steps.matchAll(/[`']xinu ([a-z]+(?: [a-z]+)?)/g))
    assert.ok(out.includes(`\n  ${name}`), `the steps of the relay name "xinu ${name}"`);
  const wrong = [
    [],
    ['nothing'],
    ['new', 'primary'],
    ['read'],
    ['threads', 'x'],
    ['--no-such'],
    ['stop', 'x'],
  ];
  const used = await Promise.all(wrong.map((args) => xinu.run(args)));
  assert.deepEqual(
    used.map((r) => r.exit),
    wrong.map(() => 2),
  );
});

test('cli.commands: nobody there is 3, and an impostor gets nothing but the greeting', async (t) => {
  // After its end nobody else gets its port.
  const { g, xinu } = await started(t, { address: { port: await freePort() } });
  await xinu.pair(qr(g));
  await g.stop();
  const alone = await xinu.run(['threads']);
  assert.deepEqual([alone.exit, alone.err], [3, 'xinu: Xinu Bot does not answer\n']);

  const asked: string[] = [];
  // The second time with the right key, but a range that somebody changed on the way.
  let changed = false;
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const { nonce } = JSON.parse(Buffer.concat(parts).toString()) as { nonce: string };
      const signature = changed ? g.identity.sign(helloText({ nonce, protocol: PROTOCOL })) : 'AAAA';
      const protocol = changed ? { min: 8, max: 9 } : PROTOCOL;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ daemonPub: g.identity.publicKey, protocol, signature }));
    });
  });
  await new Promise<void>((resolve) => server.listen({ port: g.port, host: '127.0.0.1' }, resolve));
  t.after(() => server.close());
  const fooled = await xinu.run(['send', 'thr_1'], 'private words');
  assert.equal(fooled.exit, 1);
  assert.match(fooled.err, /not your Xinu Bot/);
  assert.deepEqual(asked, ['POST /v1/hello']);
  changed = true;
  const misled = await xinu.run(['send', 'thr_1'], 'private words');
  assert.match(misled.err, /not your Xinu Bot/);
  assert.deepEqual(asked, ['POST /v1/hello', 'POST /v1/hello']);
});

test('cli.commands: after a restore it hands in its empty ledger, and sends nothing old by itself', async (t) => {
  const { g, xinu } = await started(t, { ledger: true });
  const id = await xinu.pair(qr(g));
  const thread = g.thread();
  g.host.store.bumpEpoch('restore', 7);
  g.ledger.waits.add(id);
  const first = await xinu.run(['send', thread], 'hello');
  assert.equal(first.exit, 1);
  assert.match(first.err, /restored from a backup/);
  assert.equal(g.rows('SELECT id FROM messages').length, 0);
  assert.equal((await xinu.run(['send', thread], 'hello')).exit, 0);
  assert.equal(g.ledger.waits.size, 0);
});

test('cli.commands: chat prints text as it comes, goes on after a lost connection, and Ctrl-C cancels', async (t) => {
  // The same port in both lives of the daemon.
  const { g, xinu } = await started(t, { address: { port: await freePort() } });
  await xinu.pair(qr(g));
  const thread = g.thread();
  const chat = xinu.start('chat', thread);
  await until(() => g.host.port('devices').list()[0]?.presence !== 'offline', 'the stream');
  const [first, second] = [idMaker(g.clock)('msg'), idMaker(g.clock)('msg')];
  const say = (messageId: string, text: string): void =>
    void g.host.store.tx((tx) => {
      const payload = { messageId, blockIndex: 0, block: { type: 'text', text } } as const;
      tx.append({ type: 'message.block', threadId: thread, payload });
    });
  g.host.port('deltas').push({ threadId: thread, messageId: first, blockIndex: 0, text: 'papa' });
  await g.clock.advance(50);
  await until(() => chat.out().endsWith('papa'), 'the live text');
  say(first, 'papaya');
  await until(() => chat.out().endsWith('papaya\n'), 'the rest of the block');

  await g.restart();
  say(second, 'while it was away');
  await until(() => chat.out().includes('while it was away'), 'what it missed');
  assert.equal(chat.out().split('papaya').length, 2, 'nothing twice');

  chat.write('write a letter\n');
  await until(() => g.rows("SELECT id FROM runs WHERE state = 'queued'").length === 1, 'the run');
  // The first Ctrl-C ends the run, the second one the program.
  chat.process.kill('SIGINT');
  await until(
    () => g.rows("SELECT id FROM runs WHERE state = 'cancelled'").length === 1,
    'the end of the run',
  );
  await until(() => chat.out().includes('(cancelled)'));
  chat.process.kill('SIGINT');
  assert.equal((await chat.ended).exit, 0);
  assert.equal(g.rows('SELECT id FROM messages').length, 1);
});

test('cli.commands: chat with a text on stdin ends when its run has ended', async (t) => {
  const { g, xinu } = await started(t);
  await xinu.pair(qr(g));
  const thread = g.thread();
  const chat = xinu.start('chat', thread, '--json');
  chat.process.stdin?.end('what is the time?\n');
  await until(() => g.rows('SELECT id FROM runs').length === 1);
  const runId = String(g.rows('SELECT id FROM runs')[0]?.['id']);
  g.host.store.tx((tx) => {
    tx.prepare("UPDATE runs SET state = 'succeeded' WHERE id = ?").run([runId]);
    tx.append({ type: 'run.state', threadId: thread, payload: { runId, state: 'succeeded' } });
  });
  const { exit, json } = await chat.ended;
  assert.equal(exit, 0);
  assert.ok(json.some((f) => f['type'] === 'message.created'));
  assert.equal(json.filter((f) => f['type'] === 'run.state').length, 2);
});

test('cli.commands: an answer sent again is the same request, whatever became of the card', async (t) => {
  const { g, xinu } = await started(t, { address: { port: await freePort() } });
  await xinu.pair(qr(g));
  const thread = g.thread();
  const card = putCard(g, thread, question());
  const answer = (text: string): Promise<Ended> =>
    xinu.run(['answer', card, '--op', 'red-1', '--json'], text);
  const first = await answer('the red one\n');
  assert.deepEqual([first.exit, first.json], [0, [{ cardId: card }]]);
  assert.deepEqual((await answer('the red one\n')).json, first.json);
  await g.restart();
  const again = await answer('the red one\n');
  assert.deepEqual([again.exit, again.json], [0, first.json]);
  const other = await answer('the blue one\n');
  assert.deepEqual([other.exit, (other.json[0]?.['error'] as { code: string }).code], [1, 'conflict']);
  const notice = putCard(g, thread, {
    kind: 'notice',
    body: { code: 'x', text: 'A limit', actions: ['keep'] },
  });
  assert.equal((await xinu.run(['answer', notice], 'keep\n')).exit, 0);
  const elsewhere = await xinu.run(['answer', putCard(g, thread, digest('a'))], 'yes');
  assert.match(elsewhere.err, /use the app for this card/);
});

test('cli.commands: chat sends nothing that was written before it learned of a restore', async (t) => {
  const { g } = await started(t, { ledger: true, address: { port: await freePort() } });
  // A little ahead, as each stop below moves the clock of the daemon on.
  const xinu = new Xinu(t, { now: g.clock.now() + 10_000 });
  const id = await xinu.pair(qr(g));
  const thread = g.thread();
  const restored = (epoch: number): void => {
    g.host.store.bumpEpoch('restore', epoch);
    g.ledger.waits.add(id);
  };
  restored(7);
  const piped = await ends(xinu.start('chat', thread), 'old words\n');
  assert.equal(piped.exit, 1);
  assert.match(piped.err, /restored from a backup/);
  assert.deepEqual(g.rows('SELECT id FROM messages'), []);

  // The next one knows of it. Then the daemon goes, a line is written, and it comes back as another past.
  const chat = xinu.start('chat', thread);
  await until(() => g.host.port('devices').list()[0]?.presence !== 'offline', 'the stream');
  restored(8);
  await g.stop();
  chat.write('while it was away\n');
  await g.restart();
  const { exit, err } = await ends(chat);
  assert.equal(exit, 1);
  assert.match(err, /restored from a backup/);
  assert.deepEqual(g.rows('SELECT id FROM messages'), []);
  assert.equal((await xinu.run(['send', thread], 'said anew')).exit, 0);
});

test('cli.commands: chat ends when there is nothing to say, and at once when it is interrupted', async (t) => {
  const { g, xinu } = await started(t);
  await xinu.pair(qr(g));
  const thread = g.thread();
  const [empty, blank] = await Promise.all([
    ends(xinu.start('chat', thread, '--json'), ''),
    ends(xinu.start('chat', thread), ' \n\n'),
  ]);
  assert.deepEqual([empty.exit, empty.out, blank.exit], [0, '', 0]);

  // Interrupted while the daemon keeps it waiting before the stream.
  const need = g.host.need.bind(g.host);
  let asked = 0;
  g.host.need = (module) => (++asked >= 3 ? new Promise(() => undefined) : need(module));
  const chat = xinu.start('chat', thread);
  await until(() => asked === 3, 'the third request');
  chat.process.kill('SIGINT');
  assert.equal((await ends(chat)).exit, 0);
});

test('cli.commands: chat prints a finished answer once, also when the connection was lost in it', async (t) => {
  const { g, xinu } = await started(t, { address: { port: await freePort() } });
  await xinu.pair(qr(g));
  // A device of its own for each program, so that it shows when both are there.
  const other = new Xinu(t, { now: g.clock.now() });
  await other.pair(qr(g));
  const thread = g.thread();
  const chat = xinu.start('chat', thread);
  const json = other.start('chat', thread, '--json');
  const linked = (): boolean =>
    g.host
      .port('devices')
      .list()
      .every((d) => d.presence !== 'offline');
  await until(linked, 'both streams');
  g.host.store.tx((x) =>
    x.putMessage({
      ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text: 'hello' }],
    }),
  );
  await until(() => chat.out().includes('hello') && json.out().includes('hello'));
  const id = idMaker(g.clock)('msg');
  const block = (blockIndex: number, text: string): void =>
    void g.host.store.tx((x) => {
      const payload = { messageId: id, blockIndex, block: { type: 'text', text } } as const;
      x.append({ type: 'message.block', threadId: thread, payload });
    });
  g.host.port('deltas').push({ threadId: thread, messageId: id, blockIndex: 0, text: 'papa' });
  await g.clock.advance(50);
  await until(() => chat.out().endsWith('papa'), 'the live text');
  block(0, 'papaya');
  await until(() => chat.out().endsWith('papaya\n') && json.out().includes('papaya'));
  await g.restart();
  // The last block is in the message alone, as after a crash of the run.
  g.host.store.tx((x) =>
    x.putMessage({
      ...{ id, threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [
        { type: 'text', text: 'papaya' },
        { type: 'text', text: 'mango' },
      ],
    }),
  );
  g.host.store.tx((x) =>
    x.putMessage({
      ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text: 'done' }],
    }),
  );
  await until(() => chat.out().endsWith('done\n') && json.out().includes('done'));
  const printed = chat
    .out()
    .split('\n')
    .filter((l) => l !== '' && !l.startsWith('('));
  assert.deepEqual(printed, ['hello', 'papaya', 'mango', 'done']);
  const types = json
    .out()
    .split('\n')
    .slice(0, -1)
    .map((l) => (JSON.parse(l) as { type: string }).type);
  assert.deepEqual(
    types.filter((x) => x.startsWith('message.')),
    ['message.created', 'message.delta', 'message.block', 'message.created', 'message.created'],
  );
});

test('cli.commands: with --json even the version and the help are one object', async (t) => {
  const xinu = new Xinu(t);
  const [version, help] = await Promise.all([
    xinu.run(['--json', '--version']),
    xinu.run(['--json', '--help']),
  ]);
  assert.match(String(version.json[0]?.['version']), /^xinu /);
  assert.match(String(help.json[0]?.['help']), /xinu <command>/);
  assert.deepEqual([version.json.length, help.json.length], [1, 1]);
});

test('cli.commands: threads are listed from a snapshot of many parts', async (t) => {
  const { g, xinu } = await started(t);
  await xinu.pair(qr(g));
  const ids = Array.from({ length: 1500 }, (_, i) => g.thread({ title: `${i} ${'x'.repeat(900)}` }));
  const { exit, json } = await xinu.run(['threads', '--json']);
  assert.equal(exit, 0);
  assert.deepEqual(json.map((x) => x['id']).toSorted(), ids.toSorted());
});

test('cli.commands: a folder is listed and taken back', async (t) => {
  const closed: unknown[] = [];
  const open = { folderId: 'fld_1', space: 'work', path: '/Work/Plans', access: 'write' };
  const wire = (): void => {
    mount('GET /policy', { handle: () => ({ status: 200, response: { folders: [open] } }) });
    mount('POST /folders/{id}/close', {
      handle(_, { params }) {
        closed.push(params['id']);
        return { status: 200, response: { folderId: params['id'] ?? '' } };
      },
    });
  };
  const { g, xinu } = await started(t, { wire });
  await xinu.pair(qr(g));
  assert.equal((await xinu.run(['folders'])).out, 'fld_1  work  read and change  /Work/Plans\n');
  const { exit, out } = await xinu.run(['folders', 'close', 'fld_1']);
  assert.equal(exit, 0);
  assert.match(out, /^closed fld_1\./);
  assert.deepEqual(closed, ['fld_1']);
  assert.equal((await xinu.run(['folders', 'close'])).exit, 2, 'which one');
});

test('cli.commands: a listing whose snapshot ends early is begun again and printed once', async (t) => {
  const { g, xinu } = await started(t);
  await xinu.run(['pair'], `${qr(g)}\nyes\n`);
  const ids = Array.from({ length: 1500 }, (_, i) => g.thread({ title: `${i} ${'x'.repeat(900)}` }));
  // A purge ends each cut as soon as its first part has left.
  let ends = 1;
  const { store } = g.host;
  const purge = (): void => {
    const proof = { keyId: 'k', sig: 's' };
    const payload = { n: 1, tombstoneId: idMaker(g.clock)('tmb'), refs: ['msg_1'], seqs: [2], proof };
    store.tx((x) => void x.append({ type: 'purge.applied', payload }));
  };
  const tx = store.tx.bind(store);
  let reads = 0;
  store.tx = ((fn: Parameters<typeof tx>[0]) => {
    const answer = tx(fn) as { response?: { next?: unknown } } | undefined;
    if (typeof answer?.response?.next === 'string') {
      reads++;
      if (ends-- > 0) setImmediate(purge);
    }
    return answer;
  }) as typeof tx;
  const good = await xinu.run(['threads', '--json']);
  assert.equal(good.exit, 0, good.err);
  assert.deepEqual(good.json.map((x) => x['id']).toSorted(), ids.toSorted());
  assert.ok(reads > 1);
  ends = Number.POSITIVE_INFINITY;
  const bad = await xinu.run(['threads']);
  assert.deepEqual([bad.exit, bad.out], [1, '']);
});

test('cli.commands: stop runs the command of Xinu Host and tells how it ended', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const said: string[] = [];
  const out = Object.assign(new Output(false), { line: (l: string) => said.push(l) });
  const tool = (name: string, body: string): string => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  };
  await stop(out, tool('good', 'exit 0'));
  assert.match(said[0] ?? '', /^Stopped/);
  // It stopped, and something is still to be said.
  const warns = tool('warns', 'echo "All stopped."; echo "two containers were ended by force" >&2');
  await stop(out, warns);
  assert.equal(said[1], 'All stopped.\ntwo containers were ended by force');
  const json: string[] = [];
  const asJson = Object.assign(new Output(true), { line: (l: string) => json.push(l) });
  await stop(asJson, warns);
  await stop(asJson, tool('quiet', 'exit 0'));
  assert.deepEqual(
    json.map((l) => JSON.parse(l) as unknown),
    [{ stopped: true, warning: 'two containers were ended by force' }, { stopped: true }],
  );
  await assert.rejects(stop(out, tool('bad', 'echo "the helper is still there" >&2; exit 4')), {
    ...{ exit: 1, message: 'the helper is still there' },
  });
  await assert.rejects(stop(out, join(dir, 'none')), { exit: 1, message: /not installed/ });
});

test('cli.commands: a text cannot steer the terminal', () => {
  assert.equal(plain('a\u001b]0;title\u0007b\u202ec\td\ne\r'), 'a]0;titlebc\td\ne');
});

test('cli.lock: the lock of the apps is switched off without a daemon that answers', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'xinu-data-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const xinu = new Xinu(t, { data });
  const never = await xinu.run(['lock', 'off']);
  assert.equal(never.exit, 1);
  assert.match(never.err, /has never run in this account/);
  mkdirSync(join(data, 'run'));
  const { exit, json } = await xinu.run(['lock', 'off', '--json']);
  assert.equal(exit, 0);
  assert.deepEqual(json, [{ lock: 'off' }]);
  assert.equal(statSync(join(data, 'run', 'lock-off')).mode & 0o777, 0o600);
});
