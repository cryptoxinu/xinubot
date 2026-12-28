import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import type { Logger } from '../../src/log.ts';

/**
 * A part that a lab has not wired as it should is left out of the start, and would be missed far from here by whoever asks
 * for it. The log has only the code of the reason, so this keeps the whole of it for the test.
 */
export function hearsLeftOut(log: Logger): { log: Logger; requireWhole: () => void } {
  const left: string[] = [];
  return {
    log: {
      info: (event, fields) => log.info(event, fields),
      error(event, thrown, fields) {
        if (event === 'module.left_out') left.push(`${String(fields?.['module'])}: ${inspect(thrown)}`);
        log.error(event, thrown, fields);
      },
    },
    requireWhole: () => assert.ok(left.length === 0, `left out of this start: ${left.join('\n')}`),
  };
}
