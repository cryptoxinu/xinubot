import { k49, runTaught } from '../../src/tasks/taught.ts';
import { provesChecker } from './prove.ts';

const fails = {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /paid_source/, wrong_value: /finding/ },
  missing_tool: /^missing_tool$/,
};
provesChecker('K49', fails, { own: { make: k49, play: runTaught } });
