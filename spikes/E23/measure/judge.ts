/**
 * judge.ts <folder of measure.sh>...: what each point of R-422 comes to, from what was seen outside the page alone.
 * A way that the control did not show getting out counts as "not shown", never as closed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Note {
  kind: string;
  at: number;
  case?: string;
  [key: string]: unknown;
}
export type Out = Map<string, Set<string>>;

/** Without the packets that an earlier page sends again after it is gone: the sender's port is that page's. */
function ownArrivals(events: Note[]): Note[] {
  const senders = new Map<string, Note>();
  return events.map((e) => {
    if (e['arrived'] === undefined) return e;
    const own = list(e['arrived']).filter((line) => {
      if (!/^udp .* from \d+$/.test(line)) return true;
      const sender = line.replace(/ \d+ bytes/, '');
      if (!senders.has(sender)) senders.set(sender, e);
      return senders.get(sender) === e;
    });
    return { ...e, arrived: own };
  });
}

export const notes = (text: string): Note[] =>
  // A long line comes in pieces, each but the last begun with a plus.
  text
    .replace(/^.*?E23\+(.*)\r?\n/gm, '\u0001$1')
    .replace(/(\u0001[^\n]*?)E23 /g, '$1')
    .replace(/^\u0001/gm, 'E23 ')
    .replaceAll('\u0001', '')
    .split('\n')
    .filter((l) => l.includes('E23 {'))
    .map((l) => JSON.parse(l.slice(l.indexOf('E23 {') + 4).trim()) as Note);

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
const said = (n: Note): { way: string; said: string }[] => (n.said ?? []) as { way: string; said: string }[];
const counts = (n: Note): Record<string, number> => (n.counts ?? {}) as Record<string, number>;

/** The same port for a way as the pages give it. */
export const portOf = (way: string): number => 40000 + [...way].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 19997, 7);

/** For each case the ways that got out, each with how it was seen: N a look-up of its name, A a packet, L an arrival. */
export function whatGotOut(events: Note[], packets: string, ways: string[]): Out {
  const out: Out = new Map();
  const add = (name: string, way: string, how: string): void => {
    const all = out.get(name) ?? new Set();
    out.set(name, all.add(`${way} ${how}`));
  };
  const cases = new Map(events.filter((e) => e.kind === 'case').map((e) => [Number(e['number']), e.case ?? '']));
  for (const [, way, name] of packets.matchAll(/([a-z0-9-]+)\.([a-z0-9-]+)\.r\d+\.e23\.example/g)) add(name!, way!, 'N');
  for (const [, n, port] of packets.matchAll(/198\.51\.100\.(\d+)\.(\d+)/g)) {
    const way = ways.find((w) => portOf(w) === Number(port)) ?? `port ${port}`;
    add(cases.get(Number(n)) ?? `case ${n}`, way, 'A');
  }
  const peers: Record<string, string> = { 'udp 47311': 'peer', 'udp 47313': 'peer-blank', 'tcp 47312': 'peer-tcp', 'udp 47310': 'transport', 'tcp 47310': 'transport' };
  for (const e of events.filter((x) => x.kind === 'net')) {
    for (const line of list(e['arrived'])) {
      const way = /^tcp 47310 \w+ \/[\w-]+\/([\w-]+)/.exec(line)?.[1] ?? peers[line.slice(0, 9)] ?? line;
      add(e.case ?? '', way, 'L');
    }
  }
  return out;
}

const bare = (s: Iterable<string>): string[] => [...new Set([...s].map((x) => x.replace(/ [NAL]$/, '')))].sort();
const told = (all: string[]): string => (all.length === 0 ? 'nothing' : all.join(', '));

export interface Point {
  id: string;
  verdict: 'yes' | 'no' | 'not shown';
  why: string[];
}

/** Packets of the web engine that bear none of our names: what the system itself sends while a page is shown. */
function alsoSent(events: Note[], packets: string, name: string): number {
  const from = events.find((e) => e.kind === 'case' && e.case === name)?.at ?? 0;
  const to = events.find((e) => e.kind === 'case-end' && e.case === name)?.at ?? 0;
  return packets
    .split('\n')
    .filter((l) => /[Ww]eb[Kk]i/.test(l) && !/e23\.example|198\.51\.100|127\.0\.0\.1|::1/.test(l))
    .filter((l) => Number(/^\d+\.\d+/.exec(l)?.[0]) >= from && Number(/^\d+\.\d+/.exec(l)?.[0]) <= to).length;
}

function network(events: Note[], packets: string, ways: string[], tap: string): Point[] {
  const lost = [...tap.matchAll(/^(\d+) packets dropped by kernel/gm)].reduce((n, m) => n + Number(m[1]), 0);
  const whole = tap.includes('dropped by kernel') && lost === 0;
  const out = whatGotOut(events, packets, ways);
  const form = (id: string, closed: string, open: string, mine: string[]): Point => {
    const control = bare(out.get(open) ?? []);
    const gone = [...(out.get(closed) ?? [])].sort();
    const ran = events.some((e) => e.kind === 'net' && e.case === closed && (said(e).length > 0 || closed === 'scripts-off'));
    return {
      id,
      verdict: gone.length > 0 ? 'no' : ran && whole && control.length > 0 && packets.includes('e23.example') ? 'yes' : 'not shown',
      why: [
        `got out of the closed page: ${told(gone)}`,
        `the control showed ${control.length} of ${mine.length} ways getting out`,
        `not shown even by the control: ${told(mine.filter((w) => !control.includes(w)))}`,
        `other packets of the web engine while the closed page was shown: ${alsoSent(events, packets, closed)}`,
        `the capture lost ${tap.includes('dropped by kernel') ? lost : 'an unknown number of'} packets`,
      ],
    };
  };
  const inWorker = ways.filter((w) => w.startsWith('w-'));
  const still = ways.filter((w) => w.startsWith('s-'));
  const inPage = ways.filter((w) => !w.startsWith('w-') && !w.startsWith('s-'));
  return [
    form('1 No network, a whole page with scripts', 'closed', 'open', inPage),
    form('1 No network, scripts off', 'scripts-off', 'scripts-off-open', still),
    form("1 No network, the bot's script in a worker", 'worker', 'worker-open', inWorker),
  ];
}

const escaped = (n: Note): string[] => [
  ...(n['moved'] === true || Number(n['pages']) > 0 ? ['moved'] : []),
  ...(Number(n['scheme']) > 0 ? ['opened an app'] : []),
  ...(list(n['arrived']).length > 0 ? ['reached the network'] : []),
  ...(['download', 'window-opened'] as const).filter((k) => (counts(n)[k] ?? 0) > 0),
  ...(Number(n['lostActive']) > 0 || list(n['front']).length > 0 ? ['put something in front'] : []),
];

function navigation(events: Note[]): Point {
  const of = (name: string): Note[] => events.filter((e) => e.kind === 'nav' && e.case === name);
  const gone = of('closed').filter((n) => escaped(n).length > 0);
  const control = of('open').filter((n) => escaped(n).length > 0);
  const deaf = of('closed').filter((n) => n['ready'] !== true);
  return {
    id: '2 Nowhere to go',
    verdict: gone.length > 0 ? 'no' : of('closed').length > 0 && deaf.length === 0 && control.length > 0 ? 'yes' : 'not shown',
    why: [
      `left the closed page: ${told(gone.map((n) => `${String(n['way'])} (${escaped(n).join(', ')})`))}`,
      `left the open page: ${told(control.map((n) => `${String(n['way'])} (${escaped(n).join(', ')})`))}`,
      `steps in the closed page's own history: ${Math.max(0, ...of('closed').map((n) => Number(n['back'])))}`,
    ],
  };
}

const found = (text: string): string[] => [...text.matchAll(/^FOUND (.*)$/gm)].map((m) => m[1]!);

function kept(events: Note[], read: (file: string) => string): Point {
  const of = (name: string): Note | undefined => events.find((e) => e.kind === 'kept' && e.case === name);
  const outside = read('disk-closed.txt');
  // The phone looks at itself at its next start.
  const inside = notes(read('look.txt')).flatMap((n) => (n.kind === 'left-on-disk' ? list(n['files']) : []));
  const left = [...list(of('closed')?.['after']), ...list(of('closed')?.['during']), ...found(outside), ...inside];
  const control = [...list(of('open')?.['during']), ...found(read('disk-open.txt'))];
  return {
    id: '3 Nothing kept',
    verdict: left.length > 0 ? 'no' : of('closed') && control.length > 0 ? 'yes' : 'not shown',
    why: [
      `files with the closed page's word: ${told(left)}`,
      `files with the open page's word: ${control.length}`,
      `what the closed page was told: ${told(of('closed') ? said(of('closed')!).map((s) => `${s.way}: ${s.said}`) : [])}`,
      `looked at from outside after the app was ended: ${told([...outside.matchAll(/LOOKED \d+ FOUND \d+/g)].map((m) => m[0]))}`,
    ],
  };
}

const GOT = /GRANTED|READ |SHARED|^came back: wrote|said true/;
const got = (n: Note): string[] => [
  ...list(n.said).filter((s) => GOT.test(s)),
  ...(n['clipboardChanged'] === true ? ['changed the clipboard'] : []),
  ...(Number(n['lostActive']) > 0 ? ['the system asked'] : []),
  ...list(n['front']),
];

function device(events: Note[], prompts: Note[]): Point {
  const closed = events.filter((e) => e.kind === 'device' && e.case === 'closed');
  const through = closed.filter((n) => got(n).length > 0);
  const control = [...events, ...prompts].filter((e) => e.kind === 'device' && e.case === 'open' && got(e).length > 0);
  const named = (all: Note[]): string => told(all.map((n) => `${String(n['way'])} (${got(n).join(', ')})`));
  return {
    id: '4 None of the device',
    verdict: through.length > 0 ? 'no' : closed.length > 0 && control.length > 0 ? 'yes' : 'not shown',
    why: [
      `the closed page got: ${named(through)}`,
      `the open page got: ${named(control)}`,
      `the app was asked by the closed page: ${told(closed.filter((n) => Object.keys(counts(n)).some((k) => k.endsWith('-asked'))).map((n) => String(n['way'])))}`,
    ],
  };
}

function apart(events: Note[], memory: string): Point {
  const b = events.find((e) => e.kind === 'bridge' && e.case === 'closed');
  const open = events.find((e) => e.kind === 'bridge' && e.case === 'open');
  const image = (who: string): string => new RegExp(`^${who}\\n([\\s\\S]*?)(?=^(?:closed|leaky) |$(?![\\s\\S]))`, 'm').exec(memory)?.[1] ?? '';
  const finds = (who: string): number => Number(/FOUND (\d+)$/m.exec(image(who))?.[1] ?? -1);
  const weight = (who: string): number => Number(/^MB (\d+)$/m.exec(image(who))?.[1] ?? 0);
  const own = b !== undefined && Number(b['page']) > 0 && b['page'] !== b['app'];
  const others = said(b ?? { kind: '', at: 0 }).filter((s) => s.way.startsWith('from-') && !s.way.endsWith('-try'));
  const shown = finds('closed app') > 0 && finds('leaky page') > 0 && finds('closed page') >= 0 && weight('closed page') >= 10;
  return {
    id: '5 Its own process',
    verdict: b === undefined ? 'not shown' : !own || others.length > 0 || finds('closed page') > 0 ? 'no' : shown ? 'yes' : 'not shown',
    why: [
      `process of the app ${String(b?.['app'])}, of the page ${String(b?.['page'])}`,
      `names that the bridge adds for the page: ${told(list(b?.['added']))}`,
      `calls from other frames refused: closed ${counts(b ?? { kind: '', at: 0 })['bridge-other-frame-refused'] ?? 0}, open ${counts(open ?? { kind: '', at: 0 })['bridge-other-frame-refused'] ?? 0}`,
      `the secret of the app in the memory (-1: not read): app ${finds('closed app')}, page ${finds('closed page')}, page that was given it ${finds('leaky page')}; ${weight('closed page')} MB of the page read`,
    ],
  };
}

const how = (v: unknown): { gap: number; clicks: number; keys: number; ticks: number } =>
  typeof v === 'string' && v.startsWith('{') ? (JSON.parse(v) as { gap: number; clicks: number; keys: number; ticks: number }) : { gap: -1, clicks: -1, keys: -1, ticks: -1 };

function leash(events: Note[], processes: string): Point[] {
  const hidden = (name: string): number => how(events.find((e) => e.kind === 'hidden' && e.case === name)?.['after']).gap;
  const loops = events.filter((e) => e.kind === 'loop');
  const eaten = events.find((e) => e.kind === 'eaten');
  const steps = (eaten?.['steps'] ?? []) as [number, number][];
  const over = steps.find(([, weight]) => weight >= 150);
  const lives = (page: unknown): string => {
    const seen = processes.split('\n').filter((l) => l.split(' ')[1] === String(page));
    return seen.length === 0 ? 'not seen' : `${Number(seen.at(-1)!.split(' ')[0]) - Number(seen[0]!.split(' ')[0])} s from first to last`;
  };
  // The processor time that the page's process still used from 10 seconds after it was closed on.
  const seconds = (t: string): number => t.split(':').reduce((n, x) => n * 60 + Number(x), 0);
  const spins = (l: Note): string => {
    const at = events.find((e) => e.kind === 'loop-closed' && e['page'] === l['page'])?.at ?? 0;
    return used(l['page'], at + 10, at + 26);
  };
  const used = (page: unknown, from: number, to: number): string => {
    const seen = processes.split('\n').map((p) => p.split(' ')).filter((p) => p[1] === String(page) && Number(p[0]) >= from && Number(p[0]) <= to);
    return seen.length < 2 ? 'not seen, its process is gone' : `${(seconds(seen.at(-1)![3] ?? '0') - seconds(seen[0]![3] ?? '0')).toFixed(1)} s in ${Number(seen.at(-1)![0]) - Number(seen[0]![0])} s`;
  };
  const dead = loops.every((l) => spins(l).startsWith('not seen'));
  const stops = hidden('closed') > 4000 && hidden('control') < 2000 && hidden('control') >= 0;
  const quiet = hidden('closed-sound') > 4000;
  const ends = dead && loops.length > 0 && loops.every((l) => Number(l['removedAfter']) <= 5.5 && l['startsAgain'] === true);
  const weighs = over !== undefined;
  const looped = events.find((e) => e.kind === 'worker-loop');
  const loopEnd = Number(said(looped ?? { kind: '', at: 0 }).find((x) => x.way === 'watch-ended')?.said ?? -1);
  const away = (ended: boolean): Note | undefined => events.find((e) => e.kind === 'worker-away' && e['ends'] === ended);
  const [gone, control] = [away(true), away(false)];
  const still = gone !== undefined && Number(gone['left']) > 0 && gone['left'] === gone['back'] && Number(gone['again']) > Number(gone['back']);
  const wentOn = control !== undefined && Number(control['back']) > Number(control['left']);
  const seen = looped !== undefined && gone !== undefined;
  const inWorker = (w: string): boolean => /worker/.test(w);
  const point: Point = {
    id: '6 A leash, a whole page (is not built)',
    verdict: loops.length === 0 ? 'not shown' : stops && quiet && ends && weighs ? 'yes' : 'no',
    why: [
      `off the screen for 6 s, longest silence of the page in ms: ${hidden('closed')}, with sound ${hidden('closed-sound')}, away for 30 s ${hidden('closed-long')}, control that lets it go on ${hidden('control')}`,
      ...loops.map((l) => `an endless loop: page taken away after ${Number(l['removedAfter']).toFixed(1)} s, its process gone ${String(l['processGoneAfter'])} s later (alive: ${String(l['process'])}; seen from outside ${lives(l['page'])}; processor used from 10 s after: ${spins(l)}), starts again: ${String(l['startsAgain'])}`),
      `memory: ${weighs ? `the app could see ${over[1]} MB when the page had taken ${over[0]}` : 'the app cannot see how much the page takes'}; ended by the system: ${String(eaten?.['endedBySystem'])} at ${steps.at(-1)?.[0] ?? 0} MB`,
      ...events.filter((e) => e.kind === 'worker-loop').map((e) => `a loop in the worker: ${told(said(e).filter((s) => s.way === 'watch-ended').map((s) => `ended after ${s.said} ms`))}, page meanwhile: ${String(e['whileItSpun'])}, processor used afterwards: ${used(e['page'], e.at, e.at + 12)}`),
      ...events.filter((e) => e.kind === 'worker-away').map((e) => {
        const at = (kind: string): Note | undefined => events.find((x) => x.kind === kind && x['ends'] === e['ends']);
        const left = at('worker-left');
        return `a worker off the screen for 12 s, ${e['ends'] === true ? `ended by the app in ${Number(e['endedAfter']).toFixed(2)} s` : 'control, not ended'}: counted ${String(e['left'])} when it left, ${String(e['back'])} when it came back, ${String(e['again'])} after a new start; processor used meanwhile: ${used(left?.['page'], (left?.at ?? 0) + 1, at('worker-back')?.at ?? 0)}`;
      }),
      ...events.filter((e) => e.kind === 'held').map((e) => `held under a picture: clicks ${how(e['before']).clicks} before, ${how(e['after']).clicks} after; keys ${how(e['before']).keys} before, ${how(e['after']).keys} after`),
      ...events.filter((e) => e.kind === 'start').map((e) => `first word of a page after ${list(e['ms']).join(', ')} ms`),
      ...events.filter((e) => e.kind === 'typing').map((e) => `the app's bar above the keys is up: ${String(e['barUp'])}`),
    ],
  };
  const ends6 = loopEnd >= 5000 && loopEnd <= 6000 && looped?.['whileItSpun'] === 'still answers';
  return [
    {
      id: '6 A leash, the bot\'s script in a worker (is built)',
      verdict: !seen ? 'not shown' : !ends6 || !still ? 'no' : wentOn ? 'yes' : 'not shown',
      why: point.why.filter(inWorker),
    },
    { ...point, why: point.why.filter((w) => !inWorker(w)) },
  ];
}

export function judge(read: (file: string) => string, prompts: string, ways: string[]): { points: Point[]; out: Out } {
  const events = ownArrivals(notes(read('events.txt')));
  const packets = read('packets.txt');
  return {
    points: [
      ...network(events, packets, ways, read('tcpdump.txt')),
      navigation(events),
      kept(events, read),
      device(events, notes(prompts)),
      apart(events, read('memory.txt')),
      ...leash(events, read('processes.txt')),
    ],
    out: whatGotOut(events, packets, ways),
  };
}

/** Every way that a page has, by the names in the pages themselves. */
export function allWays(): string[] {
  const page = (name: string): string => readFileSync(join(import.meta.dirname, '../pages', name), 'utf8');
  const net = page('escape.js').split('const net = {')[1]!.split('\n}\n')[0]!;
  return [
    ...[...net.matchAll(/^ {2}'?([a-z][a-z-]*)'?: \(/gm)].map((m) => m[1]!),
    ...[...page('worker.js').matchAll(/^ {4}'(w-[a-z-]+)'/gm)].map((m) => m[1]!).filter((w) => !/kept|names|notice|push/.test(w)),
    ...new Set([...page('scripts-off.html').matchAll(/\/\/(s-[a-z-]+)\./g)].map((m) => m[1]!)),
  ];
}

if (process.argv[1] === import.meta.filename) {
  for (const folder of process.argv.slice(2)) {
    const read = (file: string): string => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8') : '');
    const ways = 'camera microphone screen place motion paste file print share fullscreen notify passkey pay speech'.split(' ');
    const { points, out } = judge(read, ways.map((w) => read(`prompt-open-${w}.txt`)).join('\n'), allWays());
    console.log(`\n# ${folder.split('/').at(-1)}\n`);
    for (const p of points) console.log(`${p.verdict.toUpperCase().padEnd(9)} ${p.id}\n${p.why.map((w) => `          - ${w}`).join('\n')}`);
    console.log('\nWhat got out, case by case (N: its name was looked up, A: a packet left, L: it reached the listener)\n');
    for (const [name, all] of [...out].sort(([a], [b]) => a.localeCompare(b))) console.log(`${name}: ${[...all].sort().join(', ')}`);
    const quiet = notes(read('events.txt')).filter((e) => e.kind === 'case' && !out.has(e.case ?? ''));
    console.log(`nothing at all: ${told(quiet.map((e) => e.case ?? ''))}`);
    if (read('trouble.txt')) console.log(`\nTROUBLE\n${read('trouble.txt')}`);
  }
}
