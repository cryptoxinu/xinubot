/**
 * The optional loopback endpoint (R-147, rule 14). It puts the runtime behind a localhost HTTP socket in the style of
 * the owner's server proxy, for the one parity case that needs an always-listening socket. It is off by default,
 * reachable only from the daemon on 127.0.0.1, and every request carries a bearer token minted at each start and
 * discarded at stop. It adds no capability the runtime lacks.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import type { Logger } from '../../log.ts';

/** Produces the text of one turn for a prompt; the daemon wires this to a bound runtime. */
export type TurnHandler = (prompt: string) => AsyncIterable<string>;

export interface LoopbackControl {
  url(): string;
  token(): string;
  stop(): Promise<void>;
}

const isLoopback = (addr: string | undefined): boolean => {
  if (addr === undefined) return false;
  const a = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  if (a === '::1') return true;
  return isIP(a) === 4 && a.startsWith('127.');
};

export function startLoopback(o: { handle: TurnHandler; log: Logger }): Promise<LoopbackControl> {
  const token = randomBytes(32).toString('base64url');
  const server: Server = createServer((req, res) => void handleRequest(req, res, token, o));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Port 0 lets the OS choose; bound to loopback only, so nothing off-host can reach it.
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address !== null && typeof address === 'object' ? address.port : 0;
      resolve({
        url: () => `http://127.0.0.1:${port}`,
        token: () => token,
        stop: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  o: { handle: TurnHandler; log: Logger },
): Promise<void> {
  const deny = (code: number, why: string): void => {
    res.writeHead(code, { 'content-type': 'text/plain' });
    res.end(why);
  };
  if (!isLoopback(req.socket.remoteAddress)) return deny(403, 'loopback only');
  const auth = req.headers['authorization'];
  if (auth !== `Bearer ${token}`) return deny(401, 'bad token');
  if (req.method !== 'POST' || req.url !== '/turn') return deny(404, 'not found');
  let body = '';
  for await (const chunk of req) body += chunk;
  let prompt: string;
  try {
    const parsed: unknown = JSON.parse(body);
    const text = (parsed as { text?: unknown } | null)?.text;
    if (typeof text !== 'string') return deny(400, 'text required');
    prompt = text;
  } catch {
    return deny(400, 'bad json');
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  try {
    for await (const piece of o.handle(prompt)) res.write(piece);
  } catch (e) {
    o.log.error('claude_plan.loopback', e);
  }
  res.end();
}
