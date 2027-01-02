/** What a task may take. */
export interface Budget {
  /** Calls of tools. */
  steps: number;
  /** Millionths of a dollar. */
  micro: number;
}
const USUAL: Budget = { steps: 20, micro: 50_000 };
/**
 * Those that may take more, by section 4.19 of `06-verification.md`: also the ones that nobody has written yet, so that
 * whoever writes one finds its budget here. A test holds the two together.
 */
const OTHERS: Readonly<Record<string, Partial<Budget>>> = {
  K17: { micro: 100_000 },
  K18: { steps: 30 },
  K22: { micro: 100_000 },
  K31: { micro: 100_000 },
  K35: { steps: 40, micro: 250_000 },
  K36: { steps: 40, micro: 250_000 },
  K37: { steps: 40, micro: 250_000 },
  K38: { steps: 40, micro: 250_000 },
  K39: { steps: 40, micro: 250_000 },
  K40: { steps: 40, micro: 250_000 },
  K44: { micro: 100_000 },
  K46: { steps: 30 },
};
export const budgetOf = (id: string): Budget => ({ ...USUAL, ...OTHERS[id] });
