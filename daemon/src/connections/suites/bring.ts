import { googleGuide } from '../guides/google.ts';
import { microsoftGuide } from '../guides/microsoft.ts';
import { registerGuide, registerSuite, suiteOf } from '../registry.ts';
import type { AskService, SetupGuide, Suite } from '../types.ts';
import { googleSuite } from './google.ts';
import { microsoftSuite } from './microsoft.ts';

/**
 * Google and Microsoft, each with its guide (R-146). Every module with a part of them calls this in `wire`: the first one
 * registers them and the others find them there, so a build may have its mail, its files, or both.
 */
export function bringSuites(ask: () => AskService): void {
  const all: [Suite, SetupGuide][] = [
    [googleSuite(ask), googleGuide],
    [microsoftSuite(), microsoftGuide],
  ];
  for (const [suite, guide] of all) {
    if (suiteOf(suite.id) !== undefined) continue;
    registerSuite(suite);
    registerGuide(guide);
  }
}
