import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type Desk, MARKS, type Mark, type Shown, isMark } from './desk.ts';

const MOST_BYTES = 64 * 1024;
const VIA = { mail: 'mail', slack: 'Slack', text: 'text' } as const;

const SIGNS: Readonly<Record<string, string>> = {
  ...{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' },
};
const safe = (s: string): string => s.replace(/[&<>"']/g, (c) => SIGNS[c] ?? c);

const STYLE = `
:root { color-scheme: light dark; --back: #f6f5f2; --paper: #fff; --ink: #1d1d1b; --soft: #6a6963; --line: #dddbd4; --good: #1f7a45; --not_me: #9a5b00; --wrong: #b3261e }
@media (prefers-color-scheme: dark) { :root { --back: #161615; --paper: #20201e; --ink: #efeee9; --soft: #a3a199; --line: #3a3935; --good: #6fcf97; --not_me: #f0b357; --wrong: #ff8a80 } }
* { box-sizing: border-box }
body { margin: 0; background: var(--back); color: var(--ink); font: 17px/1.5 -apple-system, system-ui, sans-serif }
header, main, footer { max-width: 42rem; margin: 0 auto; padding: 0 1.25rem }
header { padding-top: 2.5rem } h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 .5rem }
p { margin: 0 0 .75rem } .soft { color: var(--soft); font-size: .9rem }
#count { position: sticky; top: 0; z-index: 1; background: var(--back); border-bottom: 1px solid var(--line); padding: .6rem 1.25rem; max-width: 42rem; margin: 0 auto 1.5rem; font-size: .9rem }
article { background: var(--paper); border: 1px solid var(--line); border-radius: 14px; padding: 1.1rem 1.25rem; margin: 0 0 1.5rem; scroll-margin-top: 4rem }
article h2 { font-size: 1rem; margin: 0 } .asked { margin: .15rem 0 .9rem }
blockquote { margin: 0 0 .9rem; padding-left: .8rem; border-left: 3px solid var(--line); color: var(--soft); font-size: .95rem; white-space: pre-wrap; overflow-wrap: anywhere }
.subject { font-weight: 600; margin-bottom: .4rem } .text { white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: 1rem }
.rough { color: var(--not_me); font-size: .9rem }
.marks { display: flex; gap: .5rem; flex-wrap: wrap }
button { font: inherit; min-height: 44px; padding: 0 1.1rem; border-radius: 10px; border: 1px solid var(--line); background: none; color: inherit; cursor: pointer }
button[aria-pressed=true] { border-color: currentColor; font-weight: 600 }
[data-mark=good][aria-pressed=true] { color: var(--good) } [data-mark=not_me][aria-pressed=true] { color: var(--not_me) } [data-mark=wrong][aria-pressed=true] { color: var(--wrong) }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px }
.more { margin-top: 1rem } .more[hidden] { display: none } label { display: block; font-size: .9rem; margin-bottom: .75rem }
textarea, input { display: block; width: 100%; font: inherit; font-size: 1rem; margin-top: .25rem; padding: .6rem .7rem; border: 1px solid var(--line); border-radius: 10px; background: var(--back); color: inherit }
textarea { resize: vertical; field-sizing: content; min-height: 6rem }
.state { font-size: .85rem; color: var(--soft); min-height: 1.3em; margin: .6rem 0 0 } .state.bad { color: var(--wrong) }
footer { padding-bottom: 4rem } #result { padding-left: 1.1rem }
`;
/** Saves by itself. What fails says so on the draft, and nothing is lost: it is still in its field. */
const SCRIPT = `
const all = [...document.querySelectorAll('article')];
const count = () => {
  const done = all.filter((a) => a.dataset.mark).length;
  document.querySelector('#count').textContent = done === all.length ? 'All ' + done + ' are marked. Thank you.' : done + ' of ' + all.length + ' marked';
};
const show = (a) => {
  for (const b of a.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mark === a.dataset.mark));
  a.querySelector('.more').hidden = !a.dataset.mark || a.dataset.mark === 'good';
};
const save = async (a) => {
  const state = a.querySelector('.state');
  const n = (a.n = (a.n || 0) + 1);
  const tell = (text, bad) => { if (a.n === n) { state.textContent = text; state.classList.toggle('bad', bad); } };
  tell('Saving', false);
  try {
    const r = await fetch('mark', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.dataset.id, mark: a.dataset.mark, text: a.querySelector('textarea').value, why: a.querySelector('input').value }) });
    if (!r.ok) throw new Error();
    const { result } = await r.json();
    document.querySelector('#result').replaceChildren(...result.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
    tell('Saved', false);
  } catch { tell('This was not saved. Is the review still running?', true); }
};
for (const a of all) {
  if (!a.querySelector('.more')) continue;
  show(a);
  a.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    a.dataset.mark = b.dataset.mark; show(a); count(); save(a);
  });
  let wait;
  a.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => save(a), 800); });
}
count();
`;

const asked = (s: Shown): string => `You said: “${s.ask}”`;
function article(s: Shown): string {
  const head = `<h2>${safe(s.to)}, ${VIA[s.via]}</h2><p class="asked soft">${safe(asked(s))}</p>`;
  const theirs = s.theirs === null ? '' : `<blockquote>${safe(s.theirs)}</blockquote>`;
  if (s.text === null)
    return `<article data-mark="none">${head}${theirs}<p class="rough">No text came for this one.</p></article>`;
  const id = safe(s.id);
  const marks = (Object.keys(MARKS) as Mark[])
    .map((m) => `<button type="button" data-mark="${m}" aria-pressed="false">${MARKS[m]}</button>`)
    .join('');
  return `<article data-id="${id}" data-mark="${s.mark ?? ''}">${head}${theirs}
${s.subject === null ? '' : `<p class="subject">${safe(s.subject)}</p>`}<div class="text">${safe(s.text)}</div>
${s.rough === null ? '' : `<p class="rough">${safe(s.rough)}</p>`}<div class="marks" role="group" aria-label="What do you think of it?">${marks}</div>
<div class="more" hidden><label>What is off? You can leave this empty.<input type="text" maxlength="250" value="${safe(s.why)}"></label>
<label>How would you write it? Change the text, or leave it.<textarea maxlength="8000">${safe(s.mine ?? s.text)}</textarea></label></div>
<p class="state" role="status"></p></article>`;
}

/** The whole review on one page. It loads nothing from anywhere, and says which model it was only in the terminal. */
export function pageOf(
  shown: readonly Shown[],
  result: readonly string[],
  o: { nonce: string; isScripted: boolean },
): string {
  const what = o.isScripted
    ? 'No model wrote these. They are examples, to try the review with.'
    : 'A model wrote them the way your voices say. All the people are invented.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Does this sound like you?</title><style nonce="${o.nonce}">${STYLE}</style></head>
<body><header><h1>Does this sound like you?</h1><p>${shown.length} messages, each to somebody else. ${what}</p>
<p class="soft">Good: you would send it. Not me: the words are not yours. Wrong: it says something that is not true or that you did not ask for. If you change a text, the next ones learn from it.</p></header>
<div id="count" role="status"></div><main>${shown.map(article).join('\n')}</main>
<footer><h2>So far</h2><ul id="result">${result.map((l) => `<li>${safe(l)}</li>`).join('')}</ul></footer>
<script nonce="${o.nonce}">${SCRIPT}</script></body></html>`;
}

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) return null;
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Shows it on this computer alone. The address holds a secret, and a page of somebody else that finds the port gets
 * nothing: neither its name for this computer nor its origin is ours.
 */
export async function servePage(
  desk: Pick<Desk, 'shown' | 'mark' | 'model'>,
  resultOf: (shown: readonly Shown[]) => string[],
  port = 0,
): Promise<{ url: string; close(): Promise<void> }> {
  const secret = randomBytes(18).toString('base64url');
  let host = '';
  const isOurs = (path: string): boolean => {
    const [given, wanted] = [Buffer.from(path), Buffer.from(`/${secret}/`)];
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  };
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const end = (status: number, type = 'text/plain', body = ''): void => {
      res.writeHead(status, {
        ...{ 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' },
        ...{ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
        ...(type === 'text/html' ? { 'content-security-policy': policy } : {}),
      });
      res.end(body);
    };
    const nonce = randomBytes(16).toString('base64');
    const policy = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
    const url = req.url ?? '';
    const isMarking = url.endsWith('/mark');
    if (req.headers.host !== host || !isOurs(isMarking ? url.slice(0, -4) : url)) return end(404);
    if (!isMarking) {
      if (req.method !== 'GET') return end(405);
      const shown = desk.shown();
      return end(
        200,
        'text/html',
        pageOf(shown, resultOf(shown), { nonce, isScripted: desk.model === null }),
      );
    }
    if (req.method !== 'POST') return end(405);
    if (req.headers.origin !== `http://${host}` || req.headers['content-type'] !== 'application/json')
      return end(403);
    const { id, mark, text, why } = ((await bodyOf(req)) ?? {}) as Record<string, unknown>;
    const isText = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string';
    if (typeof id !== 'string' || !isMark(mark) || !isText(text) || !isText(why)) return end(400);
    await desk.mark(id, {
      mark,
      ...(text === undefined ? {} : { text }),
      ...(why === undefined ? {} : { why }),
    });
    end(200, 'application/json', JSON.stringify({ result: resultOf(desk.shown()) }));
  };
  const server = createServer((req, res) => {
    // What went wrong is no concern of the page, which says that it was not saved.
    answer(req, res).catch(() => (res.headersSent ? res.end() : res.writeHead(500).end()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `http://${host}/${secret}/`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
