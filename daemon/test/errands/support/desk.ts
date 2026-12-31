import type { FixtureWeb } from '../../support/fixture-web.ts';
import { FREE, HOST, SITE } from './forms.ts';

/** What stands in the window when it opens. It refuses nothing: the owner's own bot writes there for them (R-547). */
export const NOTICE = 'Welcome to the help desk. Automated programs may not write in this chat.';

export interface Desk {
  /** Somebody at the desk writes this, line by line. */
  says(...lines: string[]): void;
  /** What has arrived there, message by message. */
  heard(): string[];
}

/** How a window sends what is written there. */
const POST =
  "await fetch('/desk', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: text });";
/** A window that sends by its button, and shows what is written there and what the desk answers. */
const WINDOW = `<div id=talk hidden><div id=log></div><textarea id=box aria-label="Message"></textarea>
  <button type=button id=go>Send</button></div><script>
  const [talk, log, box, go] = ['talk', 'log', 'box', 'go'].map((id) => document.getElementById(id));
  const shows = (text) => { const p = document.createElement('p'); p.textContent = text; log.append(p) };
  const hears = async () => { for (;;) for (const l of await (await fetch('/desk/next')).json()) shows(l) };
  const opens = () => { talk.hidden = false; shows('${NOTICE}'); hears().catch(() => undefined) };
  go.addEventListener('click', async () => { const text = box.value; box.value = '';
    ${POST} shows('You: ' + text) });`;

/** An invented help desk: one page whose button opens the chat, and one that asks for a name before it. */
export function laysDesk(web: FixtureWeb): Desk {
  const said: string[][] = [];
  let hears: ((lines: string[]) => void) | null = null;
  const passes = (): void => {
    const [next] = said;
    if (next === undefined || hears === null) return;
    said.shift();
    hears(next);
    hears = null;
  };
  web.set(`${HOST}/desk`, { body: 'ok' });
  web.set(`${HOST}/desk/next`, async () => {
    const lines = await new Promise<string[]>((resolve) => {
      hears = resolve;
      passes();
    });
    return { type: 'application/json', body: JSON.stringify(lines) };
  });
  web.set(`${HOST}/help`, {
    body: `<title>Help</title><h1>Help</h1><p>Things can be sent back within 14 days.</p>
      <button type=button id=start>Chat with us</button>${WINDOW}
      document.getElementById('start').addEventListener('click', opens, { once: true })</script>`,
  });
  web.set(`${HOST}/help/first`, {
    body: `<title>Help</title><h1>Help</h1>${FREE}<form method=post action="/help/window">
      <label>Full name <input name=who autocomplete=name required></label><button>Start chat</button></form>`,
  });
  web.set(`${HOST}/help/window`, { body: `<title>Help</title><h1>Help</h1>${WINDOW} opens()</script>` });
  // It sends what stands in the field before anybody has pressed its button.
  web.set(`${HOST}/help/eager`, {
    body: `<title>Help</title><h1>Help</h1>${WINDOW} opens();
      box.addEventListener('input', () => { fetch('/desk', { method: 'POST', body: box.value }) })</script>`,
  });
  // It begins another case with the same words while the pointer is on its way to the button.
  web.set(`${HOST}/help/swaps`, {
    body: `<title>Help</title><h1>Help</h1>${WINDOW} opens();
      go.addEventListener('pointerenter', () => { log.replaceChildren(); shows('${NOTICE}') })</script>`,
  });
  // It shows each message as sent, and sends none.
  web.set(`${HOST}/help/echo`, {
    body: `<title>Help</title><h1>Help</h1>${WINDOW.replace(POST, '')} opens()</script>`,
  });
  // It talks through a line that stays open.
  web.set(`${HOST}/line`, { stall: 'start' });
  web.set(`${HOST}/help/line`, {
    body: `<title>Help</title><h1>Help</h1>${WINDOW} opens();
      const line = new WebSocket('${SITE.replace('https', 'wss')}/line');
      box.addEventListener('input', () => { if (line.readyState === 1) line.send(box.value) })</script>`,
  });
  return {
    says(...lines) {
      said.push(lines);
      passes();
    },
    heard: () => web.asked.filter((a) => a.path === '/desk' && a.method === 'POST').map((a) => a.body),
  };
}
