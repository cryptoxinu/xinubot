/**
 * Builds made-up npm packages for the Claude-runtime install tests: a gzipped ustar tarball (what the registry serves,
 * with the leading `package/`) and a loopback registry that serves exactly the bytes it was given. No real network, no
 * real package: the installer's fetch, digest check and unpack are exercised against these alone.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';

/** A tarball member: a path (given with its `package/` prefix), its bytes, and the type for the symlink/dir cases. */
export interface Member {
  name: string;
  bytes?: Uint8Array;
  /** `0` file, `5` dir, `2` symlink, `1` hard link (the last two are the refused cases). */
  type?: '0' | '1' | '2' | '5';
  link?: string;
  /** The unix mode in the header; defaults to 0o644. A 0o755 file proves the exec bit is kept (LN-1). */
  mode?: number;
}

function octalField(n: number, len: number): Buffer {
  return Buffer.from(
    n
      .toString(8)
      .padStart(len - 1, '0')
      .slice(-(len - 1)) + '\0',
    'ascii',
  );
}

/** One 512-byte ustar header with a correct checksum. */
function header(m: Member): Buffer {
  const h = Buffer.alloc(512);
  h.write(m.name.slice(0, 100), 0, 'utf8');
  octalField(m.mode ?? 0o644, 8).copy(h, 100);
  octalField(0, 8).copy(h, 108);
  octalField(0, 8).copy(h, 116);
  octalField(m.bytes?.length ?? 0, 12).copy(h, 124);
  octalField(0, 12).copy(h, 136);
  h.write(m.type ?? '0', 156, 'ascii');
  if (m.link !== undefined) h.write(m.link.slice(0, 100), 157, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  h.write('        ', 148, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0').slice(-6) + '\0 ', 148, 'ascii');
  return h;
}

/** A gzipped ustar tarball from members. */
export function tgz(members: Member[]): Uint8Array {
  const parts: Buffer[] = [];
  for (const m of members) {
    parts.push(header(m));
    if (m.bytes !== undefined && m.bytes.length > 0) {
      parts.push(Buffer.from(m.bytes));
      const pad = (512 - (m.bytes.length % 512)) % 512;
      if (pad > 0) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

/** A member that is a plain file under `package/`. */
export const member = (name: string, text: string): Member => ({
  name: `package/${name}`,
  bytes: Buffer.from(text),
});

/** The `sha512-<base64>` integrity of some bytes, as a pin records it. */
export const sha512 = (b: Uint8Array): string => `sha512-${createHash('sha512').update(b).digest('base64')}`;

/** A loopback registry that serves each path's exact bytes; returns its base URL. Closed when the test ends. */
export async function fakeRegistry(t: TestContext, tarballs: Record<string, Uint8Array>): Promise<string> {
  const server: Server = createServer((req, res) => {
    const body = tarballs[req.url ?? ''];
    if (body === undefined) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.end(Buffer.from(body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}
