import { areFigures, withoutUnseen } from './letters.ts';

/** A piece of a line with its looks. */
export interface Piece {
  text: string;
  bold?: true;
  italic?: true;
  code?: true;
}
export type Block =
  | { is: 'heading'; level: number; pieces: Piece[] }
  | { is: 'paragraph'; pieces: Piece[] }
  | { is: 'item'; level: number; /** Null for a bullet. */ number: number | null; pieces: Piece[] }
  | { is: 'table'; header: Piece[][]; rows: Piece[][][]; right: boolean[] }
  | { is: 'quote'; pieces: Piece[] }
  | { is: 'code'; lines: string[] }
  | { is: 'rule' }
  /** One of the pictures that came with the text, from 1. `width`: in hundredths of the line, 0 as it fits. */
  | { is: 'picture'; n: number; width: number }
  | { is: 'page' };

const LINK = /!?\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g;
/** An address goes in as text: nothing in a new file leads out of it or loads from outside (rule 24). */
const withoutLinks = (text: string): string =>
  text.replace(LINK, (all, label: string, url: string) =>
    all.startsWith('!') ? label : label === url || url === '' ? label || url : `${label} (${url})`,
  );

const MARKS = /(\*\*\*|___|\*\*|__|\*|_|`+)/;
/** Bold, italic and code in a line. A mark without its partner stays the sign that it is. */
export function piecesOf(line: string): Piece[] {
  const out: Piece[] = [];
  const add = (text: string, looks: Omit<Piece, 'text'>): void => {
    const last = out.at(-1);
    if (text === '') return;
    if (
      last !== undefined &&
      last.bold === looks.bold &&
      last.italic === looks.italic &&
      last.code === looks.code
    )
      last.text += text;
    else out.push({ text, ...looks });
  };
  const plain = (text: string): string => text.replaceAll(/\\([\\`*_{}[\]()#+\-.!|>~$])/g, '$1');
  const walk = (text: string, looks: Omit<Piece, 'text'>): void => {
    let rest = text;
    while (rest !== '') {
      const m = MARKS.exec(rest);
      const mark = m?.[1];
      if (m === null || mark === undefined) return add(plain(rest), looks);
      const before = rest.slice(0, m.index);
      const after = rest.slice(m.index + mark.length);
      const isEscaped = /(?:^|[^\\])(?:\\\\)*\\$/.test(before);
      // Within a word an underscore is a letter: `file_name_2`.
      const isInWord = mark.startsWith('_') && /[\p{L}\p{N}]$/u.test(before);
      const end = isEscaped || isInWord || /^\s|^$/.test(after) ? -1 : endOf(after, mark);
      if (end < 0) {
        add(plain(before + (isEscaped ? mark : '')) + (isEscaped ? '' : mark), looks);
        rest = after;
        continue;
      }
      add(plain(before), looks);
      const inside = after.slice(0, end);
      if (mark.startsWith('`')) add(inside, { ...looks, code: true });
      else
        walk(inside, {
          ...looks,
          ...(mark.length > 1 ? { bold: true as const } : {}),
          ...(mark.length !== 2 ? { italic: true as const } : {}),
        });
      rest = after.slice(end + mark.length);
    }
  };
  walk(withoutLinks(withoutUnseen(line)), {});
  return out;
}
/** Where the partner of a mark stands: not after a blank, and no part of a longer mark. */
function endOf(text: string, mark: string): number {
  const sign = mark[0] ?? '';
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) {
    if (sign === '`') return at;
    const isLonger = text[at + mark.length] === sign && text[at - 1] !== sign;
    if (at === 0 || /[\s\\]/.test(text[at - 1] ?? '') || (mark.length < 3 && isLonger)) continue;
    if (mark.length === 1 && text[at - 1] === sign) continue;
    if (sign === '_' && /[\p{L}\p{N}]/u.test(text[at + mark.length] ?? '')) continue;
    return at;
  }
  return -1;
}

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) =>
      c
        .trim()
        .replaceAll('\\|', '|')
        .replaceAll(/<br\s*\/?>/gi, '\n'),
    );
const isRuler = (line: string | undefined): boolean =>
  line !== undefined && line.includes('-') && /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(line);
const ITEM = /^(\s*)(?:([-*+•])|(\d{1,4})[.)])\s+(.*)$/;

/** The blocks of a text in Markdown. What it does not know stays as the text that it is; nothing is dropped. */
export function blocksOf(markdown: string): Block[] {
  const lines = withoutUnseen(markdown).replaceAll('\r\n', '\n').replaceAll('\t', '    ').split('\n');
  const blocks: Block[] = [];
  let open: string[] = [];
  const close = (): void => {
    if (open.length > 0) blocks.push({ is: 'paragraph', pieces: piecesOf(joinLines(open)) });
    open = [];
  };
  /** The blanks before each level of the list that is read. */
  let indents: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fence = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (fence !== undefined) {
      close();
      const inside: string[] = [];
      while (++i < lines.length && !(lines[i] ?? '').trimStart().startsWith(fence))
        inside.push(lines[i] ?? '');
      blocks.push({ is: 'code', lines: inside });
      continue;
    }
    const last = blocks.at(-1);
    if (line.trim() === '') {
      close();
      continue;
    }
    // Signs at the end close the heading only behind a blank: `# About C#` keeps its own.
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)(?:(?<=\s)#+)?\s*$/.exec(line);
    if (heading !== null) {
      close();
      blocks.push({
        is: 'heading',
        level: heading[1]?.length ?? 1,
        pieces: piecesOf((heading[2] ?? '').trimEnd()),
      });
      continue;
    }
    if (/^\s*(?:\\newpage|<!--\s*page\s*-->|\f)\s*$/i.test(line)) {
      close();
      blocks.push({ is: 'page' });
      continue;
    }
    const picture = /^\\picture (\d{1,2}) (\d{1,3})$/.exec(line);
    if (picture !== null) {
      close();
      blocks.push({ is: 'picture', n: Number(picture[1]), width: Number(picture[2]) });
      continue;
    }
    if (/^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      close();
      blocks.push({ is: 'rule' });
      continue;
    }
    if (line.includes('|') && isRuler(lines[i + 1])) {
      close();
      const header = cellsOf(line);
      const marks = cellsOf(lines[++i] ?? '');
      const rows: string[][] = [];
      while (i + 1 < lines.length && (lines[i + 1] ?? '').includes('|') && (lines[i + 1] ?? '').trim() !== '')
        rows.push(cellsOf(lines[++i] ?? ''));
      const width = Math.max(header.length, ...rows.map((r) => r.length));
      const full = (r: readonly string[]): string[] => Array.from({ length: width }, (_, k) => r[k] ?? '');
      const right = full(marks).map((m, k) =>
        /-:$/.test(m) ? !m.startsWith(':') : areFigures(rows.map((r) => r[k] ?? '')),
      );
      blocks.push({
        is: 'table',
        header: full(header).map(piecesOf),
        rows: rows.map((r) => full(r).map(piecesOf)),
        right,
      });
      continue;
    }
    const item = ITEM.exec(line);
    if (item !== null) {
      close();
      const [, blanks = '', , number, text = ''] = item;
      if (last?.is !== 'item') indents = [];
      while (indents.length > 0 && blanks.length < (indents.at(-1) ?? 0)) indents.pop();
      if (indents.length === 0 || blanks.length > (indents.at(-1) ?? 0) + 1) indents.push(blanks.length);
      blocks.push({
        ...{ is: 'item', level: Math.min(indents.length - 1, 4) },
        ...{ number: number === undefined ? null : Number(number), pieces: piecesOf(text) },
      });
      continue;
    }
    const quote = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quote !== null) {
      close();
      const said = [quote[1] ?? ''];
      while (/^\s{0,3}>/.test(lines[i + 1] ?? '')) said.push((lines[++i] ?? '').replace(/^\s{0,3}>\s?/, ''));
      blocks.push({ is: 'quote', pieces: piecesOf(joinLines(said)) });
      continue;
    }
    // A line that goes on with an item stands under it.
    if (
      open.length === 0 &&
      last?.is === 'item' &&
      /^\s{2,}/.test(line) &&
      (lines[i - 1] ?? '').trim() !== ''
    ) {
      last.pieces.push({ text: ' ' }, ...piecesOf(line.trim()));
      continue;
    }
    open.push(line);
  }
  close();
  return blocks;
}

/** Lines of one paragraph flow together, but for a line that ends in two blanks or a backslash, as in an address. */
const joinLines = (lines: readonly string[]): string =>
  lines
    .map((l, i) =>
      i === lines.length - 1
        ? l.trim()
        : /(?: {2,}|\\)$/.test(l)
          ? `${l.replace(/\\$/, '').trim()}\n`
          : `${l.trim()} `,
    )
    .join('');

export const textOf = (pieces: readonly Piece[]): string => pieces.map((p) => p.text).join('');
/** Every text of the blocks, for the check of the file that is made of them. */
export const textsOf = (blocks: readonly Block[]): string[] =>
  blocks.flatMap((b) => {
    if (b.is === 'rule' || b.is === 'page' || b.is === 'picture') return [];
    if (b.is === 'code') return b.lines;
    if (b.is === 'table') return [b.header, ...b.rows].flat().map(textOf);
    return [textOf(b.pieces)];
  });
