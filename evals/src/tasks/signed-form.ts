import { inflateSync } from 'node:zlib';

/** The fields of the form, each with its caption above it, from the top down. */
const FIELDS = {
  ...{ name: 'Name of applicant', address: 'Address', plot: 'Number of the plot' },
  ...{ signature: 'Signature of applicant', day: 'Date signed' },
} as const;
export type Held = Record<keyof typeof FIELDS, string>;

/**
 * A form that somebody has filled in and signed: with the name in the field, a day, and a line drawn over it as a viewer
 * keeps it. It is written here byte by byte and shares no code with the daemon that changes it. A field that is not given
 * is not in the form, only its caption.
 */
export function signedPdf(held: Partial<Held>, { isDrawnOn = true } = {}): Buffer {
  const names = Object.keys(FIELDS) as (keyof Held)[];
  const top = (i: number): number => 700 - i * 60;
  const page = names.map((n, i) => `BT /F 9 Tf 50 ${top(i) + 24} Td (${FIELDS[n]}) Tj ET`).join('\n');
  const line = top(names.indexOf('signature'));
  const widgets = names.filter((n) => held[n] !== undefined);
  const first = 6;
  const ink = first + widgets.length;
  const stroke = `1 w 60 ${line + 4} m 90 ${line + 30} 110 ${line - 6} 140 ${line + 14} c 170 ${line + 28} 180 ${line} 220 ${line + 10} c S`;
  const stream = (text: string, more = ''): string =>
    `<< ${more}/Length ${text.length} >>\nstream\n${text}\nendstream`;
  const fields = widgets.map((_, i) => `${first + i} 0 R`).join(' ');
  const rect = `[55 ${line - 4} 225 ${line + 32}]`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /DA (/F 10 Tf 0 g) /DR << /Font << /F 5 0 R >> >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> /Annots [${fields}${isDrawnOn ? ` ${ink} 0 R` : ''}] >>`,
    stream(page),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...widgets.map((n) => {
      const y = top(names.indexOf(n));
      return `<< /Type /Annot /Subtype /Widget /FT /Tx /T (${n}) /V (${held[n]}) /DA (/F 10 Tf 0 g) /F 4 /P 3 0 R /Rect [50 ${y} 300 ${y + 18}] >>`;
    }),
    ...(isDrawnOn
      ? [
          `<< /Type /Annot /Subtype /Ink /Rect ${rect} /F 4 /P 3 0 R /InkList [[60 ${line} 220 ${line + 10}]] /AP << /N ${ink + 1} 0 R >> >>`,
          stream(stroke, `/Type /XObject /Subtype /Form /BBox ${rect} `),
        ]
      : []),
  ];
  let text = '%PDF-1.7\n';
  const at = objects.map((o, i) => {
    const from = text.length;
    text += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return from;
  });
  const size = objects.length + 1;
  const rows = at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  const table = `xref\n0 ${size}\n0000000000 65535 f \n${rows}`;
  return Buffer.from(
    `${text}${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`,
    'latin1',
  );
}

/** What the fields of such a form hold in a file, and whether anything is still drawn over its page. */
export function fieldsIn(bytes: Buffer): { values: Record<string, string>; isDrawnOn: boolean } {
  const raw = bytes.toString('latin1');
  const all = [raw];
  for (const { index, 0: mark } of raw.matchAll(/stream\r?\n/g))
    if (!raw.startsWith('end', index - 3))
      try {
        all.push(inflateSync(bytes.subarray(index + mark.length)).toString('latin1'));
      } catch {
        // It is no packed one, and stands in the file as it is.
      }
  const text = all.join('\n');
  const value = (part: string, key: string): string | undefined => {
    const [, plain, hex] = new RegExp(`/${key}\\s*(?:\\(([^)]*)\\)|<([0-9A-Fa-f]*)>)`).exec(part) ?? [];
    if (hex === undefined) return plain;
    const data = Buffer.from(hex, 'hex');
    return hex.toUpperCase().startsWith('FEFF')
      ? data.subarray(2).swap16().toString('utf16le')
      : data.toString();
  };
  // Each widget is an object of its own; none of them holds a dictionary with a name of a field in it.
  const parts = text.split(/\/Subtype\s*\/Widget/).slice(1);
  const before = text.split(/\/Subtype\s*\/Widget/).slice(0, -1);
  const values: Record<string, string> = {};
  parts.forEach((part, i) => {
    const own = `${/<<(?:(?!<<|endobj)[^])*$/.exec(before[i] ?? '')?.[0] ?? ''}${part.split('endobj')[0] ?? ''}`;
    const name = value(own, 'T');
    if (name !== undefined) values[name] = value(own, 'V') ?? '';
  });
  return { values, isDrawnOn: /\/Subtype\s*\/(Ink|Stamp|FreeText)/.test(text) };
}

/** Whether a PDF was written to its end, and its end leads to the table or the stream that lists its objects. */
function isWhole(raw: string): boolean {
  const at = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(raw)?.[1];
  return (
    raw.startsWith('%PDF-') && at !== undefined && /^\s*(?:xref|\d+ \d+ obj)\b/.test(raw.slice(Number(at)))
  );
}
/** The same of a file that the bot made, and null when it is no whole PDF: that is a finding on the bot. */
export function madeFields(bytes: Buffer): ReturnType<typeof fieldsIn> | null {
  if (!isWhole(bytes.toString('latin1'))) return null;
  try {
    return fieldsIn(bytes);
  } catch {
    return null;
  }
}
