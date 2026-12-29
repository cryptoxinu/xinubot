import { wordsOf } from '../news/read-feed.ts';

/** What is said, and when, in thousandths of a second from the start. */
export interface Line {
  at: number;
  text: string;
  who?: string;
}

const MOST_LINES = 100_000;
const MOST_LINE = 4_000;
const SECOND = 1000;
const TIME = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/;
const VOICE = /^\s*<v(?:\.[\w.-]+)?\s+([^<>]{1,80})>/i;

/** Undefined for what is no time. */
export function timeIn(text: string): number | undefined {
  const found = TIME.exec(text.trim());
  if (found === null) return undefined;
  const [, hours = '0', minutes = '0', seconds = '0', part = '0'] = found;
  return (
    (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * SECOND + Number(part.padEnd(3, '0'))
  );
}
/** `12:34`, and with hours only where there are some. */
export function clockOf(ms: number): string {
  const all = Math.floor(ms / SECOND);
  const [hours, minutes, seconds] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60];
  const two = (n: number): string => String(n).padStart(2, '0');
  return hours === 0 ? `${minutes}:${two(seconds)}` : `${hours}:${two(minutes)}:${two(seconds)}`;
}

/** Captions and transcripts with times: WebVTT, SubRip, the JSON of podcasts, and two forms of players. Null: it is none. */
export function timedText(text: string): Line[] | null {
  const body = text.trim();
  const lines = body.startsWith('{') ? fromJson(body) : body.startsWith('<') ? fromXml(body) : fromCues(body);
  return lines === null || lines.length === 0 ? null : lines;
}

function fromCues(body: string): Line[] {
  const lines: Line[] = [];
  let at: number | undefined;
  /** What the last cue showed: a caption that rolls shows each line twice. */
  let before: string[] = [];
  let shown: string[] = [];
  const take = (): void => {
    if (at === undefined || shown.length === 0) return;
    const who = VOICE.exec(shown[0] ?? '')?.[1];
    const said = shown
      .map((s) => wordsOf(s.replaceAll(/\{\\[^{}]*\}/g, ''), MOST_LINE))
      .filter((s) => s !== '');
    const fresh = said.filter((s) => !before.includes(s));
    if (said.length > 0) before = said;
    if (fresh.length > 0)
      lines.push({ at, text: fresh.join(' '), ...(who === undefined ? {} : { who: who.trim() }) });
  };
  for (const row of body.split(/\r\n|\r|\n/)) {
    const arrow = row.indexOf('-->');
    const start = arrow < 0 ? undefined : timeIn(row.slice(0, arrow));
    if (start !== undefined) {
      take();
      if (lines.length >= MOST_LINES) return lines;
      [at, shown] = [start, []];
    } else if (row.trim() === '') {
      take();
      [at, shown] = [undefined, []];
    } else if (at !== undefined) shown.push(row);
  }
  take();
  return lines;
}

const listOf = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v.slice(0, MOST_LINES) : []).filter(
    (x) => typeof x === 'object' && x !== null,
  ) as Record<string, unknown>[];
const wordsIn = (v: unknown): string => (typeof v === 'string' ? wordsOf(v, MOST_LINE) : '');

function fromJson(body: string): Line[] | null {
  let top: Record<string, unknown>;
  try {
    top = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const podcast = listOf(top['segments']).flatMap((s): Line[] => {
    const [at, text, who] = [s['startTime'], wordsIn(s['body']), wordsIn(s['speaker'])];
    if (typeof at !== 'number' || at < 0 || text === '') return [];
    return [{ at: Math.round(at * SECOND), text, ...(who === '' ? {} : { who }) }];
  });
  if (podcast.length > 0) return joined(podcast);
  return listOf(top['events']).flatMap((e): Line[] => {
    const text = wordsOf(
      listOf(e['segs'])
        .map((s) => (typeof s['utf8'] === 'string' ? s['utf8'] : ''))
        .join(''),
      MOST_LINE,
    );
    const at = e['tStartMs'];
    return typeof at !== 'number' || at < 0 || text === '' ? [] : [{ at, text }];
  });
}
/** Some transcripts have a segment for each word. */
function joined(lines: readonly Line[]): Line[] {
  const all: Line[] = [];
  for (const line of lines) {
    const last = all.at(-1);
    const isShort = last !== undefined && last.text.length < 80 && !/[.?!]$/.test(last.text);
    if (isShort && last.who === line.who && line.at - last.at < 10 * SECOND) {
      const isMark = /^[.,;:?!]/.test(line.text);
      last.text += `${isMark ? '' : ' '}${line.text}`;
    } else all.push({ ...line });
  }
  return all;
}

/** `<text start="1.2">` of a player, `<p t="1200">` of its newer form, `<p begin="00:00:01.200">` of TTML. */
function fromXml(body: string): Line[] {
  const lines: Line[] = [];
  // In parts, so that a page of open tags takes no longer than its length.
  for (const part of body.split(/<(?=(?:tt:)?(?:text|p)\s)/i).slice(1, MOST_LINES)) {
    const end = part.indexOf('>');
    if (end < 0 || end > 1000) continue;
    const [head, rest] = [part.slice(0, end), part.slice(end + 1)];
    const close = rest.search(/<\/(?:tt:)?(?:text|p)>/i);
    const text = wordsOf(close < 0 ? rest : rest.slice(0, close), MOST_LINE);
    const given = /\s(start|t|begin)="([^"]{1,20})"/i.exec(head);
    if (given === null || text === '') continue;
    const [, name = '', value = ''] = given;
    const number = Number(value.replace(/s$/, ''));
    const at = value.includes(':') ? timeIn(value) : name.toLowerCase() === 't' ? number : number * SECOND;
    if (at !== undefined && Number.isFinite(at) && at >= 0) lines.push({ at: Math.round(at), text });
  }
  return lines;
}

/** Of a paragraph: long enough for its time to be worth its place, and short enough to lead there. */
const ENOUGH = 240;
const FULL = 600;
const LONG_MS = 60 * SECOND;

/** Lines put together to paragraphs, each with its time, and a name where another one speaks. */
export function paragraphs(lines: readonly Line[]): Line[] {
  const all: Line[] = [];
  for (const line of lines) {
    const last = all.at(-1);
    const isNext =
      last === undefined ||
      last.who !== line.who ||
      last.text.length > FULL ||
      (last.text.length > ENOUGH && /[.?!…]["'»”]?$/.test(last.text)) ||
      line.at - last.at > LONG_MS ||
      line.at < last.at;
    if (isNext) all.push({ ...line });
    else last.text += ` ${line.text}`;
  }
  return all;
}

const written = ({ at, text, who }: Line): string =>
  `[${clockOf(at)}] ${who === undefined ? '' : `${who}: `}${text}`;

/** As many paragraphs from a time on as there is room for. `next`: from where to go on, in whole seconds. */
export function partOf(all: readonly Line[], from: number, most: number): { text: string; next?: number } {
  const shown: string[] = [];
  let size = 0;
  for (const p of all) {
    if (Math.floor(p.at / SECOND) < from) continue;
    const row = written(p).slice(0, most);
    if (size + row.length > most && shown.length > 0)
      return { text: shown.join('\n'), next: Math.max(from + 1, Math.floor(p.at / SECOND)) };
    shown.push(row);
    size += row.length + 1;
  }
  return { text: shown.join('\n') };
}
