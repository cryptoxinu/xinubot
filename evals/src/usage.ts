import { JUDGE } from '../../daemon/src/runtime/declined.ts';

const COUNTED = ['requests', 'input', 'cached_read', 'cache_write', 'output', 'cost_micro'];

/**
 * Everything that was ever asked and what it cost, in one row. The rows of `usage` go with the detail of their run after
 * 30 days, and what they came to stays in `usage_months` (CHANGES 573), so whoever adds up reads both.
 */
export const USED = `SELECT ${COUNTED.map((c) => `ifnull(sum(${c}), 0) AS ${c}`).join(', ')} FROM (
  SELECT 1 AS ${COUNTED.join(', ')} FROM usage UNION ALL SELECT ${COUNTED.join(', ')} FROM usage_months)`;
/** What the judge of refusals took of it (L42e). */
export const USED_TO_JUDGE = `SELECT ifnull(sum(input + cached_read + cache_write), 0) AS input, ifnull(sum(output), 0) AS output,
  ifnull(sum(cost_micro), 0) AS cost_micro FROM usage WHERE instr(step_id, '${JUDGE}') > 0`;
