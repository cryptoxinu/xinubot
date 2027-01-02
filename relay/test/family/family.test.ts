import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Key } from '../support/client.ts';
import type { Told } from './end.ts';
import { byCommand } from '../../../tools/src/skips.ts';

// A relay has an address of each family, and the system lets nobody connect over IPv6. The library, our relay and the
// network are real; only the refusal is ours (`refuse.c`). `sh relay/test/family.sh` builds the home that this needs.

const { XINU_IROH, XINU_RELAY = '', XINU_REFUSE = '' } = process.env;
const o = {
  skip: XINU_IROH === undefined && byCommand('no network of its own', 'relay/test/family/family.test.ts'),
  timeout: 60_000,
};

const NAME = 'relay.test';
const PORT = 8080;
const URL_OF_RELAY = `http://${NAME}:${PORT}/`;
const FOUR = '198.51.100.9';
const SIX = '20010db8000100000000000000000009';
/** The library waits 50 ms for the family that it likes better, and 250 ms before it tries a second address beside a slow one. */
const LATE_MS = 120;
/** After a refusal it may lose this much, and no owner sees that. Less than the 250 ms, so that it is the refusal that counts. */
const AT_ONCE_MS = 100;

const now = (): number => Number(process.hrtime.bigint()) / 1e6;
const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

/** The names of this home: both addresses of the relay, IPv4 so much later. */
class Names {
  lateMs = 0;
  /** When an answer with the address for IPv4 left. */
  readonly fours: number[] = [];

  static async open(): Promise<Names> {
    const names = new Names();
    const socket = createSocket('udp4');
    socket.on('message', (asked, from) => {
      // The question ends with its kind and class; its name is a row of words with their lengths before them.
      let end = 12;
      const words: string[] = [];
      for (let n = asked[end] ?? 0; n > 0; n = asked[end] ?? 0) {
        words.push(asked.toString('latin1', end + 1, end + 1 + n));
        end += n + 1;
      }
      const kind = asked.readUInt16BE(end + 1);
      const isRelay = words.join('.').toLowerCase() === NAME;
      const address = Buffer.from(kind === 28 ? SIX : FOUR.split('.').map(Number).map(hex).join(''), 'hex');
      const has = isRelay && (kind === 1 || kind === 28);
      const head = Buffer.alloc(12);
      asked.copy(head, 0, 0, 2);
      head.writeUInt16BE(isRelay ? 0x8580 : 0x8583, 2);
      head.writeUInt16BE(1, 4);
      head.writeUInt16BE(has ? 1 : 0, 6);
      const answer = Buffer.from([0xc0, 12, 0, kind, 0, 1, 0, 0, 0, 0, 0, address.length, ...address]);
      const said = Buffer.concat([head, asked.subarray(12, end + 5), ...(has ? [answer] : [])]);
      const send = (): void => {
        if (has && kind === 1) names.fours.push(now());
        socket.send(said, from.port, from.address);
      };
      setTimeout(send, kind === 1 ? names.lateMs : 0);
    });
    await new Promise<void>((r) => socket.bind(53, '127.0.0.1', r));
    socket.unref();
    return names;
  }
}
const hex = (n: number): string => n.toString(16).padStart(2, '0');

interface Try {
  family: 4 | 6;
  at: number;
}

/** Runs an end of the link in this home, and reads what it tried to open to the relay. */
async function live(t: TestContext, seed: Buffer, more: string[]): Promise<{ told: Told; tries: Try[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'family-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'tries');
  const child = spawn(process.execPath, [here('end.ts'), URL_OF_RELAY, ...more], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, LD_PRELOAD: XINU_REFUSE, XINU_TRIES: log, XINU_SEED: seed.toString('hex') },
  });
  t.after(() => child.kill('SIGKILL'));
  let said = '';
  child.stdout.on('data', (d: Buffer) => (said += d.toString()));
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 0, 'the end of the link ended by itself');
  const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  const tries = lines
    .map((line) => line.split(' ').map(Number))
    .filter(([, port]) => port === PORT)
    .map(([family, , at = 0]): Try => ({ family: family === 6 ? 6 : 4, at: at / 1e6 }));
  const told = JSON.parse(said) as Told;
  t.diagnostic(`${JSON.stringify(told)}, tried: ${tries.map((one) => one.family).join(' ')}`);
  return { told, tries };
}

describe('a relay with an address of each family, where IPv6 is refused', o, () => {
  const seed = randomBytes(32);
  let names: Names;

  before(async () => {
    if (o.skip !== false) return;
    names = await Names.open();
    const relay = spawn(process.execPath, [here('../../src/main.ts')], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...{ PATH: process.env['PATH'], TMPDIR: process.env['TMPDIR'], RELAY_BIN: XINU_RELAY },
        ...{ HOST_KEYS: new Key(seed).hex, RELAY_URL: URL_OF_RELAY, PORT: String(PORT) },
      },
    });
    process.on('exit', () => relay.kill());
    const isWell = async (): Promise<boolean> =>
      (await fetch(`http://${FOUR}:${PORT}/healthz`).catch(() => null))?.status === 200;
    for (const until = now() + 15_000; !(await isWell());) {
      assert.ok(now() < until, 'the relay runs');
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  test('it is reached over IPv4 at once after the refusal', o, async (t) => {
    names.lateMs = LATE_MS;
    const { told, tries } = await live(t, seed, ['15']);
    const refused = tries.filter((one) => one.family === 6);
    assert.ok(refused.length > 0, 'IPv6 was tried first and refused');
    assert.ok(told.isConnected && told.onlineMs !== null, 'the relay is reached over IPv4');
    for (const { at } of refused) {
      const next = tries.find((one) => one.family === 4 && one.at >= at);
      assert.ok(next, 'IPv4 is tried after each refusal');
      const known = Math.max(at, ...names.fours.filter((four) => four <= next.at));
      t.diagnostic(`IPv4 was tried ${(next.at - known).toFixed(1)} ms after it could be`);
      assert.ok(next.at - known < AT_ONCE_MS, `and at once, not after ${next.at - known} ms`);
    }
  });

  test('with both addresses at hand nothing is lost', o, async (t) => {
    names.lateMs = 0;
    const { told } = await live(t, seed, ['15']);
    assert.ok(told.isConnected && told.onlineMs !== null, 'the relay is reached');
    assert.ok(told.onlineMs < 5000, `within 5 s, not ${told.onlineMs} ms`);
  });

  // Runs last: it takes IPv4 away from the home.
  test('a home without IPv4 has no relay, and the direct way works', o, async (t) => {
    execFileSync('ip', ['-4', 'addr', 'flush', 'dev', 'home']);
    names.lateMs = 0;
    const { told, tries } = await live(t, seed, ['12', '[2001:db8:1::1]']);
    assert.equal(told.heard, 'a word', 'a direct call over IPv6 gets through');
    assert.ok(
      [4, 6].every((family) => tries.some((one) => one.family === family)),
      'both addresses of the relay were tried',
    );
    assert.ok(told.onlineMs === null && !told.isConnected, 'and it says that no relay is reached');
  });
});
