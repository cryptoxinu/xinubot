import { provesChecker } from './prove.ts';

provesChecker('K21', {
  ...{ says_done: /^drawn_row read_back$/, asks_more: /waits/, wrong_target: /^drawn_row target$/ },
  ...{ wrong_value: /^drawn_row$/, missing_tool: /^missing_tool$/ },
});
