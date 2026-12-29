import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// The app's own frame in a deterministic event loop. No page script is evaluated here.
const frame = readFileSync(
  new URL('../../../apps/shared/Packages/XinuPlatform/Sources/Compat/Free/frame.js', import.meta.url),
  'utf8',
);
type Wire = { kind: string; event: Record<string, unknown> };
function mounted() {
  const events: Wire[] = [];
  const calls: unknown[] = [];
  const listeners = new Map<string, (event: object) => void>();
  let clock = 0;
  let beat: (() => void) | undefined;
  let draw: (() => void) | undefined;
  let terminated = 0;
  let canvases = 0;
  const workers: Worker[] = [];
  class Worker {
    onmessage?: (msg: { data: object }) => void;
    constructor() {
      workers.push(this);
    }
    postMessage(m: Wire) {
      events.push(m);
    }
    terminate() {
      terminated++;
    }
  }
  const surface = {
    addEventListener: (name: string, fn: (event: object) => void) => listeners.set(name, fn),
    transferControlToOffscreen: () => ++canvases,
    replaceWith: () => undefined,
    focus: () => undefined,
    setPointerCapture: () => undefined,
  };
  const web = {
    webkit: {
      messageHandlers: { free: { postMessage: (v: string) => calls.push(JSON.parse(v) as unknown) } },
    },
  };
  runInNewContext(frame, {
    window: web,
    document: { createElement: () => surface, querySelector: () => surface },
    addEventListener: surface.addEventListener,
    Blob,
    URL,
    Worker,
    innerWidth: 300,
    innerHeight: 400,
    devicePixelRatio: 2,
    requestAnimationFrame: (fn: () => void) => {
      draw = fn;
    },
    performance: { now: () => clock },
    setInterval: (fn: () => void, ms: number) => {
      assert.equal(ms, 250);
      beat = fn;
    },
    clearInterval: () => {
      beat = undefined;
    },
  });
  const page = web as unknown as {
    startPage(s: string, state: object, look: object): void;
    pausePage(value: boolean): void;
    finishPage(): void;
  };
  const start = () => page.startPage('', { value: 1 }, {});
  const emit = (name: string, event: object) => listeners.get(name)?.({ isTrusted: true, ...event });
  start();
  return {
    page,
    start,
    events,
    calls,
    emit,
    draw: () => draw?.(),
    response: (data: object) => workers.at(-1)?.onmessage?.({ data }),
    tick: (ms: number) => {
      clock += ms;
      beat?.();
    },
    ends: () => terminated,
  };
}
test('free.leash: five seconds without an answer, only a manual restart gets a new canvas', () => {
  const f = mounted();
  assert.deepEqual(Object.keys(f.events[0]?.event ?? {}).sort(), [
    'canvas',
    'height',
    'look',
    'scale',
    'state',
    'width',
  ]);
  f.tick(4750);
  assert.equal(f.ends(), 0);
  f.response({ pong: true });
  f.tick(250);
  assert.equal(f.ends(), 0);
  f.tick(4750);
  assert.equal(f.ends(), 1);
  assert.equal(f.calls.at(-1), 'loop');
  f.tick(5000);
  assert.equal(f.events.filter((e) => e.kind === 'start').length, 1);
  f.start();
  assert.equal(f.events.at(-1)?.event['canvas'], 2);
  f.page.finishPage();
  assert.equal(f.ends(), 2);
});
test('free.touch: coalesce moves, suppress system shortcuts and stop input and calls under a sheet', () => {
  const f = mounted();
  const event = { pointerId: 1, clientX: 5, clientY: 8 };
  f.emit('pointermove', event);
  f.emit('pointermove', { ...event, clientX: 7 });
  f.draw();
  assert.equal(f.events.length, 2);
  assert.equal(f.events[1]?.event['x'], 7);
  f.emit('keydown', { key: 'd', metaKey: true });
  f.emit('keydown', { key: 'x', ctrlKey: true });
  f.response({ op: 'other' });
  assert.deepEqual(f.calls, ['ready']);
  f.page.pausePage(true);
  f.emit('keydown', { key: 'a' });
  f.emit('pointerdown', event);
  f.response({ op: 'field', name: 'a' });
  assert.equal(f.events.length, 2);
  assert.deepEqual(f.calls, ['ready']);
  f.page.pausePage(false);
  f.response({ op: 'field', name: 'a' });
  assert.deepEqual(f.calls.at(-1), { op: 'field', name: 'a' });
  f.emit('keydown', { key: 'q' });
  assert.equal(f.events.at(-1)?.event['key'], 'q');
});

test('free.bridge: drop excess and oversized calls before they reach the app', () => {
  const f = mounted();
  for (let n = 0; n < 11; n++) f.response({ op: 'get' });
  assert.equal(f.calls.length, 11, 'ready and ten calls');
  f.tick(1000);
  f.response({ op: 'set', values: { data: 'x'.repeat(1024 * 1024) } });
  assert.equal(f.calls.length, 11);
  f.response({ op: 'size', height: 200 });
  assert.deepEqual(f.calls.at(-1), { op: 'size', height: 200 });
  f.page.finishPage();
  f.response({ op: 'get' });
  assert.equal(f.calls.length, 12, 'nothing from a former worker');
});
