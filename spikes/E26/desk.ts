import { execFileSync } from 'node:child_process';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { type IncomingMessage, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline/promises';

/**
 * The Mac's end of spike E26. It takes one sealed code from the phone, puts it on the pasteboard for "Add" in Rooms, and
 * tells the phone how it ended. The code is neither printed nor kept, and it leaves the pasteboard at the answer.
 */
const PORT = 8026;
const MOST = 1024;
const [NONCE, TAG] = [12, 16];

const key = randomBytes(32);
const own = Object.values(networkInterfaces())
  .flatMap((all) => all ?? [])
  .find((a) => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address));
if (own === undefined) throw new Error('this Mac has no address in a home network');
const copy = (text: string): void => void execFileSync('/usr/bin/pbcopy', { input: text });
const person = createInterface({ input: process.stdin, output: process.stdout });

async function codeIn(request: IncomingMessage): Promise<string> {
  let sealed = Buffer.alloc(0);
  for await (const part of request) {
    sealed = Buffer.concat([sealed, part as Buffer]);
    if (sealed.length > MOST) throw new Error('too long');
  }
  const open = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, NONCE), { authTagLength: TAG });
  open.setAuthTag(sealed.subarray(-TAG));
  return Buffer.concat([open.update(sealed.subarray(NONCE, -TAG)), open.final()]).toString('utf8');
}

let isBusy = false;
async function add(request: IncomingMessage): Promise<number> {
  if (isBusy) return 409;
  isBusy = true;
  try {
    const code = await codeIn(request).catch(() => null);
    if (code === null) return 400;
    copy(code);
    const from = performance.now();
    const said = await person.question('A code is on the pasteboard. Paste it in Rooms. Is its tile there? (y/n) ');
    copy('');
    console.log(`${((performance.now() - from) / 1000).toFixed(1)} s from the code to the answer`);
    return said.trim().toLowerCase() === 'y' ? 200 : 422;
  } finally {
    isBusy = false;
  }
}

createServer((request, response) => {
  const done = request.method === 'POST' ? add(request) : Promise.resolve(204);
  void done.catch(() => 500).then((status) => response.writeHead(status).end());
}).listen(PORT, own.address, () => {
  copy(`http://${own.address}:${PORT}/#${key.toString('base64')}`);
  console.log('The line for the phone is on the pasteboard. Paste it into E26 on the iPhone.');
});
