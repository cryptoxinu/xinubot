import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function event() {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    fire: (...args) => Promise.all(listeners.map((fn) => fn(...args))),
  };
}
function channel() {
  const onMessage = event(),
    onDisconnect = event();
  const left = { onMessage, onDisconnect, disconnect: () => onDisconnect.fire() };
  const right = { ...left, onMessage: event() };
  left.postMessage = (m) => right.onMessage.fire(m);
  right.postMessage = (m) => onMessage.fire(m);
  return [left, right];
}

test('the toolbar shares just the chosen document and a second tap stops it', async () => {
  const badge = [],
    targets = [],
    answers = [];
  const action = {
    onClicked: event(),
    setBadgeText: ({ text }) => badge.push(text),
    setTitle: () => {},
    setBadgeBackgroundColor: () => {},
  };
  const [native, host] = channel();
  host.onMessage.addListener((m) => answers.push(m));
  let stopped = 0;
  host.onDisconnect.addListener(() => stopped++);
  const onConnect = event();
  const tab = { id: 31, url: 'https://sample.test/' };
  const runtime = {
    onConnect,
    connectNative: (name) => {
      assert.equal(name, 'org.xinu.tab');
      return native;
    },
    connect: ({ name }) => {
      const [one, two] = channel();
      Object.assign(one, { name, sender: { tab, frameId: 0 } });
      onConnect.fire(one);
      return two;
    },
  };
  const scripting = {
    executeScript: async ({ target, func, args }) => {
      targets.push(target.tabId);
      return [{ result: func(...args) }];
    },
  };
  let clicks = 0;
  const button = {
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'First',
    getClientRects: () => [{}],
    closest: () => null,
    getAttribute: () => null,
    hasAttribute: () => false,
    matches: () => false,
    click: () => clicks++,
  };
  const document = {
    visibilityState: 'visible',
    title: 'One page',
    body: { innerText: 'One page' },
    querySelectorAll: () => [button],
    querySelector: () => null,
  };
  const chrome = { runtime, action, scripting };
  runInNewContext(readFileSync(new URL('./chrome/worker.js', import.meta.url), 'utf8'), {
    chrome,
    crypto,
    location: new URL(tab.url),
    document,
    getComputedStyle: () => ({ visibility: 'visible' }),
    window: { addEventListener: () => {}, removeEventListener: () => {} },
  });
  await action.onClicked.fire(tab);
  assert.equal(answers.pop().start, true);
  await host.postMessage({ ready: true });
  assert.equal(badge.at(-1), 'STOP');
  const send = async (m) => {
    await host.postMessage({ ...m, request: 'id' });
    return answers.pop().result;
  };
  const read = async () => (await send({ op: 'read' })).items[0].ref;
  const first = await read();
  button.innerText = 'Second';
  assert.ok((await send({ op: 'click', ref: first })).stopped);
  assert.equal(clicks, 0);
  button.innerText = 'Pay now';
  document.body.innerText = 'Wind Shop\nTotal $18.00\nPay today';
  const before = await send({ op: 'read' });
  assert.match(before.money, /Wind Shop\nTotal \$18\.00/);
  document.body.innerText = 'Wind Shop\nTotal $80.00\nPay today';
  const changed = await send({ op: 'click', ref: before.items[0].ref });
  assert.match(changed.stopped, /approval again/);
  assert.equal(clicks, 0);
  assert.notEqual(changed.items[0].ref, before.items[0].ref);
  assert.match(changed.money, /\$80\.00/);
  const next = changed.items[0].ref;
  assert.ok((await send({ op: 'click', ref: next })).done);
  assert.ok((await send({ op: 'click', ref: next })).stopped);
  assert.equal(clicks, 1);
  await action.onClicked.fire({ id: 91, url: 'https://other.test/' });
  assert.deepEqual(targets, [31]);
  assert.equal(stopped, 1);
  assert.equal(badge.at(-1), '');
  await host.postMessage({ op: 'read' });
  assert.equal(answers.length, 0);
});
