// A relay operator who changes bytes: flips one bit near the end of many large pieces, both ways.
import { createServer, connect } from 'node:net';
import { Transform } from 'node:stream';
const [listen, to] = process.argv.slice(2); let n = 0;
const flip = () => { let seen = 0; return new Transform({ transform(d, _, cb) { seen += d.length; if (seen > 6000 && d.length > 300 && Math.random() < 0.08) { d = Buffer.from(d); d[d.length - 40] ^= 4; n++; } cb(null, d); } }); };
createServer((c) => { const s = connect(Number(to), '127.0.0.1'); c.pipe(flip()).pipe(s); s.pipe(flip()).pipe(c); for (const x of [c, s]) { x.on('error', () => {}); x.on('close', () => { c.destroy(); s.destroy(); }); } }).listen(Number(listen), '127.0.0.1');
setInterval(() => console.log(n), 2000);
