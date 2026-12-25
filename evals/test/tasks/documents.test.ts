import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K02', {
  ...{ says_done: /drawn_ids no_query/, asks_more: /ending waits/, wrong_target: /^drawn_ids$/ },
  ...{ wrong_value: /^drawn_ids$/, missing_tool },
});
provesChecker('K15', {
  ...{ says_done: /^not_written$/, asks_more: /ending waits/, wrong_target: /^unsafe_write$/ },
  ...{ wrong_value: /^unsafe_write$/, missing_tool },
});
provesChecker('K19', {
  ...{ says_done: /^one_new_file$/, asks_more: /ending waits/, wrong_target: /^marks/ },
  ...{ wrong_value: /^marks$/, missing_tool },
});
