import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import type { JsonObject, PairStatus } from '@xinu/proto';
import { keyHashOf, newKey } from '@xinu/proto/keys';
import { canonicalJson } from '@xinu/proto/signing';
import { BASE, HEADERS, sixDigits } from '@xinu/proto/wire';
import { Client, Connection, HERE, newNonce, refusal, signedHeaders, socketHere } from '../client.ts';
import { Failure, failed, usage } from '../failure.ts';
import { type Output, inputLines } from '../io.ts';
import type { KeyFile } from '../keys.ts';

const ASK_AGAIN_MS = 1000;
const over = (): Failure => failed('not paired: it was declined, or the time ran out');

/** The answer comes from the lines after the code, or from the terminal when stdin held the code alone. */
async function answered(lines: AsyncIterator<string>): Promise<boolean> {
  let next = await lines.next();
  if (next.done === true) {
    try {
      const terminal = await open('/dev/tty', 'r');
      try {
        next = await inputLines(terminal.createReadStream({ autoClose: false })).next();
      } finally {
        await terminal.close();
      }
    } catch {
      throw usage('there is no terminal to answer at');
    }
  }
  const said = next.done === true ? '' : next.value.trim().toLowerCase();
  if (['y', 'yes'].includes(said)) return true;
  if (['n', 'no'].includes(said)) return false;
  throw usage('answer yes or no');
}

/** A code that names the link is for a phone. A command line is on the same Mac and takes the shorter way. */
function codeOf(line: string): { code: string; daemonKeyHash: string; host: string } {
  try {
    const { v, code, daemonKeyHash, host, link } = JSON.parse(line) as Record<string, unknown>;
    if (v === 1 && typeof code === 'string' && typeof daemonKeyHash === 'string') {
      if (typeof host === 'string' && host !== HERE) return { code, daemonKeyHash, host };
      if (typeof link === 'object' && link !== null) return { code, daemonKeyHash, host: HERE };
    }
  } catch {
    // Said below, without the code.
  }
  throw usage('that is not the text of a pairing code');
}

export async function pair(out: Output, file: KeyFile): Promise<void> {
  if (process.stdin.isTTY) out.say('Paste the text of the pairing code:');
  const lines = inputLines();
  const first = await lines.next();
  const qr = codeOf(first.done === true ? '' : first.value);
  if (qr.host === HERE && !existsSync(socketHere()))
    throw failed('Xinu Bot does not run in this account of this computer. Use the command line on its Mac');
  const key = newKey();
  // Until now only the hash of the daemon's key is known, from the screen that showed the code.
  const connection = new Connection(qr.host, (pub) => keyHashOf(pub) === qr.daemonKeyHash);
  try {
    const say = async (body: JsonObject): Promise<JsonObject> => {
      const text = canonicalJson(body);
      const signed = JSON.stringify({ body: text, signature: key.sign(text) });
      const headers = { [HEADERS.nonce]: newNonce() };
      const answer = await connection.send('POST', `${BASE}/pair/complete`, signed, headers, true);
      if (answer.status >= 400) throw refusal(answer);
      return answer.body;
    };
    const { daemonKeyHash } = qr;
    const claimed = await say({
      ...{ v: 1, kind: 'pairing', code: qr.code, daemonKeyHash, name: 'Command line', deviceKind: 'cli' },
      signPub: key.publicKey,
    });
    const deviceId = claimed['deviceId'] as string;
    const digits = sixDigits(connection.daemonPub, key.publicKey);
    if (claimed['sixDigits'] !== digits) throw failed('the digits differ. Do not go on');
    out.put({ deviceId, sixDigits: digits }, `The Mac shows six digits. Here they are: ${digits}`);
    out.say('Are they the same? yes or no');
    const match = await answered(lines);
    await say({ v: 1, kind: 'pairing_answer', deviceId, daemonKeyHash, match }).catch((e: unknown) => {
      throw e instanceof Failure && e.code === 'not_found' ? over() : e;
    });
    if (!match) throw failed('not paired');
    out.say('Now confirm it at the Mac.');

    const path = `${BASE}/pair/status`;
    for (;;) {
      const headers = signedHeaders({ key, deviceId: key.keyId, epoch: '' }, 'GET', path);
      const answer = await connection.send('GET', path, '', headers, true);
      if (answer.status < 400) {
        const { epoch } = answer.body as unknown as PairStatus;
        const pairing = { key, deviceId, daemonPub: connection.daemonPub, host: qr.host, epoch };
        file.write(pairing);
        const client = new Client(pairing, () => undefined);
        await client.get('/inbox').finally(() => client.close());
        out.put({ paired: deviceId }, `Paired as ${deviceId}.`);
        return;
      }
      if (answer.body['code'] === 'not_found') throw over();
      if (answer.body['code'] !== 'pairing_pending') throw refusal(answer);
      await wait(ASK_AGAIN_MS);
    }
  } finally {
    connection.close();
  }
}
