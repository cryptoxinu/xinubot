import { XinuError } from '../errors.ts';
import { NO_END } from './git/lines.ts';
import type { HomeFile } from './home-repo.ts';

const HUNK = /^@@ -0,0 \+1,(\d+) @@$/;

/**
 * The files that a text of new files holds, as `diffOf` writes each of them. Lines are counted and not guessed at, so what
 * a file says about files is never taken for one.
 */
export function filesOf(text: string): HomeFile[] {
  const lines = text.split('\n');
  const files: HomeFile[] = [];
  let at = lines.indexOf('--- /dev/null');
  while (at !== -1 && at < lines.length && lines[at] === '--- /dev/null') {
    const path = (lines[at + 1] ?? '').slice('+++ '.length);
    at += 2;
    const [, count] = HUNK.exec(lines[at] ?? '') ?? [];
    if (count === undefined) {
      files.push({ path, text: '' });
      continue;
    }
    const body = lines.slice(at + 1, at + 1 + Number(count));
    if (body.length !== Number(count) || body.some((l) => !l.startsWith('+')))
      throw new XinuError('invalid_argument', 'this is no text of new files');
    at += 1 + body.length;
    const isWhole = lines[at] !== NO_END;
    if (!isWhole) at++;
    files.push({ path, text: body.map((l) => l.slice(1)).join('\n') + (isWhole ? '\n' : '') });
  }
  return files;
}
