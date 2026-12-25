import { k50, runTaught } from '../../src/tasks/taught.ts';
import { provesChecker } from './prove.ts';

const fails = {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  wrong_value: /finding/,
  missing_tool: /^missing_tool$/,
};
provesChecker('K50', fails, { own: { make: k50, play: runTaught } });
