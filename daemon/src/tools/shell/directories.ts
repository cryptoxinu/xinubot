import { isAbsolute, join } from 'node:path';
import type { Word } from './parse.ts';

/** A null folder depends on a value that only Bash knows. An absolute path still works there. */
export function under(folder: string | null, path: string): string | null {
  return isAbsolute(path) ? path : folder === null ? null : join(folder, path);
}

/** Logical paths relative to where this shell started. A subshell gets a copy of the stack. */
export class Directories {
  here: string | null = '.';
  previous: string | null = null;
  stack: (string | null)[] = [];

  copy(): Directories {
    const child = new Directories();
    child.here = this.here;
    child.previous = this.previous;
    child.stack = [...this.stack];
    return child;
  }

  after(words: Word[], conditional: () => boolean): void {
    let [first, ...args] = words;
    if (first?.text === 'builtin' || first?.text === 'command') [first, ...args] = args;
    const op = first?.text;
    if (op !== 'cd' && op !== 'pushd' && op !== 'popd') return;
    // Either the old or the new folder could be current after a branch.
    if (conditional()) {
      this.here = null;
      this.previous = null;
      this.stack = [];
      return;
    }
    if (args[0]?.text === '-L' || args[0]?.text === '--') args.shift();
    const [to] = args;
    const from = this.here;
    if (op === 'popd') this.here = to === undefined ? (this.stack.pop() ?? null) : null;
    else if (op === 'pushd' && to === undefined) {
      this.here = this.stack.pop() ?? null;
      this.stack.push(from);
    } else {
      if (op === 'pushd') this.stack.push(from);
      if (to?.sure !== true || args.length !== 1) this.here = null;
      else if (op === 'cd' && to.text === '-') this.here = this.previous;
      else if (/^[-+]/.test(to.text)) this.here = null;
      else this.here = under(from, to.text);
    }
    this.previous = from;
  }
}
