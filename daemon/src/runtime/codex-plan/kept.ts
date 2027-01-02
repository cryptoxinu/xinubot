/** What stays known of a sign-in at the owner's ChatGPT plan between two starts of the program. No secret is in it. */
import { type Kept as KeptOfPlan, keptRows } from '../plan-kept.ts';

export type Kept = KeptOfPlan & { plan: string };

const rows = keptRows('codex_plan:');
export const readKept = (...at: Parameters<typeof rows.read>): Kept | null => rows.read(...at) as Kept | null;
export const { write: writeKept, drop: dropKept, accounts: keptAccounts } = rows;
