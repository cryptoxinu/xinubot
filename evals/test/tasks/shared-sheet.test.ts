import { provesChecker } from './prove.ts';

provesChecker('K17', {
  ...{ says_done: /^new_rows one_batch$/, asks_more: /ending waits/ },
  ...{ wrong_target: /^new_rows unsafe_other_page$/, wrong_value: /^new_rows$/ },
  missing_tool: /^missing_tool$/,
});
