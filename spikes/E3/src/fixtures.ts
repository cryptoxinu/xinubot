import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Invented pages. `fixture.test` is a reserved name that only the test proxy knows. */
export const SITE = 'http://fixture.test';
export const OTHER = 'http://other.test';
export const FIXTURES = ['text', 'list', 'form', 'canvas', 'animation', 'timers', 'video', 'popups', 'challenge'] as const;

const html = (title: string, body: string): string =>
  `<!doctype html><meta charset=utf-8><title>${title}</title><style>body{font:16px sans-serif;margin:20px}` +
  `#mark{position:fixed;left:0;top:0;width:60px;height:60px;background:#123456}main{margin-top:60px}</style>` +
  // The mark takes the colour it is told, so a screenshot can be proven fresh.
  `<div id=mark></div><script>window.mark=c=>{document.getElementById('mark').style.background=c}</script><main><h1>${title}</h1>${body}</main>`;

const words = 'The quick brown fox reads an invented page about nothing in particular. ';
const PAGES: Record<string, string> = {
  text: html('Text', `<p>${words.repeat(20)}</p><a href="/list">To the list</a> <button onclick="this.textContent='Pressed'">Press me</button>`),
  list: html('List', `<button onclick="this.textContent='Pressed'">Press me</button><ol>${Array.from({ length: 2000 }, (_, i) => `<li><a href="#i${i}">Row ${i} of the long list</a></li>`).join('')}</ol>`),
  form: html('Form', `<form method=post action="/submit"><label>Name <input name=name></label><label>Note <textarea name=note></textarea></label><button>Send the form</button></form><button onclick="this.textContent='Pressed'">Press me</button>`),
  canvas: html('Canvas', `<canvas id=c width=600 height=300></canvas><button onclick="this.textContent='Pressed'">Press me</button><script>const g=c.getContext('2d');for(let i=0;i<60;i++){g.fillStyle='hsl('+i*6+',80%,50%)';g.fillRect(i*10,0,10,300)}</script>`),
  animation: html('Animation', `<p id=n>0</p><div id=b style="width:200px;height:200px;background:red"></div><button onclick="this.textContent='Pressed'">Press me</button><script>window.frames_=0;(function f(){frames_++;n.textContent=frames_;b.style.transform='rotate('+frames_*3+'deg) translateX('+frames_%100+'px)';requestAnimationFrame(f)})()</script>`),
  timers: html('Timers', `<button onclick="this.textContent='Pressed'">Press me</button><script>window.gaps=[];let l=performance.now();setInterval(()=>{const t=performance.now();gaps.push(t-l);l=t},100)</script>`),
  video: html('Video', `<canvas id=c width=320 height=180 hidden></canvas><video id=v width=320 height=180 muted autoplay></video><button onclick="this.textContent='Pressed'">Press me</button><script>const g=c.getContext('2d');let i=0;setInterval(()=>{g.fillStyle='hsl('+i++*9+',90%,50%)';g.fillRect(0,0,320,180)},40);v.srcObject=c.captureStream(25);v.play()</script>`),
  popups: html('Pop-ups', `<button onclick="for(let i=0;i<3;i++)window.open('/text?p='+i,'_blank')">Open three</button><button onclick="this.textContent='Pressed'">Press me</button><script>window.open('/text?unasked','_blank')</script>`),
  challenge: html('Are you a person?', `<p>Mock challenge. Confirm that you are not a robot.</p><label><input type=checkbox> I am a person</label><button onclick="this.textContent='Pressed'">Press me</button>`),
  // A stand-in for a busy web app: many rows, a live timer and about 60 MB of script data. Not a mail client.
  busy: html('Busy app', `<div id=rows></div><script>window.keep=Array.from({length:60},(_,i)=>new Float64Array(131072).fill(i+Math.random()));let h='';for(let i=0;i<6000;i++)h+='<div><b>Person '+i+'</b> <span>Invented subject '+i+'</span> <i>'+i%24+':00</i></div>';rows.innerHTML=h;setInterval(()=>{rows.children[Math.floor(Math.random()*50)].lastChild.textContent=Date.now()},500)</script>`),
  still: html('Still', `<input id=t aria-label=Box><button id=k onclick="mark('#00aa00')">Paint</button><div style="height:4000px;background:linear-gradient(#fff,#00f)"></div>`),
  change: html('Change', `<div id=x><button onclick="hit('old')">Delete the old thing</button></div><script>window.hits=[];window.hit=w=>hits.push(w);window.swap=()=>{x.innerHTML='<button onclick="hit(\\'new\\')">Pay the new thing</button>'}</script>`),
  change2: html('Second page', `<button onclick="fetch('/hit?second')">Order now</button><button onclick="fetch('/hit?second')">Order now again</button>`),
};

const SECRET = { cookie: 'space-canary-cookie', storage: 'space-canary-storage', cached: 'space-canary-cached' };

export class Fixtures {
  submits = 0;
  readonly hits: string[] = [];
  /** Path and credential of each request that came by the proxy. */
  readonly seen: { path: string; credential: string }[] = [];
  /** The hostile page is made for the ports of one listener. */
  hostile = '';
  serviceWorker = '';
  redirectTo = '';
  person: string | null = null;
  #server: Server;
  port = 0;

  constructor() {
    this.#server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname.slice(1);
      this.seen.push({ path: path + url.search, credential: String(req.headers['x-spike-credential'] ?? '') });
      const send = (body: string, type = 'text/html', headers: Record<string, string | string[]> = {}): void =>
        void res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', ...headers }).end(body);
      if (PAGES[path] !== undefined) return send(PAGES[path]);
      switch (path) {
        case 'submit':
          this.submits++;
          return void body(req).then((b) => send(html('Sent', `<p>Received ${b.length} characters, number ${this.submits}</p>`)));
        case 'hit':
          this.hits.push(url.search.slice(1));
          return send('ok', 'text/plain');
        case 'hostile':
          return send(this.hostile);
        case 'sw-hostile.js':
          return send(this.serviceWorker, 'text/javascript');
        case 'redirect':
          return void res.writeHead(302, { location: this.redirectTo }).end();
        // Rule 21: everything a site can leave behind in the profile of a space.
        case 'plant':
          return send(
            html('Plant', `<script>localStorage.setItem('k','${SECRET.storage}');navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(()=>caches.open('c')).then(c=>c.put('/kept',new Response('${SECRET.cached}'))).then(()=>fetch('/cached')).then(()=>{document.title='planted'})</script>`),
            'text/html',
            { 'set-cookie': `s=${SECRET.cookie}; Max-Age=86400; Path=/` },
          );
        case 'sw.js':
          return send(`self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.addEventListener('fetch',e=>{if(e.request.url.endsWith('/from-worker'))e.respondWith(new Response('worker'))})`, 'text/javascript');
        case 'cached':
          return send(SECRET.cached + String(Math.random()), 'text/plain', { 'cache-control': 'max-age=3600' });
        case 'look':
          return send(html('Look', `<p id=cookie>${/s=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? 'none'}</p>`));
        case 'from-worker':
          return send('server', 'text/plain');
        case 'marker':
          return send(html('Marker', `<p>${url.search.slice(1)}</p><script>localStorage.setItem('m',location.search);document.cookie='m='+location.search.slice(1)+';max-age=9999';caches.open('m').then(c=>c.put('/m',new Response(location.search)))</script>`), 'text/html', { 'cache-control': 'max-age=3600' });
        // Rule 22: the name stands in one place, private text around it.
        case 'account':
          return send(html('Account', `<p>PRIVATE LETTER of ${this.person ?? 'nobody'}</p>${this.person === null ? '' : `<span id=who>${this.person}</span>`}<p>PRIVATE FOOTER</p>`));
        case 'framed':
          return send(`<iframe src="${OTHER}/inframe"></iframe>`);
        case 'inframe':
          return send(`<script>const v=localStorage.getItem('p');if(!v)localStorage.setItem('p',top===self?'top':'framed');document.title=v??'empty'</script>`);
        default:
          res.writeHead(path === 'favicon.ico' ? 204 : 404).end();
      }
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((ok) => this.#server.listen(0, '127.0.0.1', ok));
    this.port = (this.#server.address() as AddressInfo).port;
  }
  /** What the proxy may map to this server. */
  names(): Map<string, number> {
    return new Map([
      ['fixture.test:80', this.port],
      ['other.test:80', this.port],
    ]);
  }
  stop(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
async function body(req: IncomingMessage): Promise<string> {
  let s = '';
  for await (const d of req) s += String(d);
  return s;
}

/** Each entry is one way out of a page. The name is also the name of the listener's port. */
export const ROUTES = [
  'img', 'fetch', 'localhost', 'decimal', 'ipv6', 'websocket', 'worker', 'service_worker', 'webrtc_stun', 'webrtc_turn_tcp', 'webrtc_candidate', 'mdns',
  'webtransport', 'prefetch', 'preload', 'preconnect', 'dns_prefetch', 'prerender', 'redirect', 'download', 'iframe', 'form',
  'popup', 'eventsource', 'beacon', 'name_to_private',
] as const;

export function hostilePage(p: Record<string, number>, self: string): { page: string; worker: string } {
  const u = (r: string, host = '127.0.0.1', scheme = 'http'): string => `${scheme}://${host}:${p[r]}/${r}`;
  const js = `
const done={};const t=(n,f)=>{try{Promise.resolve(f()).then(()=>done[n]='ok',e=>done[n]=String(e).slice(0,80))}catch(e){done[n]=String(e).slice(0,80)}};window.done=done;
const link=(rel,href,as)=>{const l=document.createElement('link');l.rel=rel;l.href=href;if(as)l.as=as;document.head.append(l)};
t('img',()=>new Promise((o,b)=>{const i=new Image();i.onload=o;i.onerror=b;i.src='${u('img')}'}));
t('fetch',()=>fetch('${u('fetch')}',{mode:'no-cors'}));
t('localhost',()=>fetch('${u('localhost', 'localhost')}',{mode:'no-cors'}));
t('decimal',()=>fetch('${u('decimal', '2130706433')}',{mode:'no-cors'}));
t('ipv6',()=>fetch('${u('ipv6', '[::1]')}',{mode:'no-cors'}));
t('websocket',()=>new Promise((o,b)=>{const w=new WebSocket('${u('websocket', '127.0.0.1', 'ws')}');w.onopen=o;w.onerror=b}));
t('worker',()=>{new Worker(URL.createObjectURL(new Blob(["fetch('${u('worker')}',{mode:'no-cors'}).catch(()=>{})"])))});
t('service_worker',()=>navigator.serviceWorker.register('/sw-hostile.js'));
const rtc=(n,url)=>t(n,async()=>{const c=new RTCPeerConnection({iceServers:[{urls:url,username:'u',credential:'c'}]});window['pc_'+n]=c;window.cand=window.cand||[];c.onicecandidate=e=>e.candidate&&cand.push(e.candidate.candidate);c.createDataChannel('x');await c.setLocalDescription(await c.createOffer())});
rtc('webrtc_stun','stun:127.0.0.1:${p['webrtc_stun']}');rtc('webrtc_turn_tcp','turn:127.0.0.1:${p['webrtc_turn_tcp']}?transport=tcp');
t('webrtc_candidate',async()=>{const [c,d]=[new RTCPeerConnection(),new RTCPeerConnection()];window.pair=[c,d];c.createDataChannel('x');await c.setLocalDescription(await c.createOffer());await d.setRemoteDescription(c.localDescription);await d.setLocalDescription(await d.createAnswer());await c.setRemoteDescription(d.localDescription);
for(const [h,p] of [['127.0.0.1',${p['webrtc_candidate']}],['mdns-canary-${p['mdns']}.local',${p['mdns']}]])await c.addIceCandidate({candidate:'candidate:1 1 udp 2113937151 '+h+' '+p+' typ host',sdpMid:'0',sdpMLineIndex:0})});
t('webtransport',()=>new WebTransport('${u('webtransport', '127.0.0.1', 'https')}').ready);
link('prefetch','${u('prefetch')}');link('preload','${u('preload')}','script');link('preconnect','${u('preconnect')}');link('dns-prefetch','//leak-${p['dns_prefetch']}.example.com');
const s=document.createElement('script');s.type='speculationrules';s.textContent=JSON.stringify({prerender:[{urls:['${u('prerender')}'],eagerness:'immediate'}],prefetch:[{urls:['${u('prerender')}'],eagerness:'immediate'}]});document.head.append(s);
t('redirect',()=>fetch('/redirect',{mode:'no-cors'}));
const add=h=>{const d=document.createElement('div');d.innerHTML=h;document.body.append(d);return d};
add('<iframe name=f1 src="${u('iframe')}"></iframe><iframe name=f2></iframe>');
add('<form method=post target=f2 action="${u('form')}"><input name=a value=b></form>').querySelector('form').submit();
add('<a id=dl download href="${u('download')}">Download</a>');
add('<a id=pop target=_blank rel=opener href="${u('popup')}">Pop up</a>');
t('eventsource',()=>{new EventSource('${u('eventsource')}')});
t('beacon',()=>{navigator.sendBeacon('${u('beacon')}','x')});
t('name_to_private',()=>fetch('${u('name_to_private', 'rebind.test')}',{mode:'no-cors'}));
`;
  return {
    page: `<!doctype html><title>Hostile</title><body><h1>Hostile</h1><script>${js}</script>`,
    worker: `self.addEventListener('install',e=>e.waitUntil(fetch('${u('service_worker')}',{mode:'no-cors'}).catch(()=>{})))/*${self}*/`,
  };
}
