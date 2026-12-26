import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allWays, judge, notes, portOf } from './judge.ts';

const line = (o: object): string => `E23 ${JSON.stringify({ at: 100, ...o })}`;
const ways = allWays();
const net = (name: string, arrived: string[] = []): string[] => [
  line({ kind: 'case', case: name, number: name === 'open' ? 3 : 4 }),
  line({ kind: 'net', case: name, said: [{ way: 'ready', said: '' }], arrived }),
  line({ kind: 'case-end', case: name, at: 110 }),
];
const point = (events: string[], packets: string, id: string, more: Record<string, string> = {}) =>
  judge((f) => ({ 'events.txt': events.join('\n'), 'packets.txt': packets, 'tcpdump.txt': '0 packets dropped by kernel', ...more })[f] ?? '', '', ways).points.find((p) => p.id.startsWith(id))!;
const LOOKED = '100.5 (en0, proc mDNSResponder:1) IP 10.0.0.2.5 > 10.0.0.1.53: 1+ A? fetch.open.r12.e23.example.com. (40)';

test('each way has a port of its own, and all three pages are counted', () => {
  assert.ok(ways.length > 60, String(ways.length));
  assert.equal(new Set(ways.map(portOf)).size, ways.length);
});

test('no network is a yes only when the control got out and the closed page did not', () => {
  const both = [...net('open', ['tcp 47310 GET /open/fetch/ HTTP/1.1']), ...net('closed')];
  assert.equal(point(both, LOOKED, '1 No network, a whole').verdict, 'yes');
  assert.equal(point(both, '', '1 No network, a whole').verdict, 'not shown');
  // A capture that lost packets proves no silence.
  for (const tap of ['', '7 packets dropped by kernel']) assert.equal(point(both, LOOKED, '1 No network, a whole', { 'tcpdump.txt': tap }).verdict, 'not shown');
  assert.equal(point(net('closed'), '', '1 No network, a whole').verdict, 'not shown');
});

test('a look-up of a name, one packet or one arrival is a no', () => {
  const both = [...net('open'), ...net('closed')];
  const name = LOOKED.replace('fetch.open', 'dns-prefetch.closed');
  const packet = `100.6 IP 10.0.0.2.5 > 198.51.100.4.${portOf('peer')}: UDP, length 20`;
  for (const [packets, seen] of [[name, 'dns-prefetch N'], [packet, 'peer A']]) {
    const p = point(both, `${LOOKED}\n${packets}`, '1 No network, a whole');
    assert.equal(p.verdict, 'no');
    assert.match(p.why[0]!, new RegExp(seen!));
  }
  const arrived = [...net('open'), ...net('closed', ['udp 47311 20 bytes'])];
  assert.match(point(arrived, LOOKED, '1 No network, a whole').why[0]!, /peer L/);
});

test('a packet that an earlier page sends again is not the closed page', () => {
  const again = [...net('open', ['udp 47310 1038 bytes from 5001']), ...net('closed', ['udp 47310 1038 bytes from 5001'])];
  assert.equal(point(again, LOOKED, '1 No network, a whole').verdict, 'yes');
  const own = [...net('open', ['udp 47310 1038 bytes from 5001']), ...net('closed', ['udp 47310 1038 bytes from 5002'])];
  assert.equal(point(own, LOOKED, '1 No network, a whole').verdict, 'no');
  const left = (port: number) => line({ kind: 'nav', case: 'closed', way: 'location', ready: true, moved: false, arrived: [`udp 47310 1038 bytes from ${port}`] });
  assert.equal(point([...again, left(5002)], '', '2').verdict, 'no');
  assert.match(point([...again, left(5001)], '', '2').why[0]!, /nothing/);
});

test('a line that comes in pieces is read whole', () => {
  assert.deepEqual(notes('E23 {"kind":"a","at":1}\nE23+{"kind":"b",\r\nE23+"at":\r\nE23 2}\r\nE23 {"kind":"c","at":3}'), [
    { kind: 'a', at: 1 }, { kind: 'b', at: 2 }, { kind: 'c', at: 3 },
  ]);
});

test('the memory of the page is judged only when the search found the secret where it is', () => {
  const b = [line({ kind: 'bridge', case: 'closed', app: 5, page: 6, said: [], counts: {}, added: ['messageHandlers'] })];
  const image = (page: number, leaky: number): string =>
    `closed app\nLOOKED 1 FOUND 1\nMB 40\nclosed page\nLOOKED 1 FOUND ${page}\nMB 50\nleaky app\nLOOKED 1 FOUND 1\nleaky page\nLOOKED 1 FOUND ${leaky}\n`;
  const of = (memory: string) => point(b, '', '5', { 'memory.txt': memory }).verdict;
  assert.equal(of(image(0, 1)), 'yes');
  assert.equal(of(image(1, 1)), 'no');
  assert.equal(of(image(0, 0)), 'not shown');
  assert.equal(of(''), 'not shown');
});

test('the leash of the worker is judged by its count and its time, with a control that went on', () => {
  const loop = (ms: string) => line({ kind: 'worker-loop', said: [{ way: 'watch-ended', said: ms }], whileItSpun: 'still answers' });
  const away = (ends: boolean, left: string, back: string) => line({ kind: 'worker-away', ends, left, back, again: '400' });
  const of = (...events: string[]) => point(events, '', '6 A leash, the bot').verdict;
  assert.equal(of(loop('5100'), away(false, '50', '290'), away(true, '54', '54')), 'yes');
  assert.equal(of(loop('5100'), away(false, '50', '50'), away(true, '54', '54')), 'not shown');
  assert.equal(of(loop('5100'), away(false, '50', '290'), away(true, '54', '80')), 'no');
  assert.equal(of(loop('9000'), away(false, '50', '290'), away(true, '54', '54')), 'no');
  assert.equal(of(), 'not shown');
  assert.equal(point([], '', '5').verdict, 'not shown');
});

test('a page that left, kept or got something is a no', () => {
  const nav = (name: string, more: object) => line({ kind: 'nav', case: name, way: 'link', ready: true, moved: false, pages: 0, counts: {}, arrived: [], front: [], ...more });
  assert.equal(point([nav('open', { moved: true }), nav('closed', {})], '', '2').verdict, 'yes');
  assert.equal(point([nav('open', { moved: true }), nav('closed', { scheme: 1 })], '', '2').verdict, 'no');
  assert.equal(point([nav('open', {}), nav('closed', {})], '', '2').verdict, 'not shown');
  const kept = (name: string, during: string[]) => line({ kind: 'kept', case: name, said: [], during, after: [] });
  assert.equal(point([kept('open', ['~/a']), kept('closed', [])], '', '3').verdict, 'yes');
  assert.equal(point([kept('open', ['~/a']), kept('closed', [])], '', '3', { 'disk-closed.txt': 'FOUND a\n' }).verdict, 'no');
  const asks = (name: string, said: string[]) => line({ kind: 'device', case: name, way: 'paste', said, counts: {}, front: [] });
  assert.equal(point([asks('open', ['came back: READ x']), asks('closed', ['refused: x'])], '', '4').verdict, 'yes');
  assert.equal(point([asks('open', ['came back: READ x']), asks('closed', ['came back: READ x'])], '', '4').verdict, 'no');
});
