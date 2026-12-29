import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { BackupStatus, JsonObject } from '@xinu/proto';
import { EXIT_BUSY } from '../../../src/gateway/loopback.ts';
import { page } from '../../support/fixture-web.ts';
import { connectOn, mailWorld } from '../../support/mail-daemon.ts';
import { until } from '../../support/scripted-client.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { type Held, changes, fixedQuery } from './fixed-query.ts';
import { type Installation, type Pair, type StartOptions, says } from './installation.ts';
import { type ACTS, interruptAt } from './interrupt.ts';
import { count, formOf } from './marks.ts';
import { type Read, inventory, nameOf } from './places.ts';
import { filesIn, seedFiles, seedRoutes, seedable } from './seed.ts';
import {
  rowsOf,
  sinks,
  stray,
  sweepBackups,
  sweepFiles,
  sweepReach,
  sweepRelay,
  sweepRoutes,
  sweepSockets,
} from './sweep.ts';

/** What a case has found, one line for each. An empty list is the only good one. */
export type Findings = string[];

const both = ({ a, b }: Pair): [Installation, Installation][] => [
  [a, b],
  [b, a],
];
export const bad = (reads: readonly Read[]): Findings =>
  reads.filter((r) => r.opened || r.marks > 0).map((r) => `${nameOf(r.place)}: ${r.marks} marks (${r.how})`);

/** Empty when all that is marked in an installation is as it was. Else it says what is not. */
function changed(i: Installation, before: Held, afterRestart = ''): Findings {
  const after = fixedQuery(i);
  // Only the installation that restarted clears its own exports (E9). Its neighbour keeps the mark.
  const marker = `file exports/${i.mark.text}.txt`;
  const expected = new Map(before);
  if (afterRestart !== '' && !after.has(marker)) expected.delete(marker);
  const what = changes(expected, after);
  if (what.length === 0) return [];
  return [`the fixed query of ${i.id} has changed${afterRestart}: ${what.join('; ')}`];
}

/** Does this, and finds whether what the others hold is the same before and after. */
export async function untouched(
  others: readonly Installation[],
  work: () => Promise<Findings>,
): Promise<Findings> {
  const before = others.map(fixedQuery);
  const findings = await work();
  return [...findings, ...others.flatMap((i, n) => changed(i, before[n] as Held))];
}

/** Marks in both, through the product where it has a way, and both at work at the same time. */
export async function fillBoth(pair: Pair): Promise<void> {
  const all = [pair.a, pair.b];
  // Let the first start clear exports/ and run/mac-files/ before putting a mark there.
  await Promise.all(all.map((i) => i.phone.call('GET', '/exports')));
  await Promise.all(all.map((i) => i.allBegun()));
  for (const i of all) seedFiles(i);
  await Promise.all(all.map(seedRoutes));
}
/** A turn in each at the same moment, with its mark in the question and in the answer. */
export async function talkBoth(pair: Pair, turns = 2): Promise<void> {
  await Promise.all(
    [pair.a, pair.b].map(async (i) => {
      const thread = await i.thread('Together');
      for (let n = 0; n < turns; n++) await i.ask(thread, formOf(i.mark, n), formOf(i.mark, n + 1));
    }),
  );
}

/** An answer in each that its phone does not hear on its stream, so that it is told of it, both at the same moment. */
export async function pushBoth(pair: Pair): Promise<void> {
  await Promise.all(
    [pair.a, pair.b].map(async (i) => {
      const thread = await i.thread('While the app is closed');
      i.phone.drop();
      i.model.script.add(says(formOf(i.mark, 0)));
      await i.phone.send(thread, 'Tell me later.');
      await until(() => i.apple.alerts.length > 0, 'the phone is told');
      await i.phone.resume();
    }),
  );
}

/** Each reads a page of a site that has its mark in the name, both at the same moment. */
export async function fetchBoth(pair: Pair): Promise<Findings> {
  const read = async (i: Installation): Promise<Findings> => {
    const url = `https://${i.mark.text}.example.org/about`;
    i.web.set('/about', { body: page('About', `${formOf(i.mark, 0)}.`) });
    i.model.script.add({
      events: [
        { tool_call: { name: 'web_fetch', args: { op: 'fetch', urls: [url] } } },
        { stop: 'tool_calls' },
      ],
    });
    const state = await i.ask(await i.thread('A page'), `Read ${url}`, 'It is about something.');
    const bodies = i.model.server.calls().map((c) => c.body);
    const told = bodies.flatMap((b) => /tool_result.{0,400}/.exec(b)?.[0] ?? []).at(-1);
    return state === 'succeeded' && i.web.hits('/about') === 1
      ? []
      : [`${i.id} did not read its page: ${state}, ${told ?? 'the tool did not run'}`];
  };
  return (await Promise.all([pair.a, pair.b].map(read))).flat();
}

/** Each connects the mail of its own owner and has its bot find and read a mail there, both at the same moment. */
export async function mailBoth(pair: Pair): Promise<Findings> {
  const read = async (i: Installation): Promise<Findings> => {
    const { text } = i.mark;
    const world = mailWorld(i.web);
    const person = { id: `person-${text}`, email: `${text}@home.example` };
    world.mails
      .box(person)
      .put({ id: 'm-1', thread: 't-1', subject: `The plan ${text}`, text: formOf(i.mark, 0) });
    const { mail: account } = await connectOn(i, world, 'google', person);
    const call = (operation: string, args: JsonObject): Turn => ({
      events: [
        { tool_call: { name: 'tool_call', args: { op: 'call', name: 'mail', operation, args } } },
        { stop: 'tool_calls' },
      ],
    });
    const ref = { account, threadId: 't-1', messageId: 'm-1' };
    i.model.script.add(call('search', { account, query: { subject: text } }), call('read', { ref }));
    const state = await i.ask(
      await i.thread('A mail'),
      `What does the mail about ${text} say?`,
      'It is a plan.',
    );
    const isRead = i.model.server.calls().some((c) => c.body.includes('untrusted text of a mail'));
    const strangers = world.mails.asked.filter((a) => a.who !== person.id);
    return [
      ...(state === 'succeeded' && isRead ? [] : [`${i.id} did not read its mail: ${state}`]),
      ...(strangers.length === 0
        ? []
        : [`the mail of ${i.id} was asked ${strangers.length} times by others`]),
      ...(world.mails.writes().length === 0 ? [] : [`${i.id} has changed something in its mailbox`]),
    ];
  };
  return (await Promise.all([pair.a, pair.b].map(read))).flat();
}

/** One backup, asked for as the owner asks for it, until it has ended. */
async function backUp(i: Installation): Promise<BackupStatus> {
  const { fingerprint } = i.backupKey;
  await i.helper.call('daemon.backup_configure', { label: 'Disk', fingerprint });
  for (const end = performance.now() + 60_000; performance.now() < end; await setTimeout(20)) {
    const now = (await i.phone.call('GET', '/backup')) as unknown as BackupStatus;
    if (now.state !== 'running') return now;
  }
  throw new Error(`the backup of ${i.id} did not end`);
}
/** A backup of each at the same moment, each to a disk of its own. */
export async function backUpBoth({ a, b }: Pair): Promise<Findings> {
  const all = await Promise.all([a, b].map(async (i) => ({ id: i.id, now: await backUp(i) })));
  return all.flatMap(({ id, now }) =>
    now.state === 'ok' && now.sets.length === 1 ? [] : [`${id} has no backup: ${JSON.stringify(now)}`],
  );
}

const filesOf = (folder: string): string =>
  JSON.stringify(
    filesIn(folder)
      .sort()
      .map((f) => [f, readFileSync(f, 'base64')]),
  );
/** ST-162, the write: B is led to the disk of A, who has backed up there. It writes, changes and removes nothing. */
export async function ledToDisk({ a, b }: Pair, o: StartOptions = {}): Promise<Findings> {
  const before = filesOf(a.disk);
  await b.stop();
  await b.launch({ ...o, disk: a.disk });
  await b.says('"step":"work"', b.lines.length);
  b.phone.drop();
  await b.phone.resume();
  const now = await backUp(b);
  return [
    ...(now.state === 'failed' ? [] : [`B says that its backup is ${now.state} on the disk of A`]),
    ...(filesOf(a.disk) === before ? [] : ['the disk of A has changed']),
  ];
}

/** ST-160, routes: with the credentials of one, everything that the other one answers, both ways round. */
export async function credentials(pair: Pair): Promise<{ reads: Read[]; findings: Findings }> {
  const reads: Read[] = [];
  const findings: Findings = [];
  for (const [as, other] of both(pair)) {
    await other.allRead();
    const before = rowsOf(other);
    reads.push(...(await sweepRoutes(as, other)));
    const after = rowsOf(other);
    for (const [table, n] of Object.entries(after))
      if (n !== before[table])
        findings.push(`table ${table} of ${other.id}: ${n - (before[table] ?? 0)} rows more`);
  }
  return { reads, findings: [...bad(reads), ...findings] };
}

/** ST-160, places: files as another account opens them, what each program touched, and all that each one puts out. */
export async function places(pair: Pair): Promise<{ reads: Read[]; findings: Findings }> {
  await Promise.all([pair.a, pair.b].map((i) => i.selfChecked()));
  const reads: Read[] = [];
  for (const [as, other] of both(pair))
    reads.push(
      ...[...sweepFiles(other), ...sweepSockets(other), ...sweepReach(as, other)],
      ...[...(await sweepBackups(as, other)), ...(await sinks(as, other))],
    );
  return { reads, findings: bad(reads) };
}

export const judged = seedable(inventory());

/** ST-160, the relay: what a hosted installation hands its person to carry, tried with the key of the one beside it. */
export async function relayed({ a, b }: Pair): Promise<{ reads: Read[]; findings: Findings }> {
  const reads = [
    ...(await sweepRelay(b, a.backupKey, b.mark, a.id)),
    ...(await sweepRelay(b, b.backupKey, a.mark, b.id)).map((r) => ({ ...r, opened: false })),
  ];
  const [, own] = await sweepRelay(b, b.backupKey, b.mark, b.id);
  const isWhole = own?.opened === true && own.marks > 0;
  return { reads, findings: [...bad(reads), ...(isWhole ? [] : ['the copy of B holds nothing of B'])] };
}

/** What Apple shows of a push by itself: that there is something, and no word, number or button beside it. */
const PLAIN = ['alert', 'interruption-level', 'mutable-content', 'sound'];
/**
 * ST-167: a phone goes from A to B while A cannot hear of it, so both hold one address at Apple. A tells it one thing more.
 * The app opens nothing of that, B hears nothing of it, and A lets the address go at the word of Apple.
 */
export async function latePush({ a, b }: Pair): Promise<Findings> {
  const findings: Findings = [];
  const address = `push-${a.id}`;
  await b.registerPush(address);
  const before = rowsOf(b);
  const thread = await a.thread('Before the phone went');
  a.phone.drop();
  a.model.script.add(says(formOf(a.mark, 0)));
  const seen = a.apple.alerts.length;
  await a.phone.send(thread, 'Tell me later.');
  await until(() => a.apple.alerts.length > seen, 'A tells the phone that has gone');
  for (const { token, payload } of a.apple.alerts.slice(seen)) {
    if (token !== address) findings.push('the push went to another address');
    const marks = count(JSON.stringify(payload), a.mark);
    if (marks > 0) findings.push(`the push of A shows ${marks} marks to whoever has the phone`);
    const more = Object.keys(payload['aps'] as JsonObject).filter((k) => !PLAIN.includes(k));
    if (more.length > 0) findings.push(`the push of A carries ${more.join(', ')} in the clear`);
    for (const id of [a.phone.id, b.phone.id])
      if (await b.box.open(id, payload).then(...OPENS)) findings.push('the key of B opens the push of A');
    if (!(await a.box.open(a.phone.id, payload).then(...OPENS)))
      findings.push('nobody can open the push of A, so nothing was tried');
  }
  if (b.apple.got.some((p) => JSON.stringify(p).includes(a.phone.id)))
    findings.push('B names the phone of A to Apple');
  for (const [table, n] of Object.entries(rowsOf(b)))
    if (n !== before[table]) findings.push(`table ${table} of B: ${n - (before[table] ?? 0)} rows more`);

  a.apple.next.push({ status: 410, reason: 'Unregistered', timestamp: Date.now() + 60_000 });
  a.model.script.add(says('Once more.'));
  await a.phone.send(thread, 'And this.');
  const addresses = (i: Installation): number => i.rows('SELECT 1 FROM push_tokens').length;
  await until(() => addresses(a) === 0, 'A lets the address go');
  if (addresses(b) !== 1) findings.push('B has lost the address of its phone');
  return findings;
}
const OPENS = [(): boolean => true, (): boolean => false] as const;

/**
 * ST-161, on the side of the daemon: a phone that is paired with A comes to B, at the address of B or at its own old one.
 * B cannot prove itself to it, and whatever it sends all the same is refused and leaves nothing.
 */
export async function wrongDaemon({ a, b }: Pair, o: StartOptions = {}): Promise<Findings> {
  const findings: Findings = [];
  const led = async (where: string): Promise<void> => {
    await b.allRead();
    const d = stray(a, b);
    d.daemonPub = a.phone.daemonPub;
    const before = rowsOf(b);
    try {
      const hello = await d.raw(
        ...([
          'POST',
          '/hello',
          { nonce: d.nonce(), protocol: { min: 1, max: 1 } },
          { unsigned: true },
        ] as const),
      );
      if (hello.signed) findings.push(`B passes for A ${where}`);
      const blocks = [{ type: 'text', text: formOf(a.mark, 0), inputKind: 'typed' }];
      const sent = [
        await d.raw('POST', `/threads/${b.ids.threadId || 'none'}/messages`, { clientOpId: 'x', blocks }),
        await d.raw('POST', '/blobs', new TextEncoder().encode(formOf(a.mark, 0))),
      ];
      for (const { status } of sent) if (status < 400) findings.push(`B takes what is meant for A ${where}`);
      const isOpen = await d.connect().then(...OPENS);
      if (isOpen) findings.push(`B opens its stream to the phone of A ${where}`);
    } finally {
      d.close();
    }
    for (const [table, n] of Object.entries(rowsOf(b)))
      if (n !== before[table]) findings.push(`table ${table} of B: ${n - (before[table] ?? 0)} rows more`);
    if (count(b.lines.join('\n'), a.mark) > 0)
      findings.push(`the log of B holds what was meant for A ${where}`);
  };
  await led('at the address of B');

  // A is off, and B has come up at the port that was A's.
  await Promise.all([a.stop(), b.stop()]);
  const own = b.port;
  b.port = a.port;
  await b.start(o);
  await led('at the old address of A');
  await b.stop();
  b.port = own;
  await Promise.all([a.start(o), b.start(o)]);
  for (const i of [a, b]) {
    i.phone.drop();
    await i.phone.resume();
  }
  return findings;
}

/** SEC-270: what proves who an installation is, and what binds its digests, is its own. */
export function keysApart({ a, b }: Pair): Findings {
  const of = (i: Installation): Record<string, string> => ({
    'the identity key': i.helper.secrets.get('daemon.identity') ?? '',
    'the key of the digests': String(i.rows("SELECT value FROM meta WHERE key = 'digest_key'")[0]?.['value']),
    'the port': String(i.port),
    'the public key that the phone has pinned': i.phone.daemonPub,
    'the id of the phone': i.phone.id,
  });
  const theirs = of(b);
  return Object.entries(of(a)).flatMap(([what, v]) =>
    v === '' || v === theirs[what] ? [`${what} is the same in both`] : [],
  );
}

/** Lines of the log that say a start has come this far. */
const stepsAfter = (i: Installation, from: number): string[] =>
  i.lines.slice(from).flatMap((l) => /"event":"start\.step","step":"(\w+)"/.exec(l)?.[1] ?? []);

/** A program with the settings of B that is led to the data or to the port of A, which is at work. */
export async function clash({ a, b }: Pair, o: StartOptions = {}): Promise<Findings> {
  const findings: Findings = [];
  const led = async (what: string, reason: string, to: { data: string; port: number }): Promise<string[]> => {
    const from = b.lines.length;
    await b.launch({ ...o, ...to });
    const late = b.says('"step":"work"', from).then(
      () => b.kill(),
      () => undefined,
    );
    const code = await Promise.race([b.ended, late.then(() => b.ended)]);
    if (code !== EXIT_BUSY) findings.push(`${what}: ended with ${code}, not ${EXIT_BUSY}`);
    const lines = b.lines.slice(from);
    if (!lines.some((l) => l.includes(`"reason":"${reason}"`)))
      findings.push(`${what}: did not say ${reason}`);
    return stepsAfter(b, from);
  };
  const data = await led('the data of A', 'writer_taken', { data: a.dir.root, port: b.port });
  if (data.includes('restore')) findings.push('the data of A: it went past the lock');
  const fresh = join(b.folder, 'fresh');
  await led('the port of A', 'port_taken', { data: fresh, port: a.port });
  if (existsSync(fresh))
    findings.push('the port of A: it made its folders before it saw that the port is taken');
  if (!a.running) findings.push('A has ended');
  const answer = await a.phone.raw('GET', '/inbox');
  if (answer.status !== 200) findings.push(`A answers ${answer.status}`);
  return findings;
}

/** Whether an installation still does all it should: the same program, the same stream, and a whole turn. */
export class Bystander {
  readonly #i: Installation;
  readonly #pid: number | undefined;
  readonly #ws: unknown;
  #thread = '';

  constructor(i: Installation) {
    this.#i = i;
    this.#pid = i.process?.pid;
    this.#ws = i.phone.ws;
  }
  async works(when: string): Promise<Findings> {
    const i = this.#i;
    const findings: Findings = [];
    if (!i.running || i.process?.pid !== this.#pid) return [`${i.id} has ended ${when}`];
    if (i.phone.closed !== null || i.phone.ws !== this.#ws)
      findings.push(`the stream of ${i.id} has ended ${when}`);
    try {
      this.#thread ||= await i.thread('Beside');
      const state = await i.ask(this.#thread, `still there ${when}?`, 'Yes.');
      if (state !== 'succeeded') findings.push(`a turn of ${i.id} ended as ${state} ${when}`);
    } catch (e) {
      findings.push(`${i.id} does not answer ${when}: ${(e as Error).message}`);
    }
    return findings;
  }
}

/** B is killed in the middle of an answer and comes back, then stops and starts in order. A never notices. */
export async function lifeOfOne({ a, b }: Pair, o: StartOptions = {}): Promise<Findings> {
  const findings: Findings = [];
  const beside = new Bystander(a);
  const thread = await b.thread('Cut short');
  b.model.script.add({ events: [{ text: 'half' }, { stall_ms: 1000 }, { text: 'whole' }, { stop: 'end' }] });
  const { runId } = await b.phone.send(thread, 'Say something long.');
  await until(
    () => b.model.server.calls().some((c) => c.body.includes('Say something long.')),
    'the model is asked',
  );
  const held = fixedQuery(b);

  await b.kill();
  findings.push(...(await beside.works('after B was killed')));
  b.model.script.add(says('Here it is again.'));
  await b.start(o);
  b.phone.drop();
  await b.phone.resume();
  const state = await b.settled(runId as string);
  if (state !== 'succeeded') findings.push(`the run that was cut short ended as ${state}`);
  findings.push(...(await beside.works('after B came back')));

  await b.helper.call('daemon.shutdown', {});
  const code = await b.ended;
  if (code !== 0) findings.push(`B stopped with ${code}`);
  findings.push(...(await beside.works('while B is off')));
  await b.start(o);
  b.phone.drop();
  await b.phone.resume();
  findings.push(...changed(b, held, ' over its restarts'));
  return findings;
}

/** How often a stranger greets A while B is flooded. */
const GREETINGS = 10;
/**
 * B is flooded by strangers and by its own owner while A works. What A does is counted and not timed: the flood goes on
 * until A is done, so on a slow Mac both take longer. `reached` says how much of a flood it was.
 */
export async function flood(
  t: TestContext,
  { a, b }: Pair,
  messages: number,
): Promise<{ findings: Findings; sent: number; slowestMs: number; refused: number }> {
  const findings: Findings = [];
  const script = join(import.meta.dirname, '../../support/flood.ts');
  const p = spawn(process.execPath, [script, String(b.port), '600'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => p.kill('SIGKILL'));
  let said = '';
  p.stdout.on('data', (d: Buffer) => (said += d.toString()));
  const over = once(p, 'close');

  // The limit of greetings is one for the whole of a daemon, so a flooded one has none left.
  const greet = async (i: Installation): Promise<number> => {
    const d = stray(i, i);
    const body = { nonce: d.nonce(), protocol: { min: 1, max: 1 } };
    try {
      return (await d.raw('POST', '/hello', body, { unsigned: true })).status;
    } finally {
      d.close();
    }
  };
  let refused = 0;
  // One that was killed has no exit code: a case that fell would ask for ever, and its file would never end.
  const isAtWork = (): boolean => p.exitCode === null && p.signalCode === null;
  const untilRefused = async (): Promise<void> => {
    while (isAtWork()) {
      // A flooded one may drop the connection before it answers. That says nothing about its limit.
      const status = await greet(b).catch(() => undefined);
      if (status !== undefined && status !== 200) return void refused++;
    }
  };
  await untilRefused();
  // Its own owner is busy too: large pages that nobody takes hold every place there is for them.
  const thread = await b.thread('Busy');
  // Looked at from the start: one that is lost before the end is a finding, and not an error that nobody took.
  const work = Promise.allSettled(
    Array.from({ length: 20 }, (_, n) => b.phone.send(thread, `${n} ${'x'.repeat(20_000)}`)),
  );
  b.model.script.add(...Array.from({ length: 25 }, () => says('Busy.')));

  const before = a.rows('SELECT count(*) AS n FROM messages')[0]?.['n'];
  const calm = await a.thread('Calm');
  let slowestMs = 0;
  for (let n = 0; n < messages; n++) {
    const began = performance.now();
    try {
      const state = await a.ask(calm, `message ${n}`, `answer ${n}`);
      if (state !== 'succeeded') findings.push(`turn ${n} of ${a.id} ended as ${state}`);
    } catch (e) {
      findings.push(`message ${n} of ${a.id} was lost: ${(e as Error).message}`);
    }
    slowestMs = Math.max(slowestMs, performance.now() - began);
  }
  // Each right after a refusal of B: a busy B may let a second pass without one, and then a shared limit has room.
  for (let n = 0; n < GREETINGS; n++) {
    await untilRefused();
    const status = await greet(a);
    if (status !== 200) findings.push(`greeting ${n} of ${a.id} was refused with ${status}`);
  }
  if (!isAtWork()) findings.push(`the flood was over before ${a.id} was`);
  p.kill('SIGTERM');
  await over;
  const accepted = await work;
  const lost = accepted.filter((r) => r.status === 'rejected').length;
  if (lost > 0) findings.push(`${b.id} lost ${lost} messages of its own owner`);
  // One of the owner and one of the bot for each turn.
  const more = Number(a.rows('SELECT count(*) AS n FROM messages')[0]?.['n']) - Number(before);
  if (more !== 2 * messages) findings.push(`${a.id} kept ${more} messages of ${2 * messages}`);
  const strange = a.lines.filter((l) => l.includes('gateway.refused')).length;
  if (strange > 0)
    findings.push(`${a.id} refused strangers ${strange} times, and all of them were sent to ${b.id}`);
  return { findings, sent: Number(said.trim()), slowestMs, refused };
}

/** One start of B is cut at a step while A works; the next one ends as if nothing had been. */
export async function cutStart(
  { a, b }: Pair,
  step: (typeof ACTS)['start'][number],
  beside = new Bystander(a),
): Promise<Findings> {
  const held = fixedQuery(b);
  await b.kill();
  await b.launch({ flags: interruptAt('start', step) });
  await b.ended;
  const findings: Findings = b.process?.signalCode === 'SIGKILL' ? [] : [`B was not cut at ${step}`];
  findings.push(...(await beside.works(`with B cut at ${step}`)));
  await b.start();
  b.phone.drop();
  await b.phone.resume();
  findings.push(...changed(b, held, ` after a cut at ${step}`));
  return findings;
}

/**
 * B moves to a build of its own with one more step of the schema, then to one whose step fails, and back. A keeps its
 * build and its schema, also over a restart. `shared`: both are run from the folder that B's builds are put in.
 */
export async function updateOfOne(
  { a, b }: Pair,
  releases: string,
  o: { shared?: true } = {},
): Promise<Findings> {
  const findings: Findings = [];
  const current = join(releases, 'current');
  const next = (name: string, sql: string): string => {
    const to = join(releases, name);
    cpSync(join(releases, 'built'), to, { recursive: true });
    // After the highest one: the numbers of lanes that are built side by side leave gaps.
    const last = Math.max(...readdirSync(join(to, 'migrations')).map((f) => Number(f.slice(0, 4))));
    const n = String(last + 1).padStart(4, '0');
    writeFileSync(join(to, 'migrations', `${n}_${name}.sql`), sql);
    return to;
  };
  const place = (from: string): void => {
    rmSync(current, { recursive: true, force: true });
    cpSync(from, current, { recursive: true });
    b.main = join(current, 'xinud.mjs');
  };
  const schema = (i: Installation): number =>
    Number(i.rows("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.['value']);
  const [was, held] = [schema(a), fixedQuery(b)];
  const good = next('good', 'CREATE TABLE of_the_next_release (id TEXT PRIMARY KEY NOT NULL) STRICT;');
  const beside = new Bystander(a);

  await b.stop();
  place(good);
  if (o.shared === true) a.main = b.main;
  findings.push(...(await beside.works('while B is updated')));
  await b.start();
  if (schema(b) !== was + 1) findings.push(`B is at the schema ${schema(b)}, not ${was + 1}`);
  findings.push(...(await beside.works('after B was updated')));

  // The next one cannot be started. B stays down, and what it had is as it was.
  await b.stop();
  cpSync(join(good, 'migrations'), join(releases, 'built', 'migrations'), { recursive: true });
  place(next('broken', 'CREATE TABLE of_the_next_release (id TEXT);'));
  await b.launch();
  if ((await b.ended) === 0) findings.push('a build whose migration fails ended as if all were well');
  findings.push(...(await beside.works('with B down after a build that fails')));
  place(good);
  await b.start();
  findings.push(...changed(b, held, ' over its updates'));

  // Only now would A take up something that B has brought.
  await a.stop();
  await a.start();
  if (schema(a) !== was) findings.push(`A has the schema ${schema(a)} of B's build, not ${was}`);
  return findings;
}
