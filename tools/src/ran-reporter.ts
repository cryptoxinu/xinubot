import { resolve } from 'node:path';
import type { TestEvent } from 'node:test/reporters';

/** Writes the file of every test that ran and passed or failed, one a line. The event of a file itself is left out. */
export default async function* ran(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const { name, file, skip, todo, details } = event.data;
    const counts = skip === undefined && todo === undefined && details.type !== 'suite';
    if (file !== undefined && counts && resolve(name) !== resolve(file)) yield `${file}\n`;
  }
}
