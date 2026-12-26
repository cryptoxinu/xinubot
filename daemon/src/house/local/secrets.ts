import type { Duplex } from 'node:stream';
import { XinuError } from '../../errors.ts';
import type { SecretSide } from '../ports.ts';
import { linesOf } from '../lines.ts';
import type { WaysOut } from './ways-out.ts';

type Ask =
  { id: number; op: 'read'; name: string } | { id: number; op: 'store'; name: string; value: string };
type Answer = { id: number; value: string | null } | { id: number; failed: true };

/**
 * `xinu-house`'s end: the store of the one who started it, by one line for each request. No secret goes to a file here.
 * What that one says unasked is for `ways`.
 */
export function secretsOver(stream: Duplex, ways?: WaysOut): SecretSide {
  const waiting = new Map<number, { resolve: (v: string | null) => void; reject: (e: Error) => void }>();
  let next = 1;
  const gone = (): Error => new XinuError('conflict', 'nobody keeps the secrets of the house');
  stream.once('close', () => {
    ways?.forget();
    for (const w of waiting.values()) w.reject(gone());
    waiting.clear();
  });
  linesOf(stream, (line) => {
    const m = JSON.parse(line) as Answer | { waysOut: unknown };
    if (!('id' in m)) {
      ways?.hear(m);
      return;
    }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if ('failed' in m) w?.reject(gone());
    else w?.resolve(m.value);
  });
  const ask = (m: { op: 'read'; name: string } | { op: 'store'; name: string; value: string }) =>
    new Promise<string | null>((resolve, reject) => {
      if (!stream.writable) throw gone();
      const id = next++;
      waiting.set(id, { resolve, reject });
      stream.write(`${JSON.stringify({ id, ...m })}\n`);
    });
  return {
    async secretStore(name, value) {
      await ask({ op: 'store', name, value: Buffer.from(value).toString('base64') });
    },
    async secretRead(name) {
      const value = await ask({ op: 'read', name });
      return value === null ? null : Uint8Array.from(Buffer.from(value, 'base64'));
    },
  };
}

/** The other end. */
export function serveSecrets(stream: Duplex, side: SecretSide): void {
  linesOf(stream, (line) => {
    const m = JSON.parse(line) as Ask;
    const work =
      m.op === 'read'
        ? side.secretRead(m.name)
        : side.secretStore(m.name, Buffer.from(m.value, 'base64')).then(() => null);
    const say = (a: Answer): void => {
      if (stream.writable) stream.write(`${JSON.stringify(a)}\n`);
    };
    work.then(
      (v) => say({ id: m.id, value: v === null ? null : Buffer.from(v).toString('base64') }),
      () => say({ id: m.id, failed: true }),
    );
  });
}
