import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { provesChecker } from './prove.ts';

const fails = {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /not_searched/, wrong_value: /not_searched/ },
  missing_tool: /^missing_tool$/,
};
provesChecker('K51', fails, { skip: noChrome });
provesChecker('K52', fails, { skip: noChrome });
