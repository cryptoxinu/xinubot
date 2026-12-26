import type { TestEvent } from 'node:test/reporters';
import { FILE_MS, endsFiles } from './file-ends.ts';

/**
 * Writes the test file of every test that ran and passed or failed, one a line, for each whole file a line with a tab and
 * its milliseconds, and for each test that was skipped one of JSON with its reason. Ends a file that does not end.
 */
export default async function* ran(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const watch = endsFiles(Number(process.env[FILE_MS]));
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
    if (entryFile !== undefined && skip !== undefined)
      yield `${JSON.stringify({ file: entryFile, name, why: skip })}\n`;
    if (entryFile !== undefined && skip === undefined && todo === undefined && details.type !== 'suite') {
      yield `${entryFile}\n`;
    }
  }
}
