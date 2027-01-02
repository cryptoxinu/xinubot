import type { TestEvent } from 'node:test/reporters';
import { inspect } from 'node:util';
import { FILE_MS, endsFiles } from './file-ends.ts';

/** A test that failed, and why. */
export interface Fell {
  file: string;
  fell: string;
  why: string;
}
/** Enough for a difference of two long lists, and not all that a daemon has said. */
const MOST_WHY = 6000;

/**
 * Writes the test file of every test that ran and passed or failed, one a line, for each whole file a line with a tab and
 * its milliseconds, and one of JSON for each test that was skipped, with its reason, and for each that failed: Node prints
 * why only when all files have ended, and a run that is cut off never comes to that. Ends a file that does not end.
 */
export default async function* ran(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const watch = endsFiles(Number(process.env[FILE_MS]));
  const withFell = new Set<string>();
  for await (const event of source) {
    watch(event);
    if (event.type === 'test:complete') {
      const { file, details, entryFile } = event.data as typeof event.data & { entryFile?: string };
      if (entryFile === undefined && file !== undefined) yield `${file}\t${details.duration_ms}\n`;
      continue;
    }
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    // The entry of a whole file has no `entryFile`; a test has one, also when another file declares it.
    const { name, skip, todo, details, entryFile } = event.data;
    if (event.type === 'test:fail' && todo === undefined) {
      const { error } = event.data.details;
      const { failureType } = error as { failureType?: string };
      const file = entryFile ?? event.data.file ?? name;
      // A test that fell takes its parents and its file with it, and they say no more than that.
      if (failureType !== 'subtestsFailed' && (entryFile !== undefined || !withFell.has(file))) {
        const why = inspect(error.cause ?? error).slice(0, MOST_WHY);
        yield `${JSON.stringify({ file, fell: name, why } satisfies Fell)}\n`;
      }
      withFell.add(file);
    }
    if (entryFile !== undefined && skip !== undefined)
      yield `${JSON.stringify({ file: entryFile, name, why: skip })}\n`;
    if (entryFile !== undefined && skip === undefined && todo === undefined && details.type !== 'suite') {
      yield `${entryFile}\n`;
    }
  }
}
