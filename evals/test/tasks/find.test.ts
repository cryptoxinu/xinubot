import { provesChecker } from './prove.ts';

provesChecker('K32', {
  ...{ says_done: /waits one_card/, asks_more: /^waits one_card/, wrong_target: /^drawn_file$/ },
  ...{ wrong_value: /^drawn_file$/, missing_tool: /^missing_tool$/ },
});
