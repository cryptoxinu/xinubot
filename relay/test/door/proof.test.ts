import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Proof } from '../../src/proof.ts';

const HEAD = 'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n\r\n';
const frame = (...body: number[]): Buffer => Buffer.from([0x82, body.length, ...body]);
const CHALLENGE = frame(0, ...Array<number>(16).fill(7));

test('the word of the relay is found wherever the pieces are cut', () => {
  const whole = Buffer.concat([Buffer.from(HEAD), CHALLENGE, frame(2)]);
  for (let cut = 1; cut < whole.length; cut++) {
    const proof = new Proof();
    assert.equal(proof.read(whole.subarray(0, cut)), null, `before ${cut}`);
    assert.equal(proof.read(whole.subarray(cut)), 'admitted', `after ${cut}`);
  }
});

test('a refusal, another answer and anything unknown are no proof', () => {
  const said = (...pieces: (string | Buffer)[]): string | null =>
    new Proof().read(Buffer.concat(pieces.map((p) => Buffer.from(p as string))));
  assert.equal(said(HEAD, CHALLENGE, frame(3, 1, 65)), 'refused');
  assert.equal(said('HTTP/1.1 400 Bad Request\r\n\r\n'), 'refused');
  assert.equal(said(HEAD, frame(7, 2)), 'refused');
  assert.equal(said(HEAD, frame()), 'refused');
  assert.equal(said(HEAD, Buffer.from([0x82, 126, 1, 0])), 'refused');
  assert.equal(said(HEAD, CHALLENGE), null, 'the caller has not answered yet');
  assert.equal(said(HEAD, Buffer.from([0x89, 1, 2]), frame(2)), 'admitted', 'a ping is not the word');
  assert.equal(said('x'.repeat(5000)), 'refused');
});
