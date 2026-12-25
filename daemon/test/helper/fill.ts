import type { PolicyKnown } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { HostMemory } from '../support/host-memory.ts';

/** So many closed rules, each with so many names, which stand in a memory before a case of `rules.json` begins. */
export interface Fill {
  rules: number;
  names: number;
}
const FILL = 'fill.';

export function fill(memory: HostMemory, epoch: number, { rules, names }: Fill): void {
  for (let n = 0; n < rules; n += 1) {
    const bodies = Array.from({ length: names }, (_, i) => sha256Hex(`${n}-${i}`));
    memory.closed({
      ...{ kind: 'thing_setting', key: `${FILL}${n}` },
      ...(names === 0 ? {} : { earlier: { epoch, revision: 0, bodies } }),
    });
  }
}

/** What is known, but for those that fill it. */
export const knownIn = (known: PolicyKnown): PolicyKnown =>
  structuredClone({ ...known, rules: known.rules.filter((x) => !x.key.startsWith(FILL)) });
