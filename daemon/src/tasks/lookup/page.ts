/** One line of a page as the outline of a snapshot shows it (`browser/page/outline.ts`, `shown`). */
export interface PageLine {
  depth: number;
  role: string;
  /** Its name and the text in it, as one reads them. */
  said: string;
  url?: string;
  /** Of a frame: its reference in the snapshot. What stands in it is deeper than its own line. */
  frame?: string;
}
const LINE = /^(\s*)([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)(?: <([^>\s]*)>)?(?:: ([\s\S]*))?$/;

function nameOf(quoted: string | undefined): string {
  if (quoted === undefined) return '';
  try {
    return String(JSON.parse(quoted));
  } catch {
    return quoted.slice(1, -1);
  }
}
export function linesOf(outline: string): PageLine[] {
  return outline.split('\n').flatMap((row): PageLine[] => {
    const m = LINE.exec(row);
    if (m === null) return [];
    const [, indent = '', role = '', name, marks = '', url, text = ''] = m;
    const frame = role === 'iframe' ? /\[ref=([^\]]+)\]/.exec(marks)?.[1] : undefined;
    const said = [...new Set([nameOf(name), text])].filter((s) => s.trim() !== '').join(' ');
    return [
      {
        ...{ depth: indent.length / 2, role, said: said.replace(/\s+/g, ' ').trim() },
        ...(url === undefined || url === '' ? {} : { url }),
        ...(frame === undefined ? {} : { frame }),
      },
    ];
  });
}

/** Without what stands in these frames. */
export function outsideOf(lines: readonly PageLine[], frames: ReadonlySet<string>): PageLine[] {
  let inside: number | null = null;
  return lines.filter(({ depth, frame }) => {
    if (inside !== null && depth > inside) return false;
    inside = frame !== undefined && frames.has(frame) ? depth : null;
    return true;
  });
}

/** Where a value stands in each row. It is a place and never the value: that is read by code. */
export interface CellAt {
  role?: string;
  /** The words right before it: "Total" of "Total 241 EUR", or in the line above it. */
  label?: string;
  /** Which of those that fit, from 1. */
  n?: number;
}
export interface RowAt {
  role: string;
  /** Words of the page that each row has. */
  has?: string;
}
export interface PageRow {
  lines: PageLine[];
  cells: Record<string, string>;
}

const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/** What stands after a label. Null: the line does not begin with it as a whole word. */
function behind(said: string, label: string): string | null {
  const wanted = label.replace(/[\s:]+$/u, '');
  const start = said.slice(0, wanted.length);
  const rest = said.slice(wanted.length);
  if (wanted === '' || plain(start) !== plain(wanted) || /^[\p{L}\p{N}]/u.test(rest)) return null;
  return rest.replace(/^[\s:]+/u, '');
}
function valueAt(lines: readonly PageLine[], { role, label, n = 1 }: CellAt): string | null {
  const all = lines.flatMap((line, i): string[] => {
    if (label === undefined)
      return (role === undefined || line.role === role) && line.said !== '' ? [line.said] : [];
    const rest = behind(line.said, label);
    if (rest === null) return [];
    if (rest !== '') return role === undefined || line.role === role ? [rest] : [];
    // The label stands by itself, and the value in the next line that says something.
    const next = lines.slice(i + 1).find((x) => x.said !== '');
    return next !== undefined && (role === undefined || next.role === role) ? [next.said] : [];
  });
  return all[n - 1] ?? null;
}

/** What stands below a line. */
const below = (all: readonly PageLine[], at: number): PageLine[] => {
  const depth = all[at]?.depth ?? 0;
  const end = all.findIndex((l, i) => i > at && l.depth <= depth);
  return all.slice(at + 1, end === -1 ? undefined : end);
};

/**
 * The rows of a page, each with what stands at the given places. `needs`: a line without one of these is no row. Of a row
 * that holds others only those count, so that a list is not taken for one of its rows.
 */
export function rowsOf(
  all: readonly PageLine[],
  row: RowAt,
  cells: Readonly<Record<string, CellAt>>,
  needs: readonly string[],
): { rows: PageRow[]; rest: PageLine[] } {
  const found = all.flatMap((line, at) => {
    if (line.role !== row.role) return [];
    const inside = below(all, at);
    const lines = inside.length === 0 ? [line] : inside;
    if (
      row.has !== undefined &&
      !plain([line, ...lines].map((l) => l.said).join(' ')).includes(plain(row.has))
    )
      return [];
    const values = Object.entries(cells).flatMap(([name, where]) => {
      const value = valueAt(lines, where);
      return value === null ? [] : [[name, value] as const];
    });
    const isRow = needs.length === 0 || needs.some((n) => values.some(([name]) => name === n));
    const own = line.url === undefined ? lines : [line, ...lines];
    return isRow ? [{ at, end: at + 1 + inside.length, lines: own, cells: Object.fromEntries(values) }] : [];
  });
  const rows = found.filter((x) => !found.some((y) => y.at > x.at && y.at < x.end));
  const rest = all.filter((_, i) => !rows.some((x) => i >= x.at && i < x.end));
  return { rows: rows.map(({ lines, cells: values }) => ({ lines, cells: values })), rest };
}
