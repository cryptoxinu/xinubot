// A stand-in for xinud: signed requests, one WebSocket, a 25 MB file. No dependency.
import { createServer } from 'node:http';
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { unlinkSync } from 'node:fs';

const where = process.argv[2] ?? '47999';
const id = generateKeyPairSync('ed25519');
const pub = id.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
const file = randomBytes(25 * 1024 * 1024);
const nonces = new Set();
let served = 0, repeats = 0;
const ops = new Set(), log = [], readers = new Set();

function signed(req, body) {
  const h = req.headers;
  const key = createPublicKey({ key: Buffer.from(h['x-key'] ?? '', 'base64'), format: 'der', type: 'spki' });
  const digest = createHash('sha256').update(body).digest('hex');
  const text = [req.method, req.url, digest, h['x-time'], h['x-nonce']].join('\n');
  if (Math.abs(Date.now() - Number(h['x-time'])) > 60000 || nonces.has(h['x-nonce'])) return false;
  nonces.add(h['x-nonce']);
  return verify('sha256', Buffer.from(text), key, Buffer.from(h['x-sig'] ?? '', 'base64'));
}
const server = createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    served++;
    const body = Buffer.concat(parts);
    const send = (status, b) => { res.writeHead(status, { 'content-length': b.length }); res.end(b); };
    if (req.url === '/v1/hello') {
      return send(200, Buffer.from(JSON.stringify({ pub: pub.toString('base64'), sig: sign(null, body, id.privateKey).toString('base64') })));
    }
    if (req.url === '/count') return send(200, Buffer.from(String(served)));
    let ok = false;
    try { ok = signed(req, body); } catch { ok = false; }
    if (!ok) return send(401, Buffer.from('{}'));
    if (req.url.startsWith('/v1/file')) return send(200, file.subarray(0, Number(new URL(req.url, 'http://x').searchParams.get('mb') ?? 25) * 1048576));
    if (req.url === '/v1/message') {
      const op = body.toString();
      if (ops.has(op)) repeats++;
      else { ops.add(op); log.push(op); readers.forEach((r) => r()); }
      return send(200, Buffer.from('{}'));
    }
    if (req.url === '/v1/truth') return send(200, Buffer.from(JSON.stringify({ messages: log.length, repeatsAnswered: repeats })));
    return send(200, req.url === '/v1/echo' ? body : Buffer.from(JSON.stringify({ got: body.length })));
  });
});
function frame(text) {
  const b = Buffer.from(text);
  const head = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]);
  return Buffer.concat([head, b]);
}
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const every = Number(new URL(req.url, 'http://x').searchParams.get('every') ?? 0);
  let seq = 0;
  const timers = [setInterval(() => socket.write(frame(JSON.stringify({ type: 'ping', at: Date.now() }))), 15000)];
  if (every) timers.push(setInterval(() => socket.write(frame(JSON.stringify({ seq: ++seq, at: Date.now() }))), every));
  const after = new URL(req.url, 'http://x').searchParams.get('after');
  if (after !== null) {
    let at = Number(after);
    const more = () => { while (at < log.length) { at++; socket.write(frame(JSON.stringify({ seq: at }))); } };
    readers.add(more); more();
    socket.on('close', () => readers.delete(more));
  }
  let buf = Buffer.alloc(0);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 6) {
      let n = buf[1] & 127, at = 2;
      if (n === 126) { n = buf.readUInt16BE(2); at = 4; }
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), out = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) out[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      socket.write(frame(out.toString()));
    }
  });
  const end = () => { timers.forEach(clearInterval); socket.destroy(); };
  socket.on('close', end); socket.on('error', end); socket.on('end', end);
});
if (where.startsWith('/')) { try { unlinkSync(where); } catch {} server.listen(where); }
else server.listen(Number(where), '127.0.0.1');
console.log(JSON.stringify({ daemon: where, pub: pub.toString('base64') }));
