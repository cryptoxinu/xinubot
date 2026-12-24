import type { TestEvent } from 'node:test/reporters';
import { saidIn } from './say.ts';

/** One line of JSON for each test that ended and for each number that one stated. */
export default async function* report(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type === 'test:diagnostic') {
      const said = saidIn(event.data.message);
      if (said !== null) yield `${JSON.stringify({ metric: said })}\n`;
      continue;
    }
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const { name, skip, todo, details, entryFile, nesting } = event.data;
    // The entry of a whole file has no `entryFile`. It counts only when it failed: then the file itself broke.
    if (entryFile === undefined && event.type === 'test:pass') continue;
    if (nesting > 0 || details.type === 'suite') continue;
    const skipped = skip !== undefined || todo !== undefined;
    yield `${JSON.stringify({ test: { name, file: entryFile ?? name, ok: event.type === 'test:pass', skipped, ms: Math.round(details.duration_ms) } })}\n`;
  }
}
