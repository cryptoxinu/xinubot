import assert from 'node:assert/strict';
import type { Mail, MailFile } from './box.ts';

/** One mail as a service gets it: its lines, unfolded, and its parts with every encoding undone. */
export interface Arrived {
  lines: [name: string, value: string][];
  text: string;
  files: MailFile[];
  raw: string;
}
function splitAt(raw: string): { lines: [string, string][]; body: string } {
  const end = raw.indexOf('\r\n\r\n');
  assert.ok(end > 0, 'a mail has lines and a body');
  const lines = raw
    .slice(0, end)
    .replaceAll(/\r\n(?=[ \t])/g, '')
    .split('\r\n')
    .map((l): [string, string] => {
      const [, name = '', value = ''] = /^([\w-]+): ?(.*)$/.exec(l) ?? assert.fail(`no line of a mail: ${l}`);
      return [name, value];
    });
  return { lines, body: raw.slice(end + 4) };
}
export const lineIn = (lines: Arrived['lines'], name: string): string | undefined =>
  lines.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];
/** The name in its own letters, which can stand there in numbered pieces. */
function nameIn(line: string): string {
  const pieces = [...line.matchAll(/filename\*(?:(\d+)\*)?=(?:utf-8'')?([^\s;]+)/g)];
  if (pieces.length > 1)
    assert.deepEqual(
      pieces.map((p) => Number(p[1])),
      pieces.map((_, i) => i),
    );
  return decodeURIComponent(pieces.map((p) => p[2]).join(''));
}
/** In this test alone: it reads what the program writes, without any code of the program. */
export function arrived(raw: string): Arrived {
  const { lines, body } = splitAt(raw);
  const type = lineIn(lines, 'content-type') ?? '';
  const border = /boundary="([^"]+)"/.exec(type)?.[1];
  if (border === undefined) return { lines, text: Buffer.from(body, 'base64').toString(), files: [], raw };
  const [first, ...rest] = body
    .split(`--${border}`)
    .slice(1, -1)
    .map((p) => splitAt(p.replace(/^\r\n/, '')));
  return {
    ...{ lines, raw },
    text: Buffer.from(first?.body ?? '', 'base64').toString(),
    files: rest.map((p) => ({
      name: nameIn(lineIn(p.lines, 'content-disposition') ?? ''),
      type: lineIn(p.lines, 'content-type') ?? '',
      data: Buffer.from(p.body, 'base64'),
    })),
  };
}
const decoded = (s: string): string =>
  s
    .replaceAll(/\?= +=\?/g, '?==?')
    .replaceAll(/=\?utf-8\?B\?([^?]*)\?=/g, (_, b: string) => Buffer.from(b, 'base64').toString());
const people = (s: string | undefined): string[] => (s === undefined ? [] : s.split(/, */));
/** As it then stands among what was sent. */
export function asSent({ lines, text, files }: Arrived): Partial<Mail> {
  const own = /^(?:message-id|x-action-ref|in-reply-to|references|bcc)$/i;
  return {
    ...{ from: decoded(lineIn(lines, 'from') ?? ''), subject: decoded(lineIn(lines, 'subject') ?? '') },
    ...{ to: people(lineIn(lines, 'to')), cc: people(lineIn(lines, 'cc')), text, files },
    ...{ headers: lines.filter(([n]) => own.test(n)), folder: 'sent' },
  };
}
