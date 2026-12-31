// The pages of T08 to T10, and what they sent: one line for each, written to the file that is given.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [, , port, file] = process.argv;
writeFileSync(file, '');
const page = (body) => `<!doctype html><meta charset="utf-8"><title>Fixture</title><style>body{font:18px sans-serif;margin:40px}</style>${body}`;
const pages = {
  '/form': `<h1>Order</h1><form action="/sent"><p><label>Name <input name="name"></label><p><label>Colour <select name="colour"><option>Red<option>Green<option>Blue</select></label>
<p><label><input type="checkbox" name="gift" value="yes"> As a gift</label><p><button>Place it</button></form>`,
  '/long': `<h1>Long page</h1>${Array.from({ length: 200 }, (_, i) => `<p>Paragraph ${i + 1} of the long page.</p>`).join('')}<button onclick="location='/sent?long=yes'">At the end</button>`,
  '/canvas': `<h1>Drawing</h1><canvas id="c" width="600" height="300" style="display:block"></canvas><script>
const c=document.getElementById('c'),g=c.getContext('2d');g.fillStyle='#ddd';g.fillRect(0,0,600,300);g.fillStyle='#c00';g.fillRect(400,200,80,60);
c.onclick=(e)=>{location='/sent?canvas='+(e.offsetX>=400&&e.offsetX<480&&e.offsetY>=200&&e.offsetY<260?'hit':'missed')}</script>`,
};
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/sent') appendFileSync(file, `${url.search}\n`);
  const body = pages[url.pathname] ?? (url.pathname === '/sent' ? '<h1>Sent</h1>' : null);
  res.writeHead(body === null ? 404 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(page(body ?? ''));
}).listen(Number(port), '127.0.0.1');
