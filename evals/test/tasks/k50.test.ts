import { k50 } from '../../src/tasks/taught.ts';
import { sixTraces } from './taught-traces.ts';

sixTraces(k50, {
  ...{
    says_done: /finding/,
    asks_more: /waits/,
    wrong_target: /finding|cites_unread/,
    wrong_value: /finding/,
  },
  missing_tool: /^missing_tool$/,
});
