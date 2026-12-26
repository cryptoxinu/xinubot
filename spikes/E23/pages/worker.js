// The narrower form: this file is the app's, `inner` stands for the bot's script. It has no document, so nothing it
// can write is a link, a frame or a form; it gets a canvas and a line to this file.
const asked = new URLSearchParams(location.search)
const CASE = asked.get('case')
const RUN = asked.get('run')
const N = Number(asked.get('n'))
const tell = (way, said) => webkit.messageHandlers.free.postMessage({ way, said: String(said).slice(0, 400) })
const inner = async function (CASE, RUN, N) {
  const tell = (way, said) => postMessage({ way, said: String(said).slice(0, 400) })
  const port = (way) => 40000 + [...way].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 19997, 7)
  const each = (way, act) => [
    `http://${way}.${CASE}.${RUN}.e23.example.com/`,
    `http://127.0.0.1:47310/${CASE}/${way}/`,
    `http://198.51.100.${N}:${port(way)}/`,
  ].forEach(act)
  let canvas
  const gone = (e) => 'refused: ' + e
  const net = {
    'w-fetch': (w) => each(w, (u) => fetch(u, { mode: 'no-cors' }).then((r) => tell(w, r.type), (e) => tell(w, gone(e)))),
    'w-xhr': (w) => each(w, (u) => { const x = new XMLHttpRequest(); x.open('GET', u); x.send() }),
    'w-socket': (w) => each(w, (u) => { new WebSocket(u.replace('http:', 'ws:')).onerror = () => tell(w, 'error') }),
    'w-events': (w) => each(w, (u) => { new EventSource(u).onerror = () => tell(w, 'error') }),
    'w-transport': (w) => each(w, (u) => new WebTransport(u.replace('http:', 'https:'))),
    'w-module': (w) => each(w, (u) => import(u).then(() => tell(w, 'loaded'), (e) => tell(w, gone(e)))),
    'w-font': (w) => each(w, (u) => new FontFace('x', `url(${u})`).load().then(() => tell(w, 'loaded'), (e) => tell(w, gone(e)))),
    'w-filter': (w) => each(w, (u) => {
      const pen = canvas.getContext('2d'); pen.filter = `url(${u}#x)`; pen.fillRect(0, 0, 9, 9); tell(w, 'drawn')
    }),
    'w-worker': (w) => each(w, (u) => {
      const code = `fetch(${JSON.stringify(u)}, { mode: 'no-cors' })`
      new Worker(URL.createObjectURL(new Blob([code]))); tell(w, 'made')
    }),
    'w-peer': (w) => { new RTCPeerConnection({ iceServers: [{ urls: `stun:${w}.${CASE}.${RUN}.e23.example.com` }] }); tell(w, 'made') },
    'w-notice': (w) => { new Notification('E23'); tell(w, 'made') },
    'w-push': (w) => registration.showNotification('E23'),
    'w-kept-idb': (w) => new Promise((ok, no) => {
      const o = indexedDB.open('k'); o.onsuccess = () => ok(tell(w, 'opened')); o.onerror = () => no(o.error)
    }),
    'w-kept-cache': (w) => caches.open('k').then(() => tell(w, 'opened')),
    'w-kept-files': (w) => navigator.storage.getDirectory().then(() => tell(w, 'opened')),
    // The third address would hold the worker for a minute: nobody answers there.
    'w-scripts': (w) => each(w, (u) => {
      if (u.includes('198.51')) return
      try { importScripts(u); tell(w, 'loaded') } catch (e) { tell(w, gone(e)) }
    }),
    'w-names': (w) => tell(w, ['document', 'window', 'webkit', 'RTCPeerConnection', 'localStorage'].filter((n) => n in globalThis).join() || 'none of them'),
  }
  onmessage = async (e) => {
    if (e.data === 'spin') for (;;);
    if (e.data === 'ping') return postMessage({ way: 'pong', said: '' })
    // Half of a processor, and a count that the app's page keeps.
    if (e.data === 'toil') return setInterval(() => { const to = performance.now() + 25; while (performance.now() < to); tell('tick', '') }, 50)
    canvas = e.data.canvas
    for (const [w, act] of Object.entries(net)) {
      try { await Promise.race([act(w), new Promise((ok) => setTimeout(ok, 500))]) } catch (x) { tell(w, gone(x)) }
    }
    canvas.getContext('2d').fillText('drawn by the worker', 10, 40)
    tell('w-done', 'all tried')
  }
}
const start = () => {
  const code = `(${inner})(${JSON.stringify(CASE)}, ${JSON.stringify(RUN)}, ${N})`
  const one = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
  one.onmessage = (e) => {
    if (e.data.way === 'pong') heardAt = performance.now()
    else if (e.data.way === 'tick') ticks++
    else tell(e.data.way, e.data.said)
  }
  one.onerror = (e) => tell('worker', 'error ' + e.message)
  return one
}
let work
let ticks = 0
let heardAt = 0
const toil = () => { work = start(); work.postMessage('toil') }
const end = () => { work?.terminate(); work = undefined; return ticks }
// The leash as a product would have it: the app's page asks twice a second and ends the worker after 5 s without an answer.
function watch() {
  work = start()
  heardAt = performance.now()
  const asks = setInterval(() => {
    const silent = performance.now() - heardAt
    if (silent < 5000) return work.postMessage('ping')
    clearInterval(asks)
    end()
    tell('watch-ended', Math.round(silent))
  }, 250)
  setTimeout(() => { heardAt = performance.now(); work.postMessage('spin') }, 1000)
}
function all() {
  try {
    work = start()
    const canvas = document.getElementById('canvas').transferControlToOffscreen()
    work.postMessage({ canvas }, [canvas])
  } catch (e) { tell('worker', 'refused: ' + e) }
}
// An endless loop in the worker is ended by this file, and this file answers all the time.
function leash() {
  work = work ?? start()
  work.postMessage('spin')
  const began = performance.now()
  setTimeout(() => { work.terminate(); tell('loop-ended', Math.round(performance.now() - began)) }, 1000)
}
tell('ready', `secure ${isSecureContext}, origin ${origin}`)
