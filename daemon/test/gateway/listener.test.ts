import assert from 'node:assert/strict';
import { type Duplex, duplexPair } from 'node:stream';
import { test } from 'node:test';
import { sha256Hex, verifySignature } from '@xinu/proto/signing';
import { PROTOCOL, helloText } from '@xinu/proto/wire';
import type { Listener } from '../../src/gateway/ports.ts';
import { settle } from '../support/fake-clock.ts';
import { fakeGateway } from '../support/fake-gateway.ts';
import { until } from '../support/scripted-client.ts';

/** A way to the host that is no port and no socket of the system: pairs of streams in memory. */
class Handed implements Listener {
  readonly address = 'my-mac.example';
  readonly names = [this.address];
  readonly port = 0;
  closed = false;
  #take: ((c: Duplex) => void) | null = null;

  open(take: (c: Duplex) => void): Promise<void> {
    this.#take = take;
    return Promise.resolve();
  }

  close(): void {
    this.closed = true;
  }

  /** What a device gets back for these bytes. */
  dial(words: string): { got: () => string; ended: () => boolean; say: (more: string) => void } {
    const [here, there] = duplexPair();
    let text = '';
    let ended = false;
    here.on('data', (part: Buffer) => (text += part.toString()));
    here.on('end', () => (ended = true));
    this.#take?.(there);
    here.write(words);
    return { got: () => text, ended: () => ended, say: (more) => void here.write(more) };
  }
}

const greeting = (nonce: string, host: string): string => {
  const body = JSON.stringify({ nonce, protocol: PROTOCOL });
  const head = [`POST /v1/hello HTTP/1.1`, `Host: ${host}`, `Content-Length: ${body.length}`];
  return `${head.join('\r\n')}\r\n\r\n${body}`;
};

test('listener.one_seam: the gateway serves whatever connection it is handed, and proves its key on it', async (t) => {
  const listener = new Handed();
  const g = await fakeGateway(t, { listener });
  const { qr, pairingId } = g.host.port('pairing').begin();
  assert.equal((JSON.parse(qr) as { host: string }).host, 'my-mac.example', 'the code names its address');
  g.host.port('pairing').cancel(pairingId);

  const nonce = Buffer.alloc(16, 3).toString('base64url');
  const line = listener.dial(greeting(nonce, 'my-mac.example'));
  await until(() => line.got().includes('"signature"'), 'the greeting');
  const answer = JSON.parse(line.got().split('\r\n\r\n')[1] ?? '') as Record<string, string>;
  assert.equal(answer['daemonPub'], g.identity.publicKey);
  assert.ok(
    verifySignature(
      helloText({ nonce, protocol: PROTOCOL }),
      answer['signature'] ?? '',
      g.identity.publicKey,
    ),
  );

  // Without a device key it reaches the greeting and nothing else, under the names of the listener alone.
  line.say('GET /v1/inbox HTTP/1.1\r\nHost: my-mac.example\r\n\r\n');
  await until(() => line.got().includes('HTTP/1.1 401'), 'the refusal');
  const other = listener.dial(greeting(nonce, `127.0.0.1:${sha256Hex('').length}`));
  await until(() => other.got().includes('HTTP/1.1 401'), 'the refusal of another name');

  const open = listener.dial('GET /v1/inbox HTTP/1.1\r\n');
  await settle();
  await g.stop();
  assert.equal(listener.closed, true);
  await until(open.ended, 'the end of a connection that was open');
});

test(
  'listener.one_seam: a head that does not come is cut off on any connection',
  { timeout: 20_000 },
  async (t) => {
    const listener = new Handed();
    await fakeGateway(t, { listener });
    const line = listener.dial('GET /v1/inbox HTTP/1.1\r\nHost: my-');
    await until(() => line.got().includes('HTTP/1.1 400') && line.ended(), 'the cut');
  },
);
