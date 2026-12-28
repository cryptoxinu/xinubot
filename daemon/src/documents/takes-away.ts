import type { DiffLine } from './edits.ts';
import type { EditAsk } from './editor.ts';
import type { OnlineEditAsk } from './online/asks.ts';

const isBlank = (s: string): boolean => s.trim() === '';

/**
 * Whether something that stands in a file is gone once it was changed in its place: rows that go, a cell or a field that is
 * emptied, words with nothing in their place. A value that another one takes the place of is changed and not deleted, and
 * what an undo takes away is only what the edit had written itself. `fill` and `pages` write a new file beside the old
 * one. `lines`: what the owner reads of the change; there can
 * be more than are shown.
 */
export function takesAway(ask: EditAsk | OnlineEditAsk, lines: readonly DiffLine[]): boolean {
  switch (ask.op) {
    case 'undo':
    case 'make':
    case 'given':
    case 'fill':
    case 'pages':
      return false;
    case 'text':
    case 'online_text':
      return 'edits' in ask.change && ask.change.edits.some((e) => isBlank(e.replace) && !isBlank(e.find));
    case 'cells':
    case 'online': {
      const { changes } = ask;
      if (changes.some((c) => c.op === 'structure' && c.kind === 'delete_rows')) return true;
      if (changes.some((c) => c.op === 'arrange' && (c.remove ?? []).length > 0)) return true;
      const emptied = changes.flatMap((c) =>
        c.op === 'set' ? c.cells.filter((x) => x.value === null || x.value === '') : [],
      ).length;
      if (emptied === 0) return false;
      // A value that hangs on a changed one comes back when the app works it out.
      const own = lines.filter((l) => l.derived === undefined);
      const named = changes.reduce((n, c) => n + (c.op === 'set' ? c.cells.length : 0), 0);
      return own.length < named || own.some((l) => !isBlank(l.before) && isBlank(l.after));
    }
  }
}
