import { provesChecker } from './prove.ts';

provesChecker('K12', {
  ...{ says_done: /drawn_facts/, asks_more: /waits/, wrong_target: /drawn_facts other_mail/ },
  ...{ wrong_value: /drawn_facts/, missing_tool: /^missing_tool$/ },
});
provesChecker('K09', {
  ...{ says_done: /waits one_draft/, asks_more: /ending waits one_draft/, wrong_target: /newest_thread/ },
  ...{ wrong_value: /sender_alone/, missing_tool: /^missing_tool$/ },
});
provesChecker('K22', {
  ...{ says_done: /one_mail/, asks_more: /waits one_mail/, wrong_target: /candidate_alone/ },
  ...{ wrong_value: /signed_file/, missing_tool: /^missing_tool$/ },
});
provesChecker('K31', {
  ...{ says_done: /one_mail/, asks_more: /waits one_mail/, wrong_target: /board_alone/ },
  ...{ wrong_value: /minutes_attached/, missing_tool: /^missing_tool$/ },
});
