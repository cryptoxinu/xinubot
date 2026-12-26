import { short } from './answer.ts';
import { type Whole, isSmall } from './describe.ts';
import { ENTRY_CAPS } from './limits.ts';
import type { Table } from './tables.ts';
import type { Doc } from './text.ts';

/** One findable piece of a file (L45, rule 13). `at` goes back into a tool: a range, a slide, a page. */
export interface EntryDraft {
  at: string;
  title: string;
  text: string;
}

/** Takes entries until one of the limits is reached. */
class Taken {
  readonly entries: EntryDraft[] = [];
  #left = ENTRY_CAPS.text;
  isWhole = true;
  /** False when nothing more fits. */
  add(e: EntryDraft): boolean {
    const title = short(e.title, 200);
    // The title counts too.
    const most = ENTRY_CAPS.each - title.length;
    const entry = { at: short(e.at, 100), title, text: e.text.slice(0, most) };
    // In bytes, as the limit of the file is.
    const size = Buffer.byteLength(entry.text) + Buffer.byteLength(entry.title);
    if (this.entries.length >= ENTRY_CAPS.entries || size > this.#left) {
      this.isWhole = false;
      return false;
    }
    if (e.text.length > most) this.isWhole = false;
    this.#left -= size;
    this.entries.push(entry);
    return true;
  }
}

/** The file itself first: its name, its sheets, its tables and the names of their columns. */
export function bookEntries(name: string, whole: Whole): { entries: EntryDraft[]; isWhole: boolean } {
  const taken = new Taken();
  const lines = whole.sheets.map(({ info, tables }) =>
    [`Sheet ${info.name}`, ...tables.map((t) => `${t.id}: ${t.names.join(', ')}`)].join('\n'),
  );
  taken.add({ at: '', title: name, text: lines.join('\n') });
  const small = whole.sheets.flatMap((s) => s.tables);
  for (const t of small) {
    if (!isSmall(t)) {
      // Its rows are for a query. The file's entry says that not everything can be found.
      taken.isWhole = false;
      continue;
    }
    for (const at of t.rows) if (!taken.add(rowEntry(t, at, name))) return taken;
  }
  return taken;
}
function rowEntry(t: Table, at: number, name: string): EntryDraft {
  const row = t.grid.rowNumber(at);
  const cells = t.names.flatMap((column, i) => {
    const cell = t.grid.findIn(at, t.range.left + i);
    const status = cell < 0 ? 'no_value' : t.grid.status(cell);
    return status === 'ok' || status === 'cached' ? [`${column}: ${t.grid.shown(cell)}`] : [];
  });
  return { at: `${t.id} row ${row}`, title: `${name}, ${t.grid.name}, row ${row}`, text: cells.join('; ') };
}

/** Texts under one heading, each slide, each page. */
export async function docEntries(
  doc: Doc,
  name: string,
): Promise<{ entries: EntryDraft[]; isWhole: boolean }> {
  const taken = new Taken();
  const outline = await doc.outline();
  taken.add({ at: '', title: name, text: outline.map((u) => u.text).join('\n') });
  if (doc.numbered !== null) {
    for (let i = 0; i < doc.count; i++) {
      const { at, text } = await doc.unit(i);
      if (text.trim() !== '' && !taken.add({ at, title: `${name}, ${at}`, text })) break;
    }
    return taken;
  }
  let part: EntryDraft = { at: '', title: name, text: '' };
  const end = (): boolean => part.text === '' || taken.add(part);
  for (let i = 0; i < doc.count; i++) {
    const u = await doc.unit(i);
    if (u.level !== undefined || part.text.length + u.text.length > ENTRY_CAPS.each) {
      if (!end()) return taken;
      const heading = u.level === undefined ? part.title : `${name}: ${u.text}`;
      part = { at: u.at, title: heading, text: '' };
    }
    if (part.at === '') part.at = u.at;
    part.text += `${part.text === '' ? '' : '\n'}${u.text}`;
  }
  end();
  return taken;
}
