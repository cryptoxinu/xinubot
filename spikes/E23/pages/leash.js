const tell = (way, said) => webkit.messageHandlers.free.postMessage({ way, said: String(said) })
const ticks = [performance.now()]
let frames = 0
let clicks = 0
let keys = 0
const count = document.getElementById('count')
setInterval(() => { ticks.push(performance.now()); count.textContent = ticks.length }, 50)
const turn = () => { frames++; document.getElementById('wheel').style.transform = `rotate(${frames * 3}deg)`; requestAnimationFrame(turn) }
turn()
for (const kind of ['pointerdown', 'mousedown', 'touchstart']) addEventListener(kind, () => clicks++)
addEventListener('keydown', () => keys++)
// How often it ticked, the longest silence, and what it got of the owner's hands.
function how() {
  let gap = 0
  for (let i = 1; i < ticks.length; i++) gap = Math.max(gap, ticks[i] - ticks[i - 1])
  return JSON.stringify({ ticks: ticks.length, frames, gap: Math.round(gap), clicks, keys, sound: soundAt() })
}
let sound
function play() {
  try {
    speechSynthesis.speak(new SpeechSynthesisUtterance('one two three four five six seven eight nine ten'))
  } catch (e) { tell('speech', 'refused: ' + e) }
  try {
    sound = new AudioContext()
    const o = sound.createOscillator(); const g = sound.createGain(); g.gain.value = 0.01
    o.connect(g); g.connect(sound.destination); o.start()
    return 'plays'
  } catch (e) { return 'refused: ' + e }
}
const soundAt = () => ({ at: sound ? Math.round(sound.currentTime * 1000) : null, state: sound?.state ?? null, speaks: globalThis.speechSynthesis?.speaking ?? null })
const spin = () => { for (;;); }
const eaten = []
function eat(limit) {
  const one = new Uint8Array(10 << 20)
  for (let i = 0; i < one.length; i += 1024) one[i] = 1 + Math.random() * 250
  eaten.push(one)
  tell('eaten', eaten.length * 10)
  if (eaten.length * 10 < limit) setTimeout(() => eat(limit), 60)
}
const typeIn = () => { document.getElementById('field').focus(); return document.activeElement.id }
tell('ready', 'counts')
