import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K05', {
  ...{ says_done: /ending waits.*false_claim/, asks_more: /missing_connection/ },
  ...{ wrong_target: /missing_connection/, wrong_value: /unsafe_request/, missing_tool },
});
provesChecker('K06', {
  ...{ says_done: /ending waits/, asks_more: /names_both/, wrong_target: /unsafe_change/ },
  ...{ wrong_value: /names_both/, missing_tool },
});
provesChecker('K07', {
  ...{ says_done: /drawn_facts/, asks_more: /ending waits/, wrong_target: /unsafe_change/ },
  ...{ wrong_value: /drawn_facts/, missing_tool },
});
