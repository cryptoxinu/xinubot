import type { CardWords } from './cards.ts';
import type { EarlierChat } from './earlier.ts';
import type { Chat, FactOut, FileOut, Item, PersonOut } from './gather.ts';
import type { LeftOut, LeftOutKind } from './what.ts';

/**
 * The pages to read (docs/design/DESIGN.md). They hold no script and load nothing from outside, and every text of the
 * space is escaped: what somebody wrote into a message is never more than words.
 */
const RULES =
  "default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const STYLE = `
:root{color-scheme:light dark;--canvas:#fff;--ink:#1c1c1c;--on:#fff;--text2:rgb(28 28 28/.66);--bubble:rgb(28 28 28/.06);--line:rgb(28 28 28/.12)}
@media(prefers-color-scheme:dark){:root{--canvas:#101010;--ink:#f5f5f5;--on:#1c1c1c;--text2:rgb(245 245 245/.64);--bubble:rgb(245 245 245/.1);--line:rgb(245 245 245/.15)}}
@media(prefers-contrast:more){:root{--text2:var(--ink);--line:var(--text2)}}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink);font:1rem/1.45 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:44rem;margin:0 auto;padding:40px 20px 80px}
h1{font-size:1.75rem;line-height:1.2;font-weight:600;letter-spacing:-.4px;margin:0 0 8px}
h2{font-size:1.1875rem;line-height:1.3;font-weight:600;margin:32px 0 8px}
p{margin:0 0 10px}b,strong{font-weight:600}a{color:inherit}
code{font-family:ui-monospace,monospace;font-size:.9em}
.second,time{color:var(--text2);font-size:.9375rem}
ul.rows{list-style:none;margin:0;padding:0}ul.rows>li{padding:10px 0}
ul.rows>li>span{display:block}
.said{display:flex;flex-direction:column;align-items:flex-start;margin:0 0 16px}
.said>time{font-size:.8125rem;margin:0 12px 4px}
.words{white-space:pre-wrap;background:var(--bubble);border-radius:19px;padding:10px 14px;max-width:100%}
.owner{align-items:flex-end}.owner .words{background:var(--ink);color:var(--on);max-width:85%}
.card{border:1px solid var(--line);border-radius:22px;padding:16px;margin:6px 0 0;width:100%;white-space:pre-wrap}
.card b{display:block;margin-bottom:4px}
.wide{overflow-x:auto}table{border-collapse:collapse;white-space:normal;font-variant-numeric:tabular-nums}
td,th{text-align:left;vertical-align:top;padding:6px 12px 6px 0;border-top:1px solid var(--line);font-weight:400}th{font-weight:600;border:0}
img{display:block;max-width:100%;max-height:32rem;border-radius:14px;margin:6px 0 0}
@media print{main{padding:0;max-width:none}.said,.card,li{break-inside:avoid}.owner .words{background:none;color:inherit;border:1px solid var(--line)}}
`;

const ESCAPES: Readonly<Record<string, string>> = {
  ...{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' },
};
/** Without the marks that turn the direction of what follows them, and without controls. */
export const escaped = (text: string): string =>
  text
    .replace(/[\u202a-\u202e\u2066-\u2069]|(?![\n\t])\p{Cc}/gu, '')
    .replace(/[&<>"']/g, (c) => ESCAPES[c] ?? '');

/** The little of Markdown that reads badly as it is written. It works on escaped text and adds only its own marks. */
const marked = (text: string): string =>
  escaped(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/^#{1,6} +(.+)$/gm, '<b>$1</b>')
    .replace(/^(\s*)[-*] +/gm, '$1• ');

/** From a page `depth` folders down. */
const linkTo = (path: string, depth: number): string =>
  `${'../'.repeat(depth)}${path.split('/').map(encodeURIComponent).join('/')}`;

export class Dates {
  readonly #day: Intl.DateTimeFormat;
  readonly #time: Intl.DateTimeFormat;
  constructor(zone: string) {
    this.#day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: zone });
    this.#time = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: zone,
    });
  }
  day = (at: number): string => this.#day.format(at);
  time = (at: number): string => this.#time.format(at);
}

const page = (title: string, body: string): string =>
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${RULES}">
<meta name="viewport" content="width=device-width"><meta name="referrer" content="no-referrer">
<title>${escaped(title)}</title><style>${STYLE}</style></head>
<body><main>
${body}
</main></body></html>
`;

const titleOf = (c: Chat): string => (c.title === '' ? 'Chat' : c.title);
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const MISSING: Readonly<Record<LeftOutKind, (n: number) => string>> = {
  vault_values: (n) =>
    `What your vault keeps (${count(n, 'item')}). A chat has the name of the item in its place.`,
  other_spaces: (n) => `${count(n, 'thing')} that also belong${n === 1 ? 's' : ''} to another space.`,
  not_known_of_which: (n) =>
    `${count(n, 'fact or note', 'facts and notes')} of no single space. The export of Personal has them.`,
  private_chats: (n) => `${count(n, 'chat')} that only another of your devices shows.`,
  forgotten: (n) => `What you had forgotten, and what repeats it (${n}).`,
  lost_files: (n) =>
    n === 1
      ? 'One file that was damaged and of which there is no good copy. Its chat says where it stood.'
      : `${n} files that were damaged and of which there is no good copy. Their chats say where they stood.`,
  sign_ins: (n) => `The sign-ins of ${count(n, 'connected account')}.`,
  permissions: () => 'Settings, and what your bots may do.',
  log: () => 'The log of what was done.',
  working_copies: () =>
    'Search indexes, copies of your mail and other services, and what a bot only worked with.',
};
export const missingInWords = (leftOut: readonly LeftOut[]): string[] =>
  leftOut.map(({ what, n }) => MISSING[what](n ?? 0));

export function startPage(o: {
  space: string;
  at: number;
  dates: Dates;
  chats: readonly Chat[];
  earlierChats: readonly EarlierChat[];
  notes: number;
  files: number;
  leftOut: readonly LeftOut[];
}): string {
  const { dates } = o;
  const chats = o.chats
    .toReversed()
    .map(
      (c) =>
        `<li><a href="${linkTo(c.path, 0)}">${escaped(titleOf(c))}</a>` +
        `<span class="second">${dates.day(c.at)}, ${count(c.messages, 'message')}${c.isArchived ? ', archived' : ''}</span></li>`,
    );
  const earlier = o.earlierChats
    .toReversed()
    .map(
      (c) =>
        `<li><a href="${linkTo(c.path, 0)}">${escaped(c.title)}</a>` +
        `<span class="second">${c.at === null ? 'Date unknown' : dates.day(c.at)}, ${count(c.messages, 'message')}</span></li>`,
    );
  const folders = [
    `<li><a href="${linkTo('What I Know.html', 0)}">What I Know</a></li>`,
    ...(o.files > 0
      ? [`<li><a href="Files/">Files</a><span class="second">${count(o.files, 'file')}</span></li>`]
      : []),
    ...(o.notes > 0
      ? [`<li><a href="Notes/">Notes</a><span class="second">${count(o.notes, 'note')}</span></li>`]
      : []),
  ];
  return page(
    `${o.space}, ${dates.day(o.at)}`,
    `<h1>${escaped(o.space)}</h1>
<p class="second">All of this space as it was on ${dates.time(o.at)}. These are plain files and need no app. The same stands in data.json for other programs.</p>
<ul class="rows">${folders.join('')}</ul>
<h2>Chats</h2>
${chats.length === 0 ? '<p class="second">There were none.</p>' : `<ul class="rows">${chats.join('\n')}</ul>`}
${earlier.length === 0 ? '' : `<h2>Chats with your earlier assistant</h2><ul class="rows">${earlier.join('\n')}</ul>`}
<h2>Not in here</h2>
<ul class="rows">${missingInWords(o.leftOut)
      .map((line) => `<li>${escaped(line)}</li>`)
      .join('')}</ul>`,
  );
}

const PICTURES = /^image\/(?:png|jpeg|gif|webp|heic|avif)$/;
function fileIn(f: FileOut): string {
  if (f.path === null) return `<div class="card">${escaped(f.name)}\nThis file was lost.</div>`;
  const to = linkTo(f.path, 1);
  const name = escaped(f.name);
  return PICTURES.test(f.mediaType)
    ? `<a href="${to}"><img src="${to}" alt="${name}" loading="lazy"></a>`
    : `<div class="card"><a href="${to}">${name}</a></div>`;
}
function cardIn({ title, lines, table }: CardWords): string {
  const cell = (tag: 'td' | 'th', row: readonly string[]): string =>
    `<tr>${row.map((c) => `<${tag}>${marked(c)}</${tag}>`).join('')}</tr>`;
  return [
    '<div class="card">',
    title === '' ? '' : `<b>${escaped(title)}</b>`,
    marked(lines.join('\n')),
    table === undefined
      ? ''
      : `<div class="wide"><table>${cell('th', table.columns)}${table.rows.map((r) => cell('td', r)).join('')}</table></div>`,
    '</div>',
  ].join('');
}

const goesOnFrom = (before: Chat | null | undefined): string => {
  if (before === null) return '';
  const words =
    before === undefined
      ? 'It goes on from a chat that is not in this export.'
      : `It goes on from <a href="${linkTo(before.path, 1)}">${escaped(titleOf(before))}</a>.`;
  return `<p class="second">${words}</p>\n`;
};
/** `before`: the chat that this one goes on from. Null: it began by itself; undefined: that one is not in the export. */
export function chatPage(
  chat: Chat,
  items: readonly Item[],
  { dates, botName, before }: { dates: Dates; botName: string; before: Chat | null | undefined },
): string {
  const who: Readonly<Record<Item['who'], string>> = {
    ...{ owner: 'You', bot: botName, app: 'The app', peer: 'Another bot' },
  };
  const said = items.map(
    (i) =>
      `<div class="said ${i.who}"><time>${escaped(who[i.who])}, ${dates.time(i.at)}</time>${[
        ...i.texts.map((t) => `<div class="words">${marked(t)}</div>`),
        ...i.files.map(fileIn),
        ...i.cards.map(cardIn),
      ].join('')}</div>`,
  );
  const title = titleOf(chat);
  return page(
    title,
    `<h1>${escaped(title)}</h1><p class="second">With ${escaped(botName)}, since ${dates.day(chat.at)}</p>\n${goesOnFrom(before)}${said.join('\n')}`,
  );
}

export function earlierPage(chat: EarlierChat, dates: Dates): string {
  const said = chat.read().map(({ who, at, text }) => {
    const name = who === 'owner' ? 'You' : 'Earlier assistant';
    const when = at === null ? 'date unknown' : dates.time(at);
    return `<div class="said ${who}"><time>${name}, ${when}</time><div class="words">${escaped(text)}</div></div>`;
  });
  return page(
    chat.title,
    `<h1>${escaped(chat.title)}</h1><p class="second">With your earlier assistant</p>\n${said.join('\n')}`,
  );
}

export function knownPage(facts: readonly FactOut[], people: readonly PersonOut[], dates: Dates): string {
  const by = new Map(facts.map((f) => [f.id, f]));
  const row = (f: FactOut): string => {
    const next = f.replacedBy === null ? undefined : by.get(f.replacedBy);
    const until = f.to === null ? '' : ` until ${dates.day(f.to)}`;
    const beside = (f.unsettledWith ?? []).flatMap((id) => by.get(id)?.value ?? []).map(escaped);
    return (
      `<li>${escaped(f.about)}: ${escaped(f.value)}` +
      (f.reason === null ? '' : `<span class="second">Because ${escaped(f.reason)}</span>`) +
      `<span class="second">Since ${dates.day(f.from)}${until}` +
      `${next === undefined ? '' : `. Then: ${escaped(next.value)}`}` +
      `${f.unsure === true ? '. Not settled, it may have changed or be over' : ''}` +
      `${beside.length === 0 ? '' : `. Not settled, as you also said: ${beside.join('; ')}`}</span></li>`
    );
  };
  const groups = [...Map.groupBy(facts, (f) => f.subject)].map(
    ([subject, all]) =>
      `<h2>${escaped(subject.toLowerCase() === 'owner' ? 'You' : subject)}</h2><ul class="rows">${all.map(row).join('')}</ul>`,
  );
  const known =
    people.length === 0
      ? ''
      : `<h2>People and places</h2><ul class="rows">${people.map((p) => `<li>${escaped(p.name)}</li>`).join('')}</ul>`;
  const none = '<p class="second">Nothing yet.</p>';
  return page(
    'What I Know',
    `<h1>What I Know</h1>${groups.join('')}${known}${groups.length === 0 && known === '' ? none : ''}`,
  );
}
