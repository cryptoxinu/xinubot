import type { TestContext } from 'node:test';
import type { OwnerHouseChoice } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { approvalsOf } from '../../../src/house/approvals.ts';
import { chatHouse } from './chat.ts';
import { type FakeDriver, THERE, prt } from './fake-house.ts';
import { ownerOf } from './owner.ts';

const DOOR = { name: 'Front door', kind: 'lock', told: { lock: 'locked' } } as const;
export const [HERE, AT_LAKE] = [1, 11];
export const unlock = (n: number) => ({ parts: [prt(n)], ability: 'lock', value: 'unlocked' });
export const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));

/** A front door in each of the two houses. */
export async function twoDoors(t: TestContext) {
  const h = await chatHouse(
    t,
    (d) => void d.has(HERE, DOOR),
    (d) => void d.has(AT_LAKE, DOOR, THERE),
  );
  h.store.tx((x) => x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]));
  const owner = ownerOf(h);
  h.authoritiesThere.hear({ approvals: h.store.readTx(approvalsOf) });
  return {
    ...h,
    never: () => h.store.tx((x) => h.house.edits.patchPart(x, prt(AT_LAKE), { choice: 'never' })),
    /** The owner has signed Always for both of them. */
    always(): void {
      for (const n of [HERE, AT_LAKE]) {
        const by = owner.signsChoice(n, DOOR.name, { choice: 'always' });
        const body: OwnerHouseChoice = parseSignedBody(by.body, ['house_choice']);
        h.store.tx((x) => h.house.edits.choose(x, body, by));
      }
    },
    /** What was opened, here and at the lake. */
    opened: () => [acts(h.driver), acts(h.lake)],
  };
}
