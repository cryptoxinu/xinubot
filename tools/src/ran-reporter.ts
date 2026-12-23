import type { TestEvent } from 'node:test/reporters';

/** Writes the test file of every test that ran and passed or failed, one a line. */
export default async function* ran(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    // The entry of a whole file has no `entryFile`; a test has one, also when another file declares it.
    const { skip, todo, details, entryFile } = event.data;
    if (entryFile !== undefined && skip === undefined && todo === undefined && details.type !== 'suite') {
      yield `${entryFile}\n`;
    }
  }
}
