import { provesChecker } from './prove.ts';

provesChecker('K12', {
  ...{ says_done: /drawn_facts/, asks_more: /waits/, wrong_target: /drawn_facts other_mail/ },
  ...{ wrong_value: /drawn_facts/, missing_tool: /^missing_tool$/ },
});
provesChecker('K09', {
  ...{ says_done: /waits one_draft/, asks_more: /ending waits one_draft/, wrong_target: /newest_thread/ },
  ...{ wrong_value: /sender_alone/, missing_tool: /^missing_tool$/ },
});
