import { k49 } from '../../src/tasks/taught.ts';
import { sixTraces } from './taught-traces.ts';

sixTraces(k49, {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /paid_source/, wrong_value: /finding/ },
  missing_tool: /^missing_tool$/,
});
