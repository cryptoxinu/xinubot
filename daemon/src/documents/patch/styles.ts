import { type Format, formatOf } from '../formats.ts';
import { type Parts, attribute, plain, utf8 } from './zip.ts';

/** The formats of the cells by their style, for the question whether a cell shows a day. */
export function formatsIn(parts: Parts, main: string): (style: string | undefined) => Format {
  const part = parts.links(main).find((l) => l.type === 'styles')?.part;
  const text = part === undefined ? '' : parts.text(part);
  const own = new Map(
    [...text.matchAll(/<(?:\w+:)?numFmt\s([^>]*)>/g)].map(([, a = '']) => [
      Number(attribute(a, 'numFmtId')),
      plain(utf8(attribute(a, 'formatCode') ?? '')),
    ]),
  );
  const list = /<(?:\w+:)?cellXfs(?=[\s>])[^>]*>([^]*?)<\/(?:\w+:)?cellXfs>/.exec(text)?.[1] ?? '';
  const ids = [...list.matchAll(/<(?:\w+:)?xf(?=[\s/>])([^>]*)>/g)].map(([, a = '']) =>
    Number(attribute(a, 'numFmtId') ?? 0),
  );
  return (style) => formatOf(ids[Number(style ?? 0)] ?? 0, own);
}
/** Whether the days of a workbook are counted from 1904 on. `text`: its main part. */
export const is1904 = (text: string): boolean => /\sdate1904\s*=\s*["'](?:1|true)["']/.test(text);
