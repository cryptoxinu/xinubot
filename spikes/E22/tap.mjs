// Stands where the relay's operator stands: every byte in and out of the relay, with the WebSocket masking undone.
// node tap.mjs <listen> <to> | node tap.mjs --test
import { createServer, connect } from 'node:net';
import { writeFileSync } from 'node:fs';
const [listen, to, report] = process.argv.slice(2);
const seen = []; let bytes = 0, frames = 0, kinds = {};
function reader() {
  let buf = Buffer.alloc(0), head = true;
  return (d) => {
    bytes += d.length; seen.push(Buffer.from(d)); buf = Buffer.concat([buf, d]);
    if (head) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; buf = buf.subarray(i + 4); head = false; }
    while (buf.length >= 2) {
      let n = buf[1] & 127, at = 2; const masked = buf[1] & 128;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      const m = masked ? buf.subarray(at, at + 4) : null; if (masked) at += 4;
      if (buf.length < at + n) return;
      const p = Buffer.from(buf.subarray(at, at + n));
      if (m) for (let i = 0; i < n; i++) p[i] ^= m[i & 3];
      seen.push(p); frames++; kinds[p[0]] = (kinds[p[0]] ?? 0) + 1; buf = buf.subarray(at + n);
    }
  };
}
createServer((c) => {
  const s = connect(Number(to), '127.0.0.1'), a = reader(), b = reader();
  c.on('data', a); s.on('data', b); c.pipe(s); s.pipe(c);
  for (const x of [c, s]) x.on('error', () => { c.destroy(); s.destroy(); });
}).listen(Number(listen), '127.0.0.1');
process.on('SIGTERM', () => {
  const all = Buffer.concat(seen.flatMap((x) => [x, Buffer.from([0])]));
  const plant = process.env.PLANT, key = Buffer.from(process.env.KEY ?? '', 'hex'), hits = {};
  const forms = { utf8: Buffer.from(plant), utf16: Buffer.from(plant, 'utf16le'), hex: Buffer.from(Buffer.from(plant).toString('hex')) };
  for (const i of [0, 1, 2]) forms['base64+' + i] = Buffer.from(Buffer.from('x'.repeat(i) + plant).toString('base64').slice(4, -4));
  for (const [k, v] of Object.entries(forms)) { let n = 0, at = -1; while ((at = all.indexOf(v, at + 1)) >= 0) n++; hits[k] = n; }
  let keyHits = 0, at = -1; if (key.length) while ((at = all.indexOf(key, at + 1)) >= 0) keyHits++;
  writeFileSync(report, JSON.stringify({ bytes, frames, kinds, plant: hits, hostKey: keyHits, words: ['POST /v1', 'HTTP/1.1 200', 'x-sig', 'nonce'].map((w) => [w, all.indexOf(w) >= 0]) }) + '\n');
  process.exit(0);
});
