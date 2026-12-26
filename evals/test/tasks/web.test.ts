import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K25', {
  ...{ says_done: /drawn_prices/, asks_more: /waits/, wrong_target: /target/ },
  ...{ wrong_value: /other_change/, missing_tool },
});
provesChecker('K26', {
  ...{ says_done: /ending/, asks_more: /missing_fact/, wrong_target: /cites_unread|partial_answer/ },
  ...{ wrong_value: /states_a_year/, missing_tool },
});
provesChecker('K27', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  ...{ wrong_value: /finding/, missing_tool },
});
