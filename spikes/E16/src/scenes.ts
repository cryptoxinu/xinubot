import { PAGE_MARK, READ_MARK } from './mark.ts';

export const SCENES = ['still', 'scroll', 'photos', 'typing', 'legible'] as const;
export type Scene = (typeof SCENES)[number];

/** Always the same numbers in the same order. */
export function* numbers(seed: number): Generator<number, never> {
  let a = seed >>> 0;
  for (;;) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    yield ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  }
}
const WORDS =
  'river table window market garden silver morning letter account travel number station winter budget paper simple bridge coffee ticket return amount invoice delivery address standard welcome balance minutes seat change search result price open close total friday august before after between under over with from this that every other small large'.split(
    ' ',
  );
/** Lines of words with an amount in some of them, as a page of a shop or a bank has. */
export function lines(count: number, seed = 16): string[] {
  const r = numbers(seed);
  const next = (): number => r.next().value;
  return Array.from({ length: count }, () =>
    Array.from({ length: 11 }, () =>
      next() < 0.15
        ? (next() * 900 + 10).toFixed(2)
        : (WORDS[Math.floor(next() * WORDS.length)] ?? 'word'),
    ).join(' '),
  );
}
/** What stands on the page of question 1: ten lines in each size. */
export const LEGIBLE = [16, 14, 12, 11].map((size, i) => ({ size, lines: lines(8, 100 + i) }));

const html = (body: string, script: string): string => `<!doctype html><meta charset="utf-8"><title>scene</title>
<style>body{font:14px/20px -apple-system,Helvetica,Arial,sans-serif;margin:44px 24px;color:#1a1a1a;background:#fff}
.row{border-bottom:1px solid #ddd;padding:6px 0}.row b{color:#0b57d0}canvas.p{width:380px;height:260px;margin:6px;border-radius:8px}
textarea{width:900px;height:380px;font:14px/20px inherit}</style>${body}<script>${PAGE_MARK}${script}</script>`;

/** A second of scrolling down, half a second of rest, again and again, by the time since the page began. */
const SCROLL = `
const began = performance.now(); let last = -1;
function step() {
  const t = (performance.now() - began) % 60000, turn = Math.floor(t / 1500), in_ = Math.min(t % 1500, 1000);
  const y = Math.round((turn * 1000 + in_) * 0.7) % (document.documentElement.scrollHeight - innerHeight);
  if (y !== last) { last = y; scrollTo(0, y); mark(); }
  requestAnimationFrame(step);
}
requestAnimationFrame(step);`;

/** Pictures of noise in many sizes, which is what makes photographs as big as they are. */
const PHOTOS = `
let a = 16; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (const c of document.querySelectorAll('canvas.p')) {
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.globalCompositeOperation = 'source-over';
  let alpha = 1;
  for (let n = 3; n <= 384; n *= 2) {
    const s = document.createElement('canvas'); s.width = n; s.height = Math.max(2, Math.round(n * .68));
    const sg = s.getContext('2d'), d = sg.createImageData(s.width, s.height);
    const tint = [rnd(), rnd(), rnd()];
    for (let i = 0; i < d.data.length; i += 4) { const v = rnd(); for (let k = 0; k < 3; k++) d.data[i + k] = 255 * (v * .75 + tint[k] * .25); d.data[i + 3] = 255; }
    sg.putImageData(d, 0, 0); g.globalAlpha = alpha; g.drawImage(s, 0, 0, c.width, c.height); alpha *= .62;
  }
}`;

/** Six characters a second into a field. */
const TYPING = `
const field = document.querySelector('textarea'), text = ${JSON.stringify(lines(120, 7).join('\n'))};
const began = performance.now(); let n = 0;
setInterval(() => { const want = Math.floor((performance.now() - began) / 1000 * 6); if (want > n) { n = want; field.value = text.slice(0, n % text.length); mark(); } }, 20);`;

export function scene(name: Scene): string {
  const rows = (n: number): string => lines(n).map((l, i) => `<div class="row"><b>${i + 1}</b> ${l}</div>`).join('');
  switch (name) {
    case 'still':
      return html(rows(60), '');
    case 'scroll':
      return html(rows(1600), SCROLL);
    case 'photos':
      return html('<canvas class="p" width="380" height="260"></canvas>'.repeat(90), PHOTOS + SCROLL);
    case 'typing':
      return html(`${rows(6)}<textarea></textarea>${rows(6)}`, TYPING);
    case 'legible':
      return html(
        LEGIBLE.map(
          (b) =>
            `<div style="font-size:${b.size}px;line-height:${b.size + 5}px;margin-bottom:8px">${b.lines.join('<br>')}</div>`,
        ).join(''),
        '',
      );
  }
}

/**
 * The viewer for a browser, on the runner and on the owner's phone. It shows the pictures, reads their marks and sends
 * what it saw in one text when it is asked. Times are put on the server's clock by the quickest of its questions.
 */
export const VIEWER = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Viewer</title><style>body{margin:0;background:#111;color:#eee;font:15px -apple-system,sans-serif}canvas{width:100%;display:block}p{margin:10px}</style>
<canvas id="c"></canvas><p id="say">Connecting</p><script>${READ_MARK}
const c = document.getElementById('c'), cx = c.getContext('2d', { willReadFrequently: true }), say = document.getElementById('say');
const q = new URLSearchParams(location.search), began = Date.now();
let ws, meta = null, offset = 0, bestTrip = 1e9, seen = [], taps = [], tap = null, first = null, busy = Promise.resolve(), opened = 0;
const now = () => Date.now() + offset;
function open() {
  opened = Date.now(); first = null;
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/view?' + q);
  ws.binaryType = 'arraybuffer';
  ws.onclose = () => { say.textContent = 'Ended'; };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') { const m = meta, at = now(); busy = busy.then(() => show(m, at, e.data)); return; }
    const m = JSON.parse(e.data);
    if (m.kind === 'frame') meta = m;
    else if (m.kind === 'time') { const trip = Date.now() - m.asked; if (trip < bestTrip) { bestTrip = trip; offset = m.at + trip / 2 - Date.now(); } }
    else if (m.kind === 'tap') doTap(m);
    else if (m.kind === 'clear') { seen = []; taps = []; }
    else if (m.kind === 'tell') ws.send(JSON.stringify({ kind: 'told', id: m.id, seen, taps, first, bestTrip, scale: [c.width, c.height] }));
    else if (m.kind === 'say') say.textContent = m.text;
  };
  ws.onopen = () => { for (let i = 0; i < 6; i++) setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ kind: 'time', asked: Date.now() })), i * 150); };
}
async function show(m, at, data) {
  const picture = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
  if (c.width !== picture.width || c.height !== picture.height) { c.width = picture.width; c.height = picture.height; }
  cx.drawImage(picture, 0, 0); picture.close();
  const r = readMark(cx, c.width / m.wide);
  await new Promise((ok) => document.visibilityState === 'visible' ? requestAnimationFrame(ok) : setTimeout(ok, 0));
  const shown = now();
  if (first === null) first = Date.now() - opened;
  if (ws.readyState === 1) ws.send(JSON.stringify({ kind: 'ack', n: m.n }));
  const low = (x) => ((Math.round(x) % 0x1000000) + 0x1000000) % 0x1000000;
  seen.push([m.n, data.byteLength, r ? (low(shown) - r.t + 0x1000000) % 0x1000000 : -1, r ? (low(at) - r.t + 0x1000000) % 0x1000000 : -1, r ? (low(m.arrived) - r.t + 0x1000000) % 0x1000000 : -1, Math.round(shown)]);
  if (tap !== null && r && r.taps !== tap.was) { taps.push([Math.round(shown - tap.at), (r.t - low(tap.at) + 0x1000000) % 0x1000000]); tap = null; }
  lastTaps = r ? r.taps : lastTaps;
}
let lastTaps = 0;
function doTap(m) { tap = { at: now(), was: lastTaps }; ws.send(JSON.stringify({ kind: 'input', x: m.x, y: m.y })); }
c.onclick = (e) => { const b = c.getBoundingClientRect(); doTap({ x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }); };
open();
</script>`;
