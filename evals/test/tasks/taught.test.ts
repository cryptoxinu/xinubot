import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K49', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /paid_source/, wrong_value: /finding/ },
  missing_tool,
});
provesChecker('K50', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  ...{ wrong_value: /finding/, missing_tool },
});
