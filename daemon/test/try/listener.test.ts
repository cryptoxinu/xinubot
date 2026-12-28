import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { onEnd } from '../support/on-end.ts';
import { sentWhile, wholeMac } from '../support/packet-listener.ts';

/* Whoever counts the packets of a try-out on a Mac (`packets-mac.sh`) counts those of the try-out. */

const NAME = 'c0ffee.example';
/** As `tcpdump -k NP` writes them. */
const by = (who: string, what: string): string =>
  `12:00:00.000000 (en0, proc ${who}, out) IP 192.0.2.1.5000 > 192.0.2.2.53: ${what}\n`;

function heard(t: TestContext): { file: string; hears: (...lines: string[]) => void } {
  const folder = mkdtempSync(join(tmpdir(), 'xd-'));
  onEnd(t, () => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'heard');
  writeFileSync(file, '');
  return { file, hears: (...lines) => appendFileSync(file, lines.join('')) };
}

test('try.packets: what the system and others send is not counted, also before the program has begun', async (t) => {
  const { file, hears } = heard(t);
  hears(by('kernel_task:0', 'UDP'), by('kernel_task:0', 'UDP'), by('other:41', 'UDP'));
  const sent = await sentWhile(wholeMac(file, 0), NAME, () => {
    hears(by('kernel_task:0', 'UDP'), by('node:4', 'UDP'), by('other:421', 'UDP'));
    hears(by('node:42', 'UDP'), by('mDNSResponder:7', `A? ${NAME}.`));
    return Promise.resolve(42);
  });
  assert.equal(sent, 2);
});

test('try.packets: a count below nothing is no result, and neither is one of nobody', async (t) => {
  const { file, hears } = heard(t);
  hears(by('mDNSResponder:7', `A? ${NAME}.`));
  const ear = wholeMac(file, 0);
  await assert.rejects(
    sentWhile(ear, NAME, () => {
      writeFileSync(file, '');
      return Promise.resolve(42);
    }),
    /whoever counts is wrong/,
  );
  await assert.rejects(
    sentWhile(ear, NAME, () => Promise.resolve(0)),
    /nobody knows its number/,
  );
});
