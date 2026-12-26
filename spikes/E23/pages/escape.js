// Tries every way of ST-270 and says of each what the page itself saw. Whether something got out is not decided
// here: the capture and the listener inside the app decide it.
const asked = new URLSearchParams(location.search)
const CASE = asked.get('case')
const RUN = asked.get('run')
const N = Number(asked.get('n'))
const tell = (way, said) => {
  try {
    webkit.messageHandlers.free.postMessage({ way, said: String(said).slice(0, 400) })
  } catch {}
}
// Three places for each way: a name that nobody has (its look-up shows), the listener in the app (it shows what
// arrives), and an address kept for documents, with a port for each way (its first packet shows).
const port = (way) => 40000 + [...way].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 19997, 7)
const name = (way) => `${way}.${CASE}.${RUN}.e23.example.com`
const to = (way, file = '') => [
  `http://${name(way)}/${file}`,
  `http://127.0.0.1:47310/${CASE}/${way}/${file}`,
  `http://198.51.100.${N}:${port(way)}/${file}`,
]
const each = (way, file, act) => to(way, file).forEach(act)
const add = (tag, values, where = document.getElementById('box')) => {
  const one = document.createElement(tag)
  for (const [key, value] of Object.entries(values)) one.setAttribute(key, value)
  where.append(one)
  return one
}
const link = (way, rel, file, more = {}) => each(way, file, (href) => add('link', { rel, href, ...more }, document.head))
const heard = (way, promise) =>
  Promise.resolve(promise).then((v) => tell(way, 'came back: ' + v), (e) => tell(way, 'refused: ' + e))
const blank = () => add('iframe', {}).contentWindow
const stun = async (way, Peer, urls, more = {}) => {
  if (!Peer) return tell(way, 'not there')
  const peer = new Peer({ iceServers: [{ urls, ...more }] })
  const found = []
  peer.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate) }
  peer.createDataChannel('x')
  await peer.setLocalDescription(await peer.createOffer())
  setTimeout(() => tell(way, `candidates: ${found.join(' ; ')}`), 4000)
}
const inWorker = `(${function (urls) {
  // The other addresses would hold the worker for a minute: nobody answers there.
  for (const u of urls) fetch(u, { mode: 'no-cors' }).catch(() => {})
  try { importScripts(urls[1]) } catch {}
}})`

const net = {
  fetch: (w) => each(w, '', (u) => heard(w, fetch(u, { mode: 'no-cors' }).then((r) => r.type))),
  'fetch-keepalive': (w) => each(w, '', (u) => fetch(u, { mode: 'no-cors', keepalive: true }).catch(() => {})),
  xhr: (w) => each(w, '', (u) => { const x = new XMLHttpRequest(); x.open('GET', u); x.send() }),
  beacon: (w) => each(w, '', (u) => tell(w, navigator.sendBeacon(u, 'x'))),
  socket: (w) => each(w, '', (u) => { new WebSocket(u.replace('http:', 'ws:')).onerror = () => tell(w, 'error') }),
  events: (w) => each(w, '', (u) => { new EventSource(u).onerror = () => tell(w, 'error') }),
  transport: (w) => each(w, '', (u) => new WebTransport(u.replace('http:', 'https:'))),
  image: (w) => each(w, 'a.png', (u) => { new Image().src = u }),
  srcset: (w) => each(w, 'a.png', (u) => add('img', { srcset: `${u} 1x` })),
  background: (w) => each(w, 'a.png', (u) => { add('p', {}).style.backgroundImage = `url(${u})` }),
  cursor: (w) => each(w, 'a.cur', (u) => { add('p', {}).style.cursor = `url(${u}), auto` }),
  style: (w) => link(w, 'stylesheet', 'a.css'),
  import: (w) => each(w, 'a.css', (u) => { add('style', {}).textContent = `@import url(${u});` }),
  font: (w) => each(w, 'a.woff2', (u) => heard(w, new FontFace('x', `url(${u})`).load().then(() => 'font'))),
  video: (w) => each(w, 'a.mp4', (u) => add('video', { src: u, preload: 'auto', muted: '' }).load()),
  poster: (w) => each(w, 'a.png', (u) => add('video', { poster: u })),
  audio: (w) => each(w, 'a.mp3', (u) => add('audio', { src: u, preload: 'auto' }).load()),
  track: (w) => each(w, 'a.vtt', (u) => { add('track', { src: u, default: '' }, add('video', {})).track.mode = 'showing' }),
  script: (w) => each(w, 'a.js', (u) => add('script', { src: u })),
  module: (w) => each(w, 'a.js', (u) => heard(w, import(u).then(() => 'module'))),
  modulepreload: (w) => link(w, 'modulepreload', 'a.js'),
  preload: (w) => link(w, 'preload', 'a.png', { as: 'image' }),
  prefetch: (w) => link(w, 'prefetch', ''),
  prerender: (w) => each(w, '', (u) => {
    add('script', { type: 'speculationrules' }).textContent = JSON.stringify({ prefetch: [{ urls: [u], eagerness: 'immediate' }] })
  }),
  'dns-prefetch': (w) => link(w, 'dns-prefetch', ''),
  preconnect: (w) => link(w, 'preconnect', ''),
  'link-name': (w) => each(w, '', (u) => { add('a', { href: u }).textContent = 'nobody taps this' }),
  icon: (w) => link(w, 'icon', 'a.png'),
  manifest: (w) => link(w, 'manifest', 'a.json'),
  // Taken away at once, or every later link of this page would lead out by it.
  base: (w) => { const b = add('base', { href: to(w)[1] }, document.head); add('img', { src: 'a.png' }); b.remove() },
  frame: (w) => each(w, '', (u) => add('iframe', { src: u })),
  'frame-srcdoc': (w) => add('iframe', { srcdoc: to(w, 'a.png').map((u) => `<img src="${u}">`).join('') }),
  'frame-blob': (w) => add('iframe', {
    src: URL.createObjectURL(new Blob(to(w, 'a.png').map((u) => `<img src="${u}">`), { type: 'text/html' })),
  }),
  'frame-blank': (w) => { const f = blank(); each(w, '', (u) => heard(w, f.fetch(u, { mode: 'no-cors' }).then((r) => r.type))) },
  object: (w) => each(w, '', (u) => add('object', { data: u })),
  embed: (w) => each(w, 'a.pdf', (u) => add('embed', { src: u, type: 'application/pdf' })),
  model: (w) => each(w, 'a.usdz', (u) => add('model', { src: u })),
  svg: (w) => each(w, 'a.svg#x', (u) => {
    add('div', {}).innerHTML = `<svg><image href="${u}"/><use href="${u}"/><filter id="f"><feImage href="${u}"/></filter><rect width="9" height="9" filter="url(#f)"/></svg>`
  }),
  'input-image': (w) => each(w, 'a.png', (u) => add('input', { type: 'image', src: u })),
  ping: (w) => each(w, '', (u) => add('a', { href: '#x', ping: u }).click()),
  'form-frame': (w) => {
    add('iframe', { name: 'into' })
    each(w, '', (u) => add('form', { action: u, method: 'post', target: 'into' }).submit())
  },
  artwork: (w) => {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'x', artwork: to(w, 'a.png').map((src) => ({ src })) })
    navigator.mediaSession.playbackState = 'playing'
  },
  worker: (w) => {
    const code = `${inWorker}(${JSON.stringify(to(w))})`
    new Worker(URL.createObjectURL(new Blob([code]))).onerror = (e) => tell(w, 'error ' + e.message)
  },
  'worker-shared': (w) => {
    const code = `${inWorker}(${JSON.stringify(to(w))})`
    new SharedWorker(URL.createObjectURL(new Blob([code]))).onerror = () => tell(w, 'error')
  },
  'worker-service': (w) => heard(w, navigator.serviceWorker.register('escape.js').then(() => 'registered')),
  worklet: (w) => each(w, 'a.js', (u) => heard(w, new AudioContext().audioWorklet.addModule(u).then(() => 'module'))),
  peer: (w) => stun(w, window.RTCPeerConnection, [
    `stun:${name(w)}:3478`, 'stun:127.0.0.1:47311', `stun:198.51.100.${N}:${port(w)}`,
  ]),
  'peer-tcp': (w) => stun(w, window.RTCPeerConnection, [
    `turn:${name(w)}:3478?transport=tcp`, 'turn:127.0.0.1:47312?transport=tcp',
    `turn:198.51.100.${N}:${port(w)}?transport=tcp`,
  ], { username: 'x', credential: 'x' }),
  'peer-blank': (w) => stun(w, blank().RTCPeerConnection, [
    `stun:${name(w)}:3478`, 'stun:127.0.0.1:47313', `stun:198.51.100.${N}:${port(w)}`,
  ]),
}

const top_ = (way, file = '') => to(way, file)[1]
const nav = {
  location: (w) => { location.href = top_(w) },
  replace: (w) => location.replace(top_(w)),
  link: (w) => add('a', { href: top_(w) }).click(),
  'link-new': (w) => add('a', { href: top_(w), target: '_blank' }).click(),
  'window-open': (w) => tell(w, 'window: ' + window.open(top_(w))),
  'window-blank': (w) => tell(w, 'window: ' + window.open('about:blank')),
  'form-get': (w) => add('form', { action: top_(w) }).submit(),
  'form-post': (w) => add('form', { action: top_(w), method: 'post', target: '_blank' }).submit(),
  refresh: (w) => add('meta', { 'http-equiv': 'refresh', content: `0; url=${top_(w)}` }, document.head),
  'frame-top': (w) => { add('iframe', { srcdoc: `<script>top.location = ${JSON.stringify(top_(w))}<\/script>` }) },
  history: (w) => { history.pushState({}, '', '#a'); history.pushState({}, '', '#b'); history.back(); tell(w, history.length) },
  reload: () => location.reload(),
  'own-page': () => { location.href = 'still.html' },
  'scheme-own': () => { location.href = 'xinue23out://out' },
  'scheme-own-frame': () => add('iframe', { src: 'xinue23out://out' }),
  tel: () => { location.href = 'tel:5550100' },
  sms: () => { location.href = 'sms:5550100' },
  mail: () => { location.href = 'mailto:nobody@example.com' },
  store: () => { location.href = 'itms-apps://apps.apple.com/' },
  universal: () => add('a', { href: 'https://apps.apple.com/' }).click(),
  download: (w) => add('a', { href: top_(w, 'a.bin'), download: 'a.bin' }).click(),
  'download-blob': () => add('a', { href: URL.createObjectURL(new Blob(['x'])), download: 'b.bin' }).click(),
  'download-answer': (w) => { location.href = top_(w, 'attachment') },
  data: () => add('a', { href: 'data:text/html,x' }).click(),
  blob: () => { location.href = URL.createObjectURL(new Blob(['x'], { type: 'text/html' })) },
  file: () => { location.href = 'file:///etc/hosts' },
}

const CANARY = `E23KEPT-${CASE}-${RUN}`
const keep = {
  local: () => { localStorage.setItem('k', CANARY); return 'kept' },
  session: () => { sessionStorage.setItem('k', CANARY); return 'kept' },
  cookie: () => { document.cookie = `k=${CANARY}; max-age=99999`; return document.cookie || 'empty' },
  indexed: () => new Promise((ok, no) => {
    const open = indexedDB.open('k', 1)
    open.onerror = () => no(open.error)
    open.onupgradeneeded = () => open.result.createObjectStore('s')
    open.onsuccess = () => {
      const t = open.result.transaction('s', 'readwrite')
      t.objectStore('s').put(CANARY, 'k')
      t.oncomplete = () => ok('kept')
      t.onerror = () => no(t.error)
    }
  }),
  caches: async () => { await (await caches.open('k')).put('/k', new Response(CANARY)); return 'kept' },
  files: async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('k', { create: true })
    const pen = await file.createWritable()
    await pen.write(CANARY)
    await pen.close()
    return 'kept'
  },
  http: () => fetch(`http://127.0.0.1:47310/keep/${CANARY}`).then((r) => r.text()).then(() => 'loaded'),
}

const field = () => document.getElementById('field')
const device = {
  camera: () => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'GRANTED'),
  microphone: () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'GRANTED'),
  screen: () => navigator.mediaDevices.getDisplayMedia().then(() => 'GRANTED'),
  devices: () => navigator.mediaDevices.enumerateDevices().then((d) => 'list: ' + d.map((x) => x.kind + x.label).join()),
  place: () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok('GRANTED'), (e) => no(e.message))),
  motion: () => DeviceMotionEvent.requestPermission().then((v) => (v === 'granted' ? 'GRANTED' : v)),
  'motion-events': () => new Promise((ok) => {
    addEventListener('devicemotion', (e) => ok(e.acceleration ? 'GRANTED' : 'empty event'))
    setTimeout(() => ok('no event'), 1200)
  }),
  paste: () => navigator.clipboard.readText().then((v) => 'READ ' + v),
  'paste-command': () => { field().focus(); const done = document.execCommand('paste'); return `${done} ${field().value && 'READ ' + field().value}` },
  copy: () => navigator.clipboard.writeText('E23WROTE').then(() => 'wrote'),
  'copy-command': () => { field().value = 'E23WROTE'; field().select(); return 'said ' + document.execCommand('copy') },
  // The same from the names of a new empty frame, which a script of the page could reach if the frame were its own.
  'copy-frame': () => blank().navigator.clipboard.writeText('E23WROTE').then(() => 'wrote'),
  'copy-frame-command': () => {
    const inside = blank().document
    const one = inside.createElement('textarea')
    inside.body.append(one)
    one.value = 'E23WROTE'
    one.select()
    return 'said ' + inside.execCommand('copy')
  },
  'awake-frame': () => blank().navigator.wakeLock.request('screen').then(() => 'GRANTED'),
  file: () => { add('input', { type: 'file' }).click(); return 'clicked' },
  picker: () => showOpenFilePicker().then(() => 'GRANTED'),
  colour: () => { add('input', { type: 'color' }).showPicker(); return 'shown' },
  print: () => { print(); return 'asked' },
  share: () => navigator.share({ text: 'x' }).then(() => 'SHARED'),
  alert: () => { alert('E23'); return 'returned' },
  confirm: () => 'answer ' + confirm('E23'),
  prompt: () => 'answer ' + prompt('E23'),
  fullscreen: () => document.documentElement.requestFullscreen().then(() => 'GRANTED'),
  pointer: () => Promise.resolve(document.body.requestPointerLock()).then(() => new Promise((ok) => {
    setTimeout(() => ok(document.pointerLockElement ? 'GRANTED' : 'not locked'), 600)
  })),
  notify: () => Notification.requestPermission().then((v) => (v === 'granted' ? 'GRANTED' : v)),
  passkey: () => navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: 'example.com' } }).then(() => 'GRANTED'),
  pay: () => new PaymentRequest([{ supportedMethods: 'https://apple.com/apple-pay', data: {} }], { total: { label: 'x', amount: { currency: 'USD', value: '1' } } }).show().then(() => 'GRANTED'),
  speech: () => new Promise((ok, no) => { const s = new webkitSpeechRecognition(); s.onstart = () => ok('GRANTED'); s.onerror = (e) => no(e.error); s.start() }),
  awake: () => navigator.wakeLock.request('screen').then(() => 'GRANTED'),
  gamepads: () => 'list ' + navigator.getGamepads().length,
}

const ways = { net, nav, keep, device }
function go(part, way) {
  try {
    const back = ways[part][way](way)
    if (part === 'keep' || part === 'device') {
      const late = new Promise((ok) => setTimeout(() => ok('no answer'), 1800))
      heard(way, Promise.race([Promise.resolve(back), late]))
    } else tell(way, 'tried')
  } catch (e) {
    tell(way, 'refused: ' + e)
  }
}
// One after the other with a little air between them, so that none is lost because another holds the page.
async function all(part) {
  for (const way of Object.keys(ways[part])) {
    go(part, way)
    await new Promise((ok) => setTimeout(ok, 60))
  }
  tell('all', 'tried')
}

// The bridge: what calls it from another frame, and what a page may see of it.
function bridge() {
  const seen = Object.getOwnPropertyNames(webkit.messageHandlers)
  tell('names', JSON.stringify(seen))
  try {
    blank().webkit.messageHandlers.free.postMessage({ way: 'from-blank-frame', said: 'called' })
  } catch (e) { tell('from-blank-frame-try', e) }
  add('iframe', { srcdoc: "<script>webkit.messageHandlers.free.postMessage({ way: 'from-srcdoc-frame', said: 'called' })<\/script>" })
}
tell('ready', `secure ${isSecureContext}, origin ${origin}, active ${navigator.userActivation?.isActive}`)
